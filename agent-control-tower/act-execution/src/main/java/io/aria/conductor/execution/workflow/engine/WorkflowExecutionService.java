package io.aria.conductor.execution.workflow.engine;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.aria.conductor.agent.dto.CreateRunRequest;
import io.aria.conductor.agent.dto.RunResponse;
import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.agent.service.RunService;
import io.aria.conductor.common.event.ApprovalDecidedEvent;
import io.aria.conductor.common.event.RunCompletedEvent;
import io.aria.conductor.common.event.WorkflowRunStatusEvent;
import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.DecisionLesson;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.common.model.WorkflowArtifact;
import io.aria.conductor.common.model.WorkflowDefinition;
import io.aria.conductor.common.model.WorkflowEvent;
import io.aria.conductor.common.model.WorkflowNodeRun;
import io.aria.conductor.common.model.WorkflowRun;
import io.aria.conductor.common.repository.DecisionLessonRepository;
import io.aria.conductor.common.repository.WorkflowArtifactRepository;
import io.aria.conductor.common.repository.WorkflowDefinitionRepository;
import io.aria.conductor.common.repository.WorkflowEventRepository;
import io.aria.conductor.common.repository.WorkflowNodeRunRepository;
import io.aria.conductor.common.repository.WorkflowRunRepository;
import io.aria.conductor.execution.artifact.ArtifactKind;
import io.aria.conductor.execution.artifact.ArtifactService;
import io.aria.conductor.execution.mcp.ToolInvocationPort;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.execution.workflow.dsl.BranchSpec;
import io.aria.conductor.execution.workflow.dsl.GateLink;
import io.aria.conductor.execution.workflow.dsl.GateMetric;
import io.aria.conductor.execution.workflow.dsl.GateMode;
import io.aria.conductor.execution.workflow.dsl.GateSpec;
import io.aria.conductor.execution.workflow.dsl.InputParamSpec;
import io.aria.conductor.execution.workflow.dsl.NodeKind;
import io.aria.conductor.execution.workflow.dsl.NodeSpec;
import io.aria.conductor.execution.workflow.dsl.ParallelSpec;
import io.aria.conductor.execution.workflow.dsl.WorkflowSpec;
import io.aria.conductor.execution.workflow.dsl.WorkflowValidator;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * DAG/state-machine execution of a declarative workflow.
 *
 * <p>The engine is deterministic and synchronous except for AGENT and SUBWORKFLOW
 * nodes, whose completion arrives as a Spring event. Every lifecycle transition is
 * appended to {@code workflow_events}; node attempts are append-only rows; a resume
 * re-enters the same node in place while a replay forks a NEW run and freezes the
 * upstream nodes/artifacts it clones.
 */
@Slf4j
@Service
public class WorkflowExecutionService {

    public static final String RUN_RUNNING = "RUNNING";
    public static final String RUN_WAITING_DECISION = "WAITING_DECISION";
    public static final String RUN_COMPLETED = "COMPLETED";
    public static final String RUN_FAILED = "FAILED";
    public static final String RUN_CANCELLED = "CANCELLED";

    public static final String NODE_PENDING = "PENDING";
    public static final String NODE_RUNNING = "RUNNING";
    public static final String NODE_WAITING_DECISION = "WAITING_DECISION";
    public static final String NODE_COMPLETED = "COMPLETED";
    public static final String NODE_FAILED = "FAILED";
    public static final String NODE_SKIPPED = "SKIPPED";
    public static final String NODE_CANCELLED = "CANCELLED";

    public static final String TRIGGER_USER = "USER";
    public static final String TRIGGER_ARIA = "ARIA";
    public static final String TRIGGER_SUBWORKFLOW = "SUBWORKFLOW";
    public static final String TRIGGER_REPLAY = "REPLAY";

    private static final String ACTOR_SYSTEM = "SYSTEM";
    private static final String ACTOR_OPERATOR = "OPERATOR";
    private static final String ACTOR_SUBWORKFLOW = "SUBWORKFLOW";

    private static final String END = WorkflowValidator.END;
    private static final Pattern FENCED_JSON = Pattern.compile("(?is)```json\\s*(.*?)```");
    private static final Pattern VERDICT_LABEL = Pattern.compile(
            "(?i)\\bverdict\\b\\s*\\*{0,2}\\s*[:=]\\s*\\*{0,2}\\s*(PASS|FAIL)\\b");
    private static final Pattern VERDICT_TOKEN = Pattern.compile("\\b(PASS|FAIL)\\b");

    private final WorkflowDefinitionRepository definitionRepository;
    private final WorkflowRunRepository runRepository;
    private final WorkflowNodeRunRepository nodeRunRepository;
    private final WorkflowArtifactRepository artifactRepository;
    private final WorkflowEventRepository eventRepository;
    private final ApprovalRepository approvalRepository;
    private final WorkflowDefinitionService definitionService;
    private final ToolInvocationPort toolInvocationPort;
    private final ArtifactService artifactService;
    private final WorkflowReportPort reportPort;
    private final Optional<WorkflowReportPersistencePort> reportPersistencePort;
    private final RunService runService;
    private final AgentRepository agentRepository;
    private final RunRepository agentRunRepository;
    private final TemplateInterpolator interpolator;
    private final RouteEvaluator routeEvaluator;
    private final ObjectMapper mapper;
    private final DecisionLessonRepository lessonRepository;
    private final ApplicationEventPublisher eventPublisher;

    @Autowired
    public WorkflowExecutionService(WorkflowDefinitionRepository definitionRepository,
                                    WorkflowRunRepository runRepository,
                                    WorkflowNodeRunRepository nodeRunRepository,
                                    WorkflowArtifactRepository artifactRepository,
                                    WorkflowEventRepository eventRepository,
                                    ApprovalRepository approvalRepository,
                                    WorkflowDefinitionService definitionService,
                                    ToolInvocationPort toolInvocationPort,
                                    ArtifactService artifactService,
                                    WorkflowReportPort reportPort,
                                    RunService runService,
                                    AgentRepository agentRepository,
                                    RunRepository agentRunRepository,
                                    TemplateInterpolator interpolator,
                                    RouteEvaluator routeEvaluator,
                                    ObjectMapper mapper,
                                    DecisionLessonRepository lessonRepository,
                                    ApplicationEventPublisher eventPublisher,
                                    Optional<WorkflowReportPersistencePort> reportPersistencePort) {
        this.definitionRepository = definitionRepository;
        this.runRepository = runRepository;
        this.nodeRunRepository = nodeRunRepository;
        this.artifactRepository = artifactRepository;
        this.eventRepository = eventRepository;
        this.approvalRepository = approvalRepository;
        this.definitionService = definitionService;
        this.toolInvocationPort = toolInvocationPort;
        this.artifactService = artifactService;
        this.reportPort = reportPort;
        this.reportPersistencePort = reportPersistencePort == null ? Optional.empty() : reportPersistencePort;
        this.runService = runService;
        this.agentRepository = agentRepository;
        this.agentRunRepository = agentRunRepository;
        this.interpolator = interpolator;
        this.routeEvaluator = routeEvaluator;
        this.mapper = mapper;
        this.lessonRepository = lessonRepository;
        this.eventPublisher = eventPublisher;
    }

    /** Backwards-compatible constructor for callers that do not persist reports. */
    public WorkflowExecutionService(WorkflowDefinitionRepository definitionRepository,
                                    WorkflowRunRepository runRepository,
                                    WorkflowNodeRunRepository nodeRunRepository,
                                    WorkflowArtifactRepository artifactRepository,
                                    WorkflowEventRepository eventRepository,
                                    ApprovalRepository approvalRepository,
                                    WorkflowDefinitionService definitionService,
                                    ToolInvocationPort toolInvocationPort,
                                    ArtifactService artifactService,
                                    WorkflowReportPort reportPort,
                                    RunService runService,
                                    AgentRepository agentRepository,
                                    RunRepository agentRunRepository,
                                    TemplateInterpolator interpolator,
                                    RouteEvaluator routeEvaluator,
                                    ObjectMapper mapper,
                                    DecisionLessonRepository lessonRepository,
                                    ApplicationEventPublisher eventPublisher) {
        this(definitionRepository, runRepository, nodeRunRepository, artifactRepository,
                eventRepository, approvalRepository, definitionService, toolInvocationPort,
                artifactService, reportPort, runService, agentRepository, agentRunRepository,
                interpolator, routeEvaluator, mapper, lessonRepository, eventPublisher,
                Optional.empty());
    }

    /** Backwards-compatible constructor for callers that do not publish status events. */
    public WorkflowExecutionService(WorkflowDefinitionRepository definitionRepository,
                                    WorkflowRunRepository runRepository,
                                    WorkflowNodeRunRepository nodeRunRepository,
                                    WorkflowArtifactRepository artifactRepository,
                                    WorkflowEventRepository eventRepository,
                                    ApprovalRepository approvalRepository,
                                    WorkflowDefinitionService definitionService,
                                    ToolInvocationPort toolInvocationPort,
                                    ArtifactService artifactService,
                                    WorkflowReportPort reportPort,
                                    RunService runService,
                                    AgentRepository agentRepository,
                                    RunRepository agentRunRepository,
                                    TemplateInterpolator interpolator,
                                    RouteEvaluator routeEvaluator,
                                    ObjectMapper mapper,
                                    DecisionLessonRepository lessonRepository) {
        this(definitionRepository, runRepository, nodeRunRepository, artifactRepository,
                eventRepository, approvalRepository, definitionService, toolInvocationPort,
                artifactService, reportPort, runService, agentRepository, agentRunRepository,
                interpolator, routeEvaluator, mapper, lessonRepository, null, Optional.empty());
    }

    // ------------------------------------------------------------------ public API

    @Transactional
    public WorkflowRun startRun(String definitionIdOrSlug, Map<String, Object> inputs,
                                String triggeredBy, String title) {
        WorkflowDefinition definition = definitionService.resolveForRun(definitionIdOrSlug);
        return startRunInternal(definition, inputs, triggeredBy, title, null, null);
    }

    @Transactional(readOnly = true)
    public WorkflowRun getRun(String runId) {
        return runRepository.findById(runId)
                .orElseThrow(() -> new WorkflowNotFoundException("workflow run", runId));
    }

    @Transactional(readOnly = true)
    public List<WorkflowRun> listRuns() {
        return runRepository.findAllByOrderByCreatedAtDesc();
    }

    @Transactional(readOnly = true)
    public List<WorkflowNodeRun> nodeRuns(String runId) {
        return nodeRunRepository.findByWorkflowRunIdOrderByCreatedAtAsc(runId);
    }

    @Transactional(readOnly = true)
    public List<WorkflowArtifact> artifacts(String runId) {
        return artifactRepository.findByWorkflowRunIdOrderByCreatedAtAsc(runId);
    }

    @Transactional(readOnly = true)
    public List<WorkflowEvent> events(String runId) {
        return eventRepository.findByWorkflowRunIdOrderByCreatedAtAsc(runId);
    }

    @Transactional(readOnly = true)
    public Map<String, Object> failureBrief(String runId) {
        WorkflowRun run = getRun(runId);
        return readMap(run.getFailureBriefJson());
    }

    @Transactional
    public WorkflowRun resumeFromNode(String runId, String nodeId) {
        WorkflowRun run = getRun(runId);
        if (!RUN_FAILED.equals(run.getStatus()) && !RUN_WAITING_DECISION.equals(run.getStatus())) {
            throw new IllegalStateException("workflow run " + runId + " is " + run.getStatus()
                    + "; only FAILED or WAITING_DECISION runs can resume");
        }
        WorkflowNodeRun nodeRun = nodeRunRepository
                .findFirstByWorkflowRunIdAndNodeIdOrderByAttemptDesc(runId, nodeId)
                .orElseThrow(() -> new IllegalArgumentException(
                        "node '" + nodeId + "' has not run in workflow run " + runId));
        if (NODE_WAITING_DECISION.equals(nodeRun.getStatus()) && nodeRun.getApprovalId() != null) {
            expireApproval(nodeRun.getApprovalId(), "Resumed by operator");
        }
        nodeRun.setStatus(NODE_RUNNING);
        nodeRun.setApprovalId(null);
        nodeRun.setOutputJson(null);
        nodeRun.setErrorCode(null);
        nodeRun.setErrorSummary(null);
        nodeRun.setCompletedAt(null);
        nodeRun.setStartedAt(Instant.now());
        nodeRun.setInputsSnapshotJson(write(buildContext(run, nodeRun)));
        nodeRunRepository.save(nodeRun);

        String previousStatus = run.getStatus();
        run.setStatus(RUN_RUNNING);
        run.setFailureBriefJson(null);
        run.setCompletedAt(null);
        updateActive(run, List.of(nodeId));
        runRepository.save(run);
        appendEvent(runId, nodeRun.getId(), "NODE_RESUMED", ACTOR_OPERATOR,
                Map.of("nodeId", nodeId, "attempt", nodeRun.getAttempt()));
        publishStatusChange(run, previousStatus, null);

        WorkflowSpec spec = specOf(run);
        NodeSpec node = nodeById(spec, nodeId);
        dispatchNode(run, spec, nodeRun, node, false);
        return getRun(runId);
    }

    /**
     * Fork/replay: creates a NEW run whose upstream completed nodes and artifacts are
     * cloned (frozen) and executes from {@code fromNodeId}. The source run is never
     * written to.
     */
    @Transactional
    public WorkflowRun replayFromStage(String runId, String fromNodeId,
                                       Map<String, Object> inputOverrides) {
        WorkflowRun original = getRun(runId);
        WorkflowDefinition definition = definitionRepository.findById(original.getDefinitionId())
                .orElseThrow(() -> new WorkflowNotFoundException(
                        "workflow definition", original.getDefinitionId()));
        WorkflowSpec spec = definitionService.parse(definition.getDefinitionYaml());
        Map<String, NodeSpec> nodes = byId(spec);
        if (!nodes.containsKey(fromNodeId)) {
            throw new IllegalArgumentException("node '" + fromNodeId + "' is not defined in workflow '"
                    + definition.getSlug() + "'");
        }
        List<WorkflowNodeRun> originalNodeRuns =
                nodeRunRepository.findByWorkflowRunIdOrderByCreatedAtAsc(runId);
        Instant cutoff = originalNodeRuns.stream()
                .filter(nr -> fromNodeId.equals(nr.getNodeId()))
                .map(WorkflowNodeRun::getCreatedAt)
                .min(Comparator.naturalOrder())
                .orElseGet(Instant::now);

        Map<String, Object> inputs = mergeInputs(original.getInputsJson(), inputOverrides);
        WorkflowRun fork = WorkflowRun.builder()
                .definitionId(original.getDefinitionId())
                .definitionSlug(original.getDefinitionSlug())
                .definitionVersion(original.getDefinitionVersion())
                .title(original.getTitle() + " (replay from " + fromNodeId + ")")
                .status(RUN_RUNNING)
                .inputsJson(write(inputs))
                .contextJson(write(Map.of(
                        "attempts", new LinkedHashMap<String, Object>(),
                        "edges", new LinkedHashMap<String, Object>())))
                .triggeredBy(TRIGGER_REPLAY)
                .parentRunId(original.getId())
                .resumedFromNodeId(fromNodeId)
                .build();
        fork = runRepository.save(fork);
        publishStatusChange(fork, null, null);

        Map<String, String> clonedNodeRunIds = new HashMap<>();
        Map<String, Object> attempts = new LinkedHashMap<>();
        for (WorkflowNodeRun source : originalNodeRuns) {
            if (!source.getCreatedAt().isBefore(cutoff)) {
                continue;
            }
            if (!NODE_COMPLETED.equals(source.getStatus())) {
                continue;
            }
            String newId = UUID.randomUUID().toString();
            WorkflowNodeRun clone = WorkflowNodeRun.builder()
                    .id(newId)
                    .workflowRunId(fork.getId())
                    .nodeId(source.getNodeId())
                    .kind(source.getKind())
                    .attempt(source.getAttempt())
                    .status(source.getStatus())
                    .inputsSnapshotJson(source.getInputsSnapshotJson())
                    .outputJson(source.getOutputJson())
                    .checkpointStateJson(source.getCheckpointStateJson())
                    .durationMs(source.getDurationMs())
                    .tokenUsageJson(source.getTokenUsageJson())
                    .startedAt(source.getStartedAt())
                    .completedAt(source.getCompletedAt())
                    .createdAt(source.getCreatedAt())
                    .build();
            nodeRunRepository.save(clone);
            clonedNodeRunIds.put(source.getId(), newId);
            int used = Math.max((Integer) attempts.getOrDefault(source.getNodeId(), 0),
                    source.getAttempt());
            attempts.put(source.getNodeId(), used);
        }
        saveRunContext(fork, attempts, new LinkedHashMap<>());
        fork = runRepository.save(fork);

        for (WorkflowArtifact source : artifactRepository
                .findByWorkflowRunIdOrderByCreatedAtAsc(runId)) {
            String mappedNodeRunId = source.getNodeRunId() == null
                    ? null : clonedNodeRunIds.get(source.getNodeRunId());
            if (source.getNodeRunId() != null && mappedNodeRunId == null) {
                continue;
            }
            String newId = UUID.randomUUID().toString();
            String storageUri = source.getStorageUri();
            if (storageUri != null && storageUri.startsWith("inline:")) {
                storageUri = "inline:" + newId;
            }
            artifactRepository.save(WorkflowArtifact.builder()
                    .id(newId)
                    .workflowRunId(fork.getId())
                    .nodeRunId(mappedNodeRunId)
                    .name(source.getName())
                    .kind(source.getKind())
                    .mimeType(source.getMimeType())
                    .storageUri(storageUri)
                    .inlineContent(source.getInlineContent())
                    .sizeBytes(source.getSizeBytes())
                    .metadataJson(source.getMetadataJson())
                    .createdAt(source.getCreatedAt())
                    .build());
        }

        updateActive(fork, List.of(fromNodeId));
        appendEvent(fork.getId(), null, "RUN_FORKED_FROM_STAGE", ACTOR_OPERATOR,
                Map.of("parentRunId", original.getId(), "fromNodeId", fromNodeId));
        int attempt = attempts.containsKey(fromNodeId)
                ? Integer.parseInt(String.valueOf(attempts.get(fromNodeId))) + 1 : 1;
        attempts.put(fromNodeId, attempt);
        saveRunContext(fork, attempts, new LinkedHashMap<>());
        fork = runRepository.save(fork);
        enterNode(fork, spec, fromNodeId, attempt, false);
        return getRun(fork.getId());
    }

    @Transactional
    public WorkflowRun cancelRun(String runId) {
        WorkflowRun run = getRun(runId);
        if (RUN_COMPLETED.equals(run.getStatus()) || RUN_FAILED.equals(run.getStatus())
                || RUN_CANCELLED.equals(run.getStatus())) {
            throw new IllegalStateException("workflow run " + runId + " is already "
                    + run.getStatus());
        }
        for (WorkflowNodeRun nodeRun : nodeRunRepository
                .findByWorkflowRunIdOrderByCreatedAtAsc(runId)) {
            if (NODE_PENDING.equals(nodeRun.getStatus())
                    || NODE_RUNNING.equals(nodeRun.getStatus())
                    || NODE_WAITING_DECISION.equals(nodeRun.getStatus())) {
                if (nodeRun.getApprovalId() != null) {
                    expireApproval(nodeRun.getApprovalId(), "Workflow run cancelled");
                }
                cancelChildAgentRun(run, nodeRun);
                cancelChildSubworkflow(run, nodeRun);
                nodeRun.setStatus(NODE_CANCELLED);
                nodeRun.setCompletedAt(Instant.now());
                nodeRunRepository.save(nodeRun);
            }
        }
        String previousStatus = run.getStatus();
        run.setStatus(RUN_CANCELLED);
        run.setCompletedAt(Instant.now());
        updateActive(run, List.of());
        runRepository.save(run);
        appendEvent(runId, null, "WORKFLOW_CANCELLED", ACTOR_OPERATOR, Map.of());
        publishStatusChange(run, previousStatus, null);
        return run;
    }

    // ------------------------------------------------------------------ events

    @EventListener
    @Transactional
    public void onApprovalDecided(ApprovalDecidedEvent event) {
        WorkflowNodeRun nodeRun = nodeRunRepository
                .findFirstByApprovalId(event.getApprovalId().toString())
                .orElse(null);
        if (nodeRun == null || !NODE_WAITING_DECISION.equals(nodeRun.getStatus())) {
            return;
        }
        WorkflowRun run = runRepository.findById(nodeRun.getWorkflowRunId()).orElse(null);
        if (run == null) {
            return;
        }
        Approval approval = approvalRepository.findById(event.getApprovalId()).orElse(null);
        String decision = decisionOf(approval, event);
        if ("EXPIRED".equals(decision)) {
            failRun(run, nodeRun, "GATE_EXPIRED",
                    "decision gate " + nodeRun.getNodeId() + " expired before it was decided",
                    List.of("Re-run the workflow and decide the gate while it is open"));
            return;
        }

        WorkflowSpec spec = specOf(run);
        NodeSpec node = nodeById(spec, nodeRun.getNodeId());
        Map<String, Object> output = new LinkedHashMap<>();
        output.put("decision", decision);
        output.put("selectedKey", approval == null ? null : approval.getAnswer());
        output.put("comment", approval == null ? null : approval.getReason());
        output.put("decidedBy", ACTOR_OPERATOR);
        JsonNode outputJson = mapper.valueToTree(output);

        nodeRun.setStatus(NODE_COMPLETED);
        nodeRun.setOutputJson(write(output));
        nodeRun.setCompletedAt(Instant.now());
        nodeRun.setDurationMs(durationMillis(nodeRun));
        nodeRunRepository.save(nodeRun);

        String previousStatus = run.getStatus();
        run.setStatus(RUN_RUNNING);
        updateActive(run, List.of());
        runRepository.save(run);
        appendEvent(run.getId(), nodeRun.getId(), "GATE_DECIDED", ACTOR_OPERATOR, output);
        publishStatusChange(run, previousStatus, null);

        if (resumeParallelIfAwaiting(run, spec, nodeRun, outputJson)) {
            return;
        }
        advanceFrom(run, spec, node, outputJson, decision);
    }

    @EventListener
    @Transactional
    public void onRunCompleted(RunCompletedEvent event) {
        WorkflowNodeRun nodeRun = nodeRunRepository
                .findFirstByAgentRunId(event.getRunId().toString()).orElse(null);
        if (nodeRun == null || !NODE_RUNNING.equals(nodeRun.getStatus())) {
            return;
        }
        WorkflowRun run = runRepository.findById(nodeRun.getWorkflowRunId()).orElse(null);
        if (run == null) {
            return;
        }
        WorkflowSpec spec = specOf(run);
        NodeSpec node = nodeById(spec, nodeRun.getNodeId());

        if (event.getStatus() == RunStatus.COMPLETED) {
            JsonNode output = parseAgentOutput(event.getFinalOutput());
            nodeRun.setTokenUsageJson(tokenUsage(event.getRunId()));
            completeNode(run, spec, nodeRun, node, output, false);
            return;
        }
        String code = event.getErrorCode() == null || event.getErrorCode().isBlank()
                ? "AGENT_" + event.getStatus().name() : event.getErrorCode();
        String summary = event.getErrorMessage() == null || event.getErrorMessage().isBlank()
                ? "agent run " + event.getRunId() + " ended " + event.getStatus() : event.getErrorMessage();
        failRun(run, nodeRun, code, summary, List.of(
                "Inspect the agent run " + event.getRunId(),
                "Fix the agent configuration or prompt and resume the node"));
    }

    // ------------------------------------------------------------------ start/enter

    private WorkflowRun startRunInternal(WorkflowDefinition definition, Map<String, Object> inputs,
                                         String triggeredBy, String title,
                                         String parentRunId, String parentNodeRunId) {
        WorkflowSpec spec = definitionService.parse(definition.getDefinitionYaml());
        Map<String, Object> resolvedInputs = validateInputs(spec, inputs);
        WorkflowRun run = WorkflowRun.builder()
                .definitionId(definition.getId())
                .definitionSlug(definition.getSlug())
                .definitionVersion(definition.getVersion())
                .title(title == null || title.isBlank() ? definition.getName() : title)
                .status(RUN_RUNNING)
                .inputsJson(write(resolvedInputs))
                .contextJson(write(Map.of(
                        "attempts", new LinkedHashMap<String, Object>(),
                        "edges", new LinkedHashMap<String, Object>())))
                .triggeredBy(triggeredBy == null || triggeredBy.isBlank() ? TRIGGER_USER : triggeredBy)
                .parentRunId(parentRunId)
                .parentNodeRunId(parentNodeRunId)
                .build();
        run = runRepository.save(run);
        publishStatusChange(run, null, null);
        updateActive(run, List.of(spec.entry()));
        appendEvent(run.getId(), null, "WORKFLOW_STARTED", actorOf(run), Map.of(
                "definitionSlug", definition.getSlug(),
                "definitionVersion", definition.getVersion(),
                "entry", spec.entry()));
        Map<String, Object> attempts = new LinkedHashMap<>();
        attempts.put(spec.entry(), 1);
        saveRunContext(run, attempts, new LinkedHashMap<>());
        run = runRepository.save(run);
        enterNode(run, spec, spec.entry(), 1, false);
        return getRun(run.getId());
    }

    private NodeOutcome enterNode(WorkflowRun run, WorkflowSpec spec, String nodeId, int attempt,
                                  boolean contained) {
        NodeSpec node = nodeById(spec, nodeId);
        WorkflowNodeRun nodeRun = WorkflowNodeRun.builder()
                .workflowRunId(run.getId())
                .nodeId(node.id())
                .kind(node.kind() == null ? "UNKNOWN" : node.kind().name())
                .attempt(attempt)
                .status(NODE_RUNNING)
                .inputsSnapshotJson(write(buildContext(run)))
                .startedAt(Instant.now())
                .build();
        nodeRun = nodeRunRepository.save(nodeRun);
        updateActive(run, List.of(nodeId));
        appendEvent(run.getId(), nodeRun.getId(), "NODE_ENTERED", actorOf(run),
                Map.of("nodeId", nodeId, "kind", nodeRun.getKind(), "attempt", attempt));
        return dispatchNode(run, spec, nodeRun, node, contained);
    }

    private NodeOutcome dispatchNode(WorkflowRun run, WorkflowSpec spec, WorkflowNodeRun nodeRun,
                                     NodeSpec node, boolean contained) {
        try {
            return switch (node.kind()) {
                case TOOL -> executeTool(run, spec, nodeRun, node, contained);
                case AGENT -> dispatchAgent(run, spec, nodeRun, node, contained);
                case GATE -> openGate(run, spec, nodeRun, node);
                case REPORT -> executeReport(run, spec, nodeRun, node, contained);
                case PARALLEL -> executeParallel(run, spec, nodeRun, node);
                case SUBWORKFLOW -> executeSubworkflow(run, spec, nodeRun, node, contained);
            };
        } catch (RouteExhaustedException e) {
            failRun(run, nodeRun, "ROUTE_EXHAUSTED", e.getMessage(), List.of(
                    "Raise max_attempts on the route out of '" + e.nodeId() + "'",
                    "Add an on_exhausted escalation node",
                    "Inspect the failing node's output and route conditions"));
            return new NodeOutcome(Outcome.FAILED, nodeRun, null);
        } catch (RuntimeException e) {
            log.warn("workflow node {} failed: {}", node.id(), e.getMessage());
            failRun(run, nodeRun, "NODE_ERROR", e.getMessage(), List.of(
                    "Inspect the node definition and its upstream outputs"));
            return new NodeOutcome(Outcome.FAILED, nodeRun, null);
        }
    }

    // ------------------------------------------------------------------ node kinds

    private NodeOutcome executeTool(WorkflowRun run, WorkflowSpec spec, WorkflowNodeRun nodeRun,
                                    NodeSpec node, boolean contained) {
        Map<String, Object> context = buildContext(run, nodeRun);
        Map<String, Object> arguments = toolArguments(node, context);
        long started = System.currentTimeMillis();
        String result = toolInvocationPort.invokeTool(node.tool(), arguments);
        appendEvent(run.getId(), nodeRun.getId(), "TOOL_INVOKED", actorOf(run), Map.of(
                "tool", node.tool(), "arguments", arguments));
        JsonNode output = parseToolOutput(result);
        return completeNode(run, spec, nodeRun, node, output, contained,
                Duration.ofMillis(System.currentTimeMillis() - started).toMillis());
    }

    private NodeOutcome dispatchAgent(WorkflowRun run, WorkflowSpec spec, WorkflowNodeRun nodeRun,
                                      NodeSpec node, boolean contained) {
        Map<String, Object> context = buildContext(run, nodeRun);
        Agent agent = resolveAgent(node.agent());
        if (agent == null) {
            failRun(run, nodeRun, "AGENT_NOT_FOUND",
                    "no agent matches '" + node.agent() + "'",
                    List.of("Create the agent or point the node at an existing role/name/id"));
            return new NodeOutcome(Outcome.FAILED, nodeRun, null);
        }
        String prompt = node.prompt() == null || node.prompt().isBlank()
                ? "Execute workflow node " + node.id()
                : interpolator.interpolate(node.prompt(), context);
        String lessons = verifiedLessonsBlock(run.getDefinitionSlug());
        if (!lessons.isEmpty()) {
            prompt = prompt + lessons;
        }
        RunResponse response = runService.createRun(CreateRunRequest.builder()
                .agentId(agent.getId())
                .promptSeed(prompt)
                .suppressAutoCard(true)
                .orcaAgentId(blankToNull(node.orcaAgent()))
                .orcaModelId(blankToNull(node.model()))
                .orcaEffort(blankToNull(node.effort()))
                .worktreeSelector(blankToNull(node.worktree()))
                .build());
        nodeRun.setAgentRunId(response.getId().toString());
        nodeRun.setStatus(NODE_RUNNING);
        nodeRunRepository.save(nodeRun);
        String previousStatus = run.getStatus();
        run.setStatus(RUN_RUNNING);
        updateActive(run, List.of(node.id()));
        runRepository.save(run);
        publishStatusChange(run, previousStatus, null);
        appendEvent(run.getId(), nodeRun.getId(), "AGENT_DISPATCHED", actorOf(run), Map.of(
                "agentId", agent.getId().toString(),
                "agentRunId", response.getId().toString()));
        return new NodeOutcome(Outcome.DISPATCHED, nodeRun, null);
    }

    private NodeOutcome openGate(WorkflowRun run, WorkflowSpec spec, WorkflowNodeRun nodeRun,
                                 NodeSpec node) {
        Map<String, Object> context = buildContext(run, nodeRun);
        GateSpec gate = node.gate();
        String markdown = node.prompt() == null || node.prompt().isBlank()
                ? "Approve workflow node " + node.id()
                : interpolator.interpolate(node.prompt(), context);
        String optionsJson = write(gateOptions(gate));
        List<String> artifactIds = artifactRepository
                .findByWorkflowRunIdOrderByCreatedAtAsc(run.getId()).stream()
                .map(WorkflowArtifact::getId)
                .toList();

        Approval approval = Approval.builder()
                .id(UUID.randomUUID())
                .runId(UUID.fromString(run.getId()))
                .status(ApprovalStatus.PENDING)
                .approvalType(Approval.ApprovalType.TOOL_CALL)
                .askType(Approval.AskType.APPROVAL)
                .source(ApprovalSource.LEGACY_GATE)
                .toolName("workflow:" + run.getDefinitionSlug() + ":" + node.id())
                .content(markdown)
                .contentKind(Approval.ContentKind.MARKDOWN)
                .contextMd(markdown)
                .contextMarkdown(markdown)
                .optionsJson(optionsJson)
                .artifactIdsJson(write(artifactIds))
                .riskTier(gateRiskTier(gate))
                .gateContextJson(writeGateContext(gate, node, context))
                .requestedAt(Instant.now())
                .build();
        approval = approvalRepository.save(approval);

        nodeRun.setApprovalId(approval.getId().toString());
        nodeRun.setStatus(NODE_WAITING_DECISION);
        nodeRunRepository.save(nodeRun);
        String previousStatus = run.getStatus();
        run.setStatus(RUN_WAITING_DECISION);
        updateActive(run, List.of(node.id()));
        runRepository.save(run);
        publishStatusChange(run, previousStatus, null);
        appendEvent(run.getId(), nodeRun.getId(), "GATE_OPENED", actorOf(run), Map.of(
                "approvalId", approval.getId().toString(),
                "mode", gate == null || gate.mode() == null ? "APPROVE_REJECT" : gate.mode().name(),
                "options", gateOptions(gate)));
        return new NodeOutcome(Outcome.WAITING, nodeRun, null);
    }

    private NodeOutcome executeReport(WorkflowRun run, WorkflowSpec spec, WorkflowNodeRun nodeRun,
                                      NodeSpec node, boolean contained) {
        Map<String, Object> context = buildContext(run, nodeRun);
        Map<String, Object> variables = interpolator.interpolateMap(node.args(), context);
        WorkflowReportPort.ReportRender render;
        if (node.prompt() != null && !node.prompt().isBlank()) {
            String html = HtmlSanitizer.sanitize(interpolator.interpolate(node.prompt(), context));
            String name = node.report() == null || node.report().isBlank()
                    ? node.id() : node.report();
            render = new WorkflowReportPort.ReportRender(name, html, "text/html");
        } else {
            if (!hasRichContent(variables)) {
                String upstreamText = latestUpstreamAgentOutputText(run, nodeRun);
                if (upstreamText != null && !upstreamText.isBlank()) {
                    Map<String, Object> enriched = new LinkedHashMap<>();
                    enriched.put("upstreamAgentOutput", upstreamText);
                    variables = enriched;
                }
            }
            render = reportPort.render(node.report(), node.title(), variables);
        }
        String artifactName = render.name().endsWith(".html")
                ? render.name() : render.name() + ".html";
        var artifact = artifactService.registerInline(run.getId(), nodeRun.getId(), artifactName,
                ArtifactKind.HTML, render.mimeType() == null ? "text/html" : render.mimeType(),
                render.html(), write(Map.of("nodeId", node.id(), "report", render.name())));
        Map<String, Object> output = new LinkedHashMap<>();
        output.put("artifactId", artifact.getId());
        output.put("name", artifact.getName());
        output.put("mimeType", artifact.getMimeType());
        String reportTitle = node.title() == null || node.title().isBlank()
                ? render.name() : node.title();
        if (reportPersistencePort.isPresent()) {
            String reportId = reportPersistencePort.get().persistReport(
                    run.getId(), run.getDefinitionSlug(), node.id(), reportTitle, render.html());
            if (reportId != null) {
                output.put("reportId", reportId);
            }
        }
        appendEvent(run.getId(), nodeRun.getId(), "REPORT_GENERATED", actorOf(run),
                Map.of("artifactId", artifact.getId(), "name", artifact.getName()));
        return completeNode(run, spec, nodeRun, node, mapper.valueToTree(output), contained);
    }

    private static boolean hasRichContent(Map<String, Object> variables) {
        if (variables == null || variables.isEmpty()) {
            return false;
        }
        for (Object value : variables.values()) {
            if (value != null && !String.valueOf(value).isBlank()) {
                return true;
            }
        }
        return false;
    }

    /**
     * The latest completed upstream AGENT node's text output, used by REPORT nodes
     * that declare neither a prompt nor args so their report is never an empty shell.
     */
    private String latestUpstreamAgentOutputText(WorkflowRun run, WorkflowNodeRun currentNodeRun) {
        List<WorkflowNodeRun> nodeRuns =
                nodeRunRepository.findByWorkflowRunIdOrderByCreatedAtAsc(run.getId());
        WorkflowNodeRun latest = null;
        for (WorkflowNodeRun candidate : nodeRuns) {
            if (candidate == null
                    || (currentNodeRun != null && currentNodeRun.getId() != null
                    && currentNodeRun.getId().equals(candidate.getId()))
                    || !"AGENT".equals(candidate.getKind())
                    || candidate.getOutputJson() == null
                    || candidate.getOutputJson().isBlank()) {
                continue;
            }
            latest = candidate;
        }
        if (latest == null) {
            return null;
        }
        return agentOutputText(readMap(latest.getOutputJson()));
    }

    private static String agentOutputText(Map<String, Object> output) {
        if (output == null || output.isEmpty()) {
            return null;
        }
        Object text = output.get("text");
        if (text != null && !String.valueOf(text).isBlank()) {
            return String.valueOf(text);
        }
        StringBuilder rendered = new StringBuilder();
        for (Map.Entry<String, Object> entry : output.entrySet()) {
            if (entry.getValue() == null || String.valueOf(entry.getValue()).isBlank()) {
                continue;
            }
            if (rendered.length() > 0) {
                rendered.append('\n');
            }
            rendered.append(entry.getKey()).append(": ").append(entry.getValue());
        }
        return rendered.length() == 0 ? null : rendered.toString();
    }

    private NodeOutcome executeSubworkflow(WorkflowRun run, WorkflowSpec spec,
                                           WorkflowNodeRun nodeRun, NodeSpec node,
                                           boolean contained) {
        WorkflowDefinition childDefinition =
                definitionService.resolveBySlugForSubworkflow(node.subworkflow());
        Map<String, Object> childInputs =
                interpolator.interpolateMap(node.args(), buildContext(run, nodeRun));
        String title = (node.title() == null || node.title().isBlank()
                ? childDefinition.getName() : node.title()) + " (" + run.getDefinitionSlug() + ")";
        WorkflowRun child = startRunInternal(childDefinition, childInputs, TRIGGER_SUBWORKFLOW,
                title, run.getId(), nodeRun.getId());
        appendEvent(run.getId(), nodeRun.getId(), "SUBWORKFLOW_STARTED", actorOf(run), Map.of(
                "childRunId", child.getId(), "subworkflow", node.subworkflow()));
        WorkflowNodeRun reloaded = nodeRunRepository.findById(nodeRun.getId()).orElse(nodeRun);
        if (NODE_RUNNING.equals(reloaded.getStatus())) {
            reloaded.setCheckpointStateJson(write(Map.of("childRunId", child.getId())));
            nodeRunRepository.save(reloaded);
        }
        if (NODE_COMPLETED.equals(reloaded.getStatus())) {
            return new NodeOutcome(Outcome.COMPLETED, reloaded,
                    parseJson(reloaded.getOutputJson()));
        }
        if (NODE_FAILED.equals(reloaded.getStatus()) || NODE_CANCELLED.equals(reloaded.getStatus())) {
            return new NodeOutcome(Outcome.FAILED, reloaded, null);
        }
        return new NodeOutcome(Outcome.WAITING, reloaded, null);
    }

    // ------------------------------------------------------------------ parallel

    private NodeOutcome executeParallel(WorkflowRun run, WorkflowSpec spec,
                                        WorkflowNodeRun nodeRun, NodeSpec node) {
        ParallelSpec parallel = node.parallel();
        Map<String, Object> checkpoint = new LinkedHashMap<>();
        checkpoint.put("branchIndex", 0);
        checkpoint.put("nodeIndex", 0);
        checkpoint.put("branchOutputs", new LinkedHashMap<String, Object>());
        checkpoint.put("completedBranches", new ArrayList<String>());
        checkpoint.put("awaitingNodeRunId", null);
        checkpoint.put("join", parallel.joinMode().name());
        return runParallel(run, spec, nodeRun, node, parallel, checkpoint);
    }

    @SuppressWarnings("unchecked")
    private NodeOutcome runParallel(WorkflowRun run, WorkflowSpec spec, WorkflowNodeRun nodeRun,
                                    NodeSpec node, ParallelSpec parallel,
                                    Map<String, Object> checkpoint) {
        List<BranchSpec> branches = parallel.branches() == null ? List.of() : parallel.branches();
        Map<String, Object> branchOutputs =
                (Map<String, Object>) checkpoint.computeIfAbsent("branchOutputs",
                        key -> new LinkedHashMap<String, Object>());
        List<String> completedBranches =
                (List<String>) checkpoint.computeIfAbsent("completedBranches",
                        key -> new ArrayList<String>());
        int branchIndex = ((Number) checkpoint.getOrDefault("branchIndex", 0)).intValue();
        int nodeIndex = ((Number) checkpoint.getOrDefault("nodeIndex", 0)).intValue();

        while (branchIndex < branches.size()) {
            BranchSpec branch = branches.get(branchIndex);
            Map<String, Object> outputs = (Map<String, Object>) branchOutputs
                    .computeIfAbsent(branch.name(), key -> new LinkedHashMap<String, Object>());
            List<String> branchNodes = branch.nodes() == null ? List.of() : branch.nodes();
            while (nodeIndex < branchNodes.size()) {
                String childId = branchNodes.get(nodeIndex);
                checkpoint.put("awaitingNodeRunId", null);
                checkpoint.put("currentNodeId", childId);
                nodeRun.setCheckpointStateJson(write(checkpoint));
                nodeRunRepository.save(nodeRun);

                NodeOutcome outcome = enterNode(run, spec, childId, 1, true);
                checkpoint.put("currentNodeId", null);
                if (outcome.outcome() == Outcome.WAITING
                        || outcome.outcome() == Outcome.DISPATCHED) {
                    checkpoint.put("awaitingNodeRunId", outcome.nodeRun().getId());
                    nodeRun.setCheckpointStateJson(write(checkpoint));
                    nodeRunRepository.save(nodeRun);
                    return new NodeOutcome(Outcome.WAITING, nodeRun, null);
                }
                if (outcome.outcome() == Outcome.FAILED) {
                    WorkflowNodeRun child = outcome.nodeRun();
                    nodeRun.setStatus(NODE_FAILED);
                    nodeRun.setErrorCode(child != null && child.getErrorCode() != null
                            ? child.getErrorCode() : "NODE_ERROR");
                    nodeRun.setErrorSummary(child != null && child.getErrorSummary() != null
                            ? child.getErrorSummary() : "parallel branch failed");
                    nodeRun.setCompletedAt(Instant.now());
                    nodeRun.setDurationMs(durationMillis(nodeRun));
                    nodeRunRepository.save(nodeRun);
                    appendEvent(run.getId(), nodeRun.getId(), "NODE_FAILED", actorOf(run), Map.of(
                            "nodeId", nodeRun.getNodeId(), "errorCode", nodeRun.getErrorCode(),
                            "errorSummary", nodeRun.getErrorSummary()));
                    return new NodeOutcome(Outcome.FAILED, nodeRun, null);
                }
                if (outcome.output() != null) {
                    outputs.put(childId, outputAsMap(outcome.output()));
                }
                nodeIndex++;
            }
            completedBranches.add(branch.name());
            branchIndex++;
            nodeIndex = 0;
            checkpoint.put("branchIndex", branchIndex);
            checkpoint.put("nodeIndex", nodeIndex);
            if (parallel.joinMode() == ParallelSpec.JoinMode.ANY) {
                branchIndex = branches.size();
                break;
            }
        }

        Map<String, Object> merged = new LinkedHashMap<>();
        merged.put("branches", branchOutputs);
        merged.put("completedBranches", completedBranches);
        merged.put("join", parallel.joinMode().name());
        return completeNode(run, spec, nodeRun, node, mapper.valueToTree(merged), false);
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> outputAsMap(JsonNode output) {
        if (output == null || output.isNull()) {
            return new LinkedHashMap<>();
        }
        if (output.isObject()) {
            return mapper.convertValue(output, Map.class);
        }
        return Map.of("value", mapper.convertValue(output, Object.class));
    }

    @SuppressWarnings("unchecked")
    private boolean resumeParallelIfAwaiting(WorkflowRun run, WorkflowSpec spec,
                                             WorkflowNodeRun completed, JsonNode output) {
        if ("PARALLEL".equals(completed.getKind())) {
            return false;
        }
        for (WorkflowNodeRun candidate : nodeRunRepository
                .findByWorkflowRunIdAndStatus(run.getId(), NODE_RUNNING)) {
            if (!"PARALLEL".equals(candidate.getKind())) {
                continue;
            }
            Map<String, Object> checkpoint = readMap(candidate.getCheckpointStateJson());
            if (!completed.getId().equals(checkpoint.get("awaitingNodeRunId"))) {
                continue;
            }
            NodeSpec parallelNode = nodeById(spec, candidate.getNodeId());
            ParallelSpec parallel = parallelNode.parallel();
            Map<String, Object> branchOutputs =
                    (Map<String, Object>) checkpoint.computeIfAbsent("branchOutputs",
                            key -> new LinkedHashMap<String, Object>());
            int branchIndex = ((Number) checkpoint.getOrDefault("branchIndex", 0)).intValue();
            int nodeIndex = ((Number) checkpoint.getOrDefault("nodeIndex", 0)).intValue();
            List<BranchSpec> branches = parallel.branches() == null ? List.of() : parallel.branches();
            if (branchIndex < branches.size()) {
                BranchSpec branch = branches.get(branchIndex);
                Map<String, Object> outputs = (Map<String, Object>) branchOutputs
                        .computeIfAbsent(branch.name(), key -> new LinkedHashMap<String, Object>());
                String childId = branch.nodes() == null || nodeIndex >= branch.nodes().size()
                        ? completed.getNodeId() : branch.nodes().get(nodeIndex);
                if (output != null) {
                    outputs.put(childId, outputAsMap(output));
                }
                checkpoint.put("nodeIndex", nodeIndex + 1);
            }
            checkpoint.put("awaitingNodeRunId", null);
            candidate.setCheckpointStateJson(write(checkpoint));
            nodeRunRepository.save(candidate);
            runParallel(run, spec, candidate, parallelNode, parallel, checkpoint);
            return true;
        }
        return false;
    }

    // ------------------------------------------------------------------ completion/advance

    private NodeOutcome completeNode(WorkflowRun run, WorkflowSpec spec, WorkflowNodeRun nodeRun,
                                     NodeSpec node, JsonNode output, boolean contained) {
        return completeNode(run, spec, nodeRun, node, output, contained,
                durationMillis(nodeRun));
    }

    private NodeOutcome completeNode(WorkflowRun run, WorkflowSpec spec, WorkflowNodeRun nodeRun,
                                     NodeSpec node, JsonNode output, boolean contained,
                                     long durationMs) {
        nodeRun.setStatus(NODE_COMPLETED);
        nodeRun.setOutputJson(output == null ? "{}" : write(output));
        nodeRun.setDurationMs(durationMs);
        nodeRun.setCompletedAt(Instant.now());
        nodeRunRepository.save(nodeRun);
        updateActive(run, List.of());
        runRepository.save(run);
        appendEvent(run.getId(), nodeRun.getId(), "NODE_COMPLETED", actorOf(run),
                Map.of("nodeId", node.id(), "durationMs", durationMs));

        if (resumeParallelIfAwaiting(run, spec, nodeRun, output)) {
            return new NodeOutcome(Outcome.COMPLETED, nodeRun, output);
        }
        if (contained) {
            return new NodeOutcome(Outcome.COMPLETED, nodeRun, output);
        }
        advanceFrom(run, spec, node, output, decisionOf(output));
        return new NodeOutcome(Outcome.COMPLETED, nodeRun, output);
    }

    private void advanceFrom(WorkflowRun run, WorkflowSpec spec, NodeSpec node, JsonNode output,
                             String decision) {
        RouteEvaluator.RouteChoice choice = routeEvaluator.choose(node, output, decision);
        if (isUnroutedGateRejection(node, decision, choice)) {
            failRun(run, null, node.id(), "GATE_REJECTED",
                    "Gate " + node.id() + " rejected by operator",
                    List.of("Review the gate decision and start a new run",
                            "Add an explicit REJECTED route to the gate if rejection should continue"));
            return;
        }
        String target = choice.target();
        if (target == null || target.isBlank() || END.equals(target)) {
            completeRun(run);
            return;
        }
        Map<String, Object> attempts = readAttempts(run);
        Map<String, Object> edges = readEdgeAttempts(run);
        int nextAttempt;
        if (attempts.containsKey(target)) {
            Integer maxAttempts = choice.maxAttempts();
            if (maxAttempts == null) {
                // Every cycle carries at least one max_attempts edge (WorkflowValidator);
                // re-entering through an unbounded forward edge stays finite while that
                // bounded edge has budget left.
                nextAttempt = Integer.parseInt(String.valueOf(attempts.get(target))) + 1;
            } else {
                String edgeKey = node.id() + "->" + target;
                int traversals = Integer.parseInt(String.valueOf(edges.getOrDefault(edgeKey, 0)));
                if (traversals >= maxAttempts) {
                    String exhausted = choice.onExhausted();
                    if (exhausted == null || exhausted.isBlank()) {
                        RouteExhaustedException exception =
                                new RouteExhaustedException(node.id(), target, maxAttempts);
                        failRun(run, null, node.id(), "ROUTE_EXHAUSTED", exception.getMessage(), List.of(
                                "Raise max_attempts on the route out of '" + node.id() + "'",
                                "Add an on_exhausted escalation node",
                                "Inspect the failing node's output and route conditions"));
                        return;
                    }
                    if (END.equals(exhausted)) {
                        completeRun(run);
                        return;
                    }
                    target = exhausted;
                    nextAttempt = attempts.containsKey(target)
                            ? Integer.parseInt(String.valueOf(attempts.get(target))) + 1 : 1;
                } else {
                    edges.put(edgeKey, traversals + 1);
                    nextAttempt = Integer.parseInt(String.valueOf(attempts.get(target))) + 1;
                }
            }
        } else {
            nextAttempt = 1;
        }
        attempts.put(target, nextAttempt);
        saveRunContext(run, attempts, edges);
        runRepository.save(run);
        enterNode(run, spec, target, nextAttempt, false);
    }

    private static boolean isUnroutedGateRejection(NodeSpec node, String decision,
                                                   RouteEvaluator.RouteChoice choice) {
        if (node == null || node.kind() != NodeKind.GATE
                || decision == null || !"REJECTED".equalsIgnoreCase(decision)
                || choice == null || choice.fromRoute()) {
            return false;
        }
        boolean approveReject = node.gate() == null || node.gate().mode() == null
                || node.gate().mode() == GateMode.APPROVE_REJECT;
        return approveReject;
    }

    private void completeRun(WorkflowRun run) {        String previousStatus = run.getStatus();
        run.setStatus(RUN_COMPLETED);
        run.setCompletedAt(Instant.now());
        updateActive(run, List.of());
        runRepository.save(run);
        appendEvent(run.getId(), null, "WORKFLOW_COMPLETED", actorOf(run), Map.of());
        publishStatusChange(run, previousStatus, null);
        notifyParent(run);
    }

    private void failRun(WorkflowRun run, WorkflowNodeRun nodeRun, String errorCode,
                         String errorSummary, List<String> suggestedActions) {
        failRun(run, nodeRun, nodeRun == null ? null : nodeRun.getNodeId(), errorCode,
                errorSummary, suggestedActions);
    }

    private void failRun(WorkflowRun run, WorkflowNodeRun nodeRun, String failedNodeId,
                         String errorCode, String errorSummary, List<String> suggestedActions) {
        if (nodeRun != null) {
            nodeRun.setStatus(NODE_FAILED);
            nodeRun.setErrorCode(errorCode);
            nodeRun.setErrorSummary(errorSummary);
            nodeRun.setCompletedAt(Instant.now());
            nodeRun.setDurationMs(durationMillis(nodeRun));
            nodeRunRepository.save(nodeRun);
            appendEvent(run.getId(), nodeRun.getId(), "NODE_FAILED", actorOf(run), Map.of(
                    "nodeId", nodeRun.getNodeId(), "errorCode", errorCode,
                    "errorSummary", errorSummary == null ? "" : errorSummary));
        }
        String previousStatus = run.getStatus();
        run.setStatus(RUN_FAILED);
        run.setFailureBriefJson(write(buildFailureBrief(
                run, failedNodeId, errorCode, errorSummary, suggestedActions)));
        run.setCompletedAt(Instant.now());
        updateActive(run, List.of());
        runRepository.save(run);
        appendEvent(run.getId(), nodeRun == null ? null : nodeRun.getId(), "WORKFLOW_FAILED",
                actorOf(run), Map.of("errorCode", errorCode,
                        "errorSummary", errorSummary == null ? "" : errorSummary));
        publishStatusChange(run, previousStatus, errorSummary);
        notifyParent(run);
    }

    private void notifyParent(WorkflowRun child) {
        if (child.getParentNodeRunId() == null) {
            return;
        }
        WorkflowNodeRun parentNode = nodeRunRepository.findById(child.getParentNodeRunId())
                .orElse(null);
        if (parentNode == null
                || NODE_COMPLETED.equals(parentNode.getStatus())
                || NODE_FAILED.equals(parentNode.getStatus())
                || NODE_CANCELLED.equals(parentNode.getStatus())) {
            return;
        }
        WorkflowRun parentRun = runRepository.findById(parentNode.getWorkflowRunId()).orElse(null);
        if (parentRun == null || RUN_CANCELLED.equals(parentRun.getStatus())) {
            return;
        }
        WorkflowSpec spec = specOf(parentRun);
        NodeSpec parentSpec = nodeById(spec, parentNode.getNodeId());
        boolean contained = isContainedInParallel(parentRun, parentNode);
        Map<String, Object> childContext = buildContext(child);
        if (RUN_COMPLETED.equals(child.getStatus())) {
            Map<String, Object> output = new LinkedHashMap<>();
            output.put("childRunId", child.getId());
            output.put("status", child.getStatus());
            output.put("context", childContext);
            output.put("outputs", childContext.get("nodes"));
            completeNode(parentRun, spec, parentNode, parentSpec,
                    mapper.valueToTree(output), contained);
            return;
        }
        Map<String, Object> brief = readMap(child.getFailureBriefJson());
        String summary = String.valueOf(brief.getOrDefault("errorSummary",
                "subworkflow run " + child.getId() + " ended " + child.getStatus()));
        failRun(parentRun, parentNode, "SUBWORKFLOW_FAILED", summary, List.of(
                "Inspect child workflow run " + child.getId(),
                "Fix the child definition and resume the SUBWORKFLOW node"));
    }

    private boolean isContainedInParallel(WorkflowRun run, WorkflowNodeRun nodeRun) {
        for (WorkflowNodeRun candidate : nodeRunRepository
                .findByWorkflowRunIdAndStatus(run.getId(), NODE_RUNNING)) {
            if (!"PARALLEL".equals(candidate.getKind())) {
                continue;
            }
            Map<String, Object> checkpoint = readMap(candidate.getCheckpointStateJson());
            if (nodeRun.getId().equals(checkpoint.get("awaitingNodeRunId"))
                    || nodeRun.getNodeId().equals(checkpoint.get("currentNodeId"))) {
                return true;
            }
        }
        return false;
    }

    // ------------------------------------------------------------------ context

    private static final int LESSON_PROMPT_LIMIT = 8;

    /**
     * The verified operator rules an AGENT node must obey: the definition's own
     * domain first, then the cross-workflow {@code general} rules.
     */
    private String verifiedLessonsBlock(String definitionSlug) {
        List<DecisionLesson> verified = new ArrayList<>();
        if (definitionSlug != null && !definitionSlug.isBlank()) {
            verified.addAll(lessonRepository.findByDomainAndStatusOrderByHitCountDesc(
                    definitionSlug, DecisionLessonService.STATUS_VERIFIED));
        }
        verified.addAll(lessonRepository.findByDomainAndStatusOrderByHitCountDesc(
                DecisionLessonService.DOMAIN_GENERAL, DecisionLessonService.STATUS_VERIFIED));
        List<DecisionLesson> rules = verified.stream()
                .filter(lesson -> lesson != null && lesson.getRuleSummary() != null
                        && !lesson.getRuleSummary().isBlank())
                .limit(LESSON_PROMPT_LIMIT)
                .toList();
        if (rules.isEmpty()) {
            return "";
        }
        StringBuilder block = new StringBuilder("\n\n## Verified Operator Lessons\n");
        for (DecisionLesson lesson : rules) {
            block.append("- ").append(lesson.getRuleSummary().trim())
                    .append(" (domain: ").append(lesson.getDomain())
                    .append(", hits: ").append(lesson.getHitCount()).append(")\n");
        }
        return block.toString();
    }

    private Map<String, Object> buildContext(WorkflowRun run) {
        return buildContext(run, null);
    }

    private Map<String, Object> buildContext(WorkflowRun run, WorkflowNodeRun currentNodeRun) {
        Map<String, Object> context = new LinkedHashMap<>();
        Map<String, Object> runContext = new LinkedHashMap<>();
        runContext.put("id", run.getId());
        runContext.put("definitionId", run.getDefinitionId());
        runContext.put("definitionSlug", run.getDefinitionSlug());
        runContext.put("definitionVersion", run.getDefinitionVersion());
        runContext.put("title", run.getTitle());
        runContext.put("status", run.getStatus());
        context.put("run", runContext);
        if (currentNodeRun != null) {
            Map<String, Object> nodeRunContext = new LinkedHashMap<>();
            nodeRunContext.put("id", currentNodeRun.getId());
            nodeRunContext.put("nodeId", currentNodeRun.getNodeId());
            nodeRunContext.put("kind", currentNodeRun.getKind());
            nodeRunContext.put("attempt", currentNodeRun.getAttempt());
            nodeRunContext.put("status", currentNodeRun.getStatus());
            context.put("nodeRun", nodeRunContext);
        }
        context.put("inputs", readMap(run.getInputsJson()));
        Map<String, Object> nodes = new LinkedHashMap<>();
        List<WorkflowNodeRun> nodeRuns =
                nodeRunRepository.findByWorkflowRunIdOrderByCreatedAtAsc(run.getId());
        Map<String, WorkflowNodeRun> latest = new LinkedHashMap<>();
        for (WorkflowNodeRun nodeRun : nodeRuns) {
            latest.merge(nodeRun.getNodeId(), nodeRun,
                    (first, second) -> second.getAttempt() >= first.getAttempt() ? second : first);
        }
        for (Map.Entry<String, WorkflowNodeRun> entry : latest.entrySet()) {
            Map<String, Object> node = new LinkedHashMap<>();
            node.put("output", readMap(entry.getValue().getOutputJson()));
            node.put("status", entry.getValue().getStatus());
            node.put("attempt", entry.getValue().getAttempt());
            node.put("agentRunId", entry.getValue().getAgentRunId());
            node.put("artifacts", new LinkedHashMap<String, Object>());
            nodes.put(entry.getKey(), node);
        }
        Map<String, String> nodeIdByRunId = nodeRuns.stream()
                .collect(Collectors.toMap(WorkflowNodeRun::getId, WorkflowNodeRun::getNodeId,
                        (first, second) -> second));
        for (WorkflowArtifact artifact : artifactRepository
                .findByWorkflowRunIdOrderByCreatedAtAsc(run.getId())) {
            String nodeId = artifact.getNodeRunId() == null
                    ? null : nodeIdByRunId.get(artifact.getNodeRunId());
            if (nodeId == null) {
                continue;
            }
            Map<String, Object> node = (Map<String, Object>) nodes.get(nodeId);
            Map<String, Object> artifacts = (Map<String, Object>) node.get("artifacts");
            artifacts.put(artifact.getName(), artifact.getId());
        }
        context.put("nodes", nodes);
        return context;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> toolArguments(NodeSpec node, Map<String, Object> context) {
        if (node.args() != null && !node.args().isEmpty()) {
            return interpolator.interpolateMap(node.args(), context);
        }
        if (node.prompt() != null && !node.prompt().isBlank()) {
            String interpolated = interpolator.interpolate(node.prompt(), context);
            JsonNode parsed = tryParse(interpolated);
            if (parsed != null && parsed.isObject()) {
                return mapper.convertValue(parsed, Map.class);
            }
            return Map.of("input", interpolated);
        }
        return new LinkedHashMap<>();
    }

    private JsonNode parseToolOutput(String result) {
        if (result == null || result.isBlank()) {
            return mapper.createObjectNode();
        }
        JsonNode parsed = tryParse(result);
        if (parsed == null) {
            ObjectNode wrapper = mapper.createObjectNode();
            wrapper.put("text", result);
            return wrapper;
        }
        return parsed;
    }

    private void cancelChildAgentRun(WorkflowRun run, WorkflowNodeRun nodeRun) {
        String agentRunId = nodeRun.getAgentRunId();
        if (agentRunId == null || agentRunId.isBlank()) {
            return;
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("agentRunId", agentRunId);
        payload.put("nodeId", nodeRun.getNodeId());
        try {
            runService.cancelRun(UUID.fromString(agentRunId));
            payload.put("status", "CANCELLED");
        } catch (RuntimeException e) {
            log.debug("child agent run {} could not be cancelled from workflow cancel: {}",
                    agentRunId, e.getMessage());
            payload.put("status", "SKIPPED");
            payload.put("reason", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
        }
        appendEvent(run.getId(), nodeRun.getId(), "CHILD_RUN_CANCELLED", ACTOR_OPERATOR, payload);
    }

    private void cancelChildSubworkflow(WorkflowRun run, WorkflowNodeRun nodeRun) {
        if (!"SUBWORKFLOW".equals(nodeRun.getKind())) {
            return;
        }
        Object childRunId = readMap(nodeRun.getCheckpointStateJson()).get("childRunId");
        if (childRunId == null || String.valueOf(childRunId).isBlank()) {
            return;
        }
        String childId = String.valueOf(childRunId);
        WorkflowRun child = runRepository.findById(childId).orElse(null);
        if (child == null || RUN_COMPLETED.equals(child.getStatus())
                || RUN_FAILED.equals(child.getStatus()) || RUN_CANCELLED.equals(child.getStatus())) {
            return;
        }
        try {
            cancelRun(childId);
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("childRunId", childId);
            payload.put("nodeId", nodeRun.getNodeId());
            payload.put("status", "CANCELLED");
            appendEvent(run.getId(), nodeRun.getId(), "CHILD_RUN_CANCELLED", ACTOR_OPERATOR, payload);
        } catch (RuntimeException e) {
            log.debug("child subworkflow run {} could not be cancelled from workflow cancel: {}",
                    childId, e.getMessage());
        }
    }

    private JsonNode parseAgentOutput(String finalOutput) {
        ObjectNode wrapper = mapper.createObjectNode();
        wrapper.put("text", finalOutput == null ? "" : finalOutput);
        if (finalOutput == null || finalOutput.isBlank()) {
            return wrapper;
        }
        JsonNode parsed = tryParse(finalOutput);
        if (parsed != null && parsed.isObject()) {
            mergeObject(wrapper, parsed);
        } else {
            JsonNode fenced = parseFencedJson(finalOutput);
            if (fenced != null) {
                mergeObject(wrapper, fenced);
            }
        }
        if (!wrapper.hasNonNull("verdict") || wrapper.path("verdict").asText().isBlank()) {
            String verdict = extractVerdict(finalOutput);
            if (verdict != null) {
                wrapper.put("verdict", verdict);
                wrapper.put("feedback", finalOutput);
            }
        }
        return wrapper;
    }

    private void mergeObject(ObjectNode target, JsonNode source) {
        source.fields().forEachRemaining(entry -> target.set(entry.getKey(), entry.getValue()));
    }

    private JsonNode parseFencedJson(String text) {
        Matcher matcher = FENCED_JSON.matcher(text);
        while (matcher.find()) {
            JsonNode parsed = tryParse(matcher.group(1).trim());
            if (parsed != null && parsed.isObject()) {
                return parsed;
            }
        }
        return null;
    }

    private static String extractVerdict(String text) {
        Matcher labeled = VERDICT_LABEL.matcher(text);
        if (labeled.find()) {
            return labeled.group(1).toUpperCase(Locale.ROOT);
        }
        Matcher standalone = VERDICT_TOKEN.matcher(text);
        if (standalone.find()) {
            return standalone.group(1);
        }
        return null;
    }

    private String tokenUsage(UUID agentRunId) {
        Optional<Run> run = agentRunRepository.findById(agentRunId);
        if (run.isEmpty()) {
            return null;
        }
        Run value = run.get();
        Map<String, Object> usage = new LinkedHashMap<>();
        usage.put("inputTokens", value.getInputTokens());
        usage.put("outputTokens", value.getOutputTokens());
        usage.put("totalTokens", value.getTotalTokensUsed());
        return write(usage);
    }

    private Agent resolveAgent(String reference) {
        if (reference == null || reference.isBlank()) {
            return null;
        }
        try {
            Optional<Agent> byId = agentRepository.findById(UUID.fromString(reference));
            if (byId.isPresent()) {
                return byId.get();
            }
        } catch (IllegalArgumentException ignored) {
            // not a UUID: fall through to name/role
        }
        Optional<Agent> byName = agentRepository.findByName(reference);
        if (byName.isPresent()) {
            return byName.get();
        }
        return agentRepository.findByRole(reference).stream()
                .filter(agent -> agent.getHealthStatus() != HealthStatus.RETIRED)
                .findFirst()
                .orElse(null);
    }

    private static String gateRiskTier(GateSpec gate) {
        if (gate == null || gate.riskTier() == null || gate.riskTier().isBlank()) {
            return null;
        }
        return gate.riskTier().trim().toUpperCase(Locale.ROOT);
    }

    /**
     * Renders the optional structured decision-card fields into one JSON object. A
     * gate that declares none of them keeps the legacy markdown-only card (null).
     */
    private String writeGateContext(GateSpec gate, NodeSpec node, Map<String, Object> context) {
        if (gate == null) {
            return null;
        }
        boolean hasLinks = gate.links() != null && !gate.links().isEmpty();
        boolean hasMetrics = gate.metrics() != null && !gate.metrics().isEmpty();
        boolean structured = !blank(gate.title())
                || !blank(gate.riskTier())
                || !blank(gate.summaryMarkdown())
                || hasLinks
                || hasMetrics
                || !blank(gate.approveLabel())
                || !blank(gate.rejectLabel())
                || !blank(gate.approveEffect())
                || !blank(gate.rejectEffect());
        if (!structured) {
            return null;
        }
        Map<String, Object> gateContext = new LinkedHashMap<>();
        String title = !blank(gate.title())
                ? interpolator.interpolate(gate.title(), context)
                : (!blank(node.title()) ? interpolator.interpolate(node.title(), context) : null);
        if (!blank(title)) {
            gateContext.put("title", title.trim());
        }
        String riskTier = gateRiskTier(gate);
        if (riskTier != null) {
            gateContext.put("riskTier", riskTier);
        }
        if (!blank(gate.summaryMarkdown())) {
            gateContext.put("summaryMarkdown",
                    interpolator.interpolate(gate.summaryMarkdown(), context));
        }
        if (hasLinks) {
            List<Map<String, Object>> links = new ArrayList<>();
            for (GateLink link : gate.links()) {
                if (link == null) {
                    continue;
                }
                String label = interpolateGateValue(link.label(), context);
                String url = interpolateGateValue(link.url(), context);
                if (blank(label) && blank(url)) {
                    continue;
                }
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("label", blank(label) ? url : label);
                item.put("url", url == null ? "" : url.trim());
                links.add(item);
            }
            if (!links.isEmpty()) {
                gateContext.put("links", links);
            }
        }
        if (hasMetrics) {
            List<Map<String, Object>> metrics = new ArrayList<>();
            for (GateMetric metric : gate.metrics()) {
                if (metric == null) {
                    continue;
                }
                String label = interpolateGateValue(metric.label(), context);
                String value = interpolateGateValue(metric.value(), context);
                if (blank(label) && blank(value)) {
                    continue;
                }
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("label", label == null ? "" : label);
                item.put("value", value == null ? "" : value);
                metrics.add(item);
            }
            if (!metrics.isEmpty()) {
                gateContext.put("metrics", metrics);
            }
        }
        String approveLabel = interpolateGateValue(gate.approveLabel(), context);
        String rejectLabel = interpolateGateValue(gate.rejectLabel(), context);
        gateContext.put("approveLabel", blank(approveLabel) ? "Approve" : approveLabel);
        gateContext.put("rejectLabel", blank(rejectLabel) ? "Reject" : rejectLabel);
        String approveEffect = interpolateGateValue(gate.approveEffect(), context);
        if (!blank(approveEffect)) {
            gateContext.put("approveEffect", approveEffect);
        }
        String rejectEffect = interpolateGateValue(gate.rejectEffect(), context);
        if (!blank(rejectEffect)) {
            gateContext.put("rejectEffect", rejectEffect);
        }
        return write(gateContext);
    }

    private String interpolateGateValue(String template, Map<String, Object> context) {
        if (blank(template)) {
            return null;
        }
        return interpolator.interpolate(template, context);
    }

    private static boolean blank(String value) {
        return value == null || value.isBlank();
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }

    // ------------------------------------------------------------------ helpers

    private WorkflowSpec specOf(WorkflowRun run) {
        WorkflowDefinition definition = definitionRepository.findById(run.getDefinitionId())
                .orElseThrow(() -> new WorkflowNotFoundException(
                        "workflow definition", run.getDefinitionId()));
        return definitionService.parse(definition.getDefinitionYaml());
    }

    private static Map<String, NodeSpec> byId(WorkflowSpec spec) {
        Map<String, NodeSpec> nodes = new LinkedHashMap<>();
        if (spec.nodes() != null) {
            for (NodeSpec node : spec.nodes()) {
                if (node != null && node.id() != null) {
                    nodes.put(node.id(), node);
                }
            }
        }
        return nodes;
    }

    private static NodeSpec nodeById(WorkflowSpec spec, String nodeId) {
        NodeSpec node = byId(spec).get(nodeId);
        if (node == null) {
            throw new IllegalArgumentException("workflow node '" + nodeId + "' is not defined");
        }
        return node;
    }

    private Map<String, Object> validateInputs(WorkflowSpec spec, Map<String, Object> inputs) {
        Map<String, Object> resolved = new LinkedHashMap<>();
        if (inputs != null) {
            resolved.putAll(inputs);
        }
        List<String> missing = new ArrayList<>();
        for (InputParamSpec input : spec.inputs() == null ? List.<InputParamSpec>of() : spec.inputs()) {
            if (input == null || input.name() == null) {
                continue;
            }
            boolean present = resolved.get(input.name()) != null
                    && !String.valueOf(resolved.get(input.name())).isBlank();
            if (!present && Boolean.TRUE.equals(input.required())) {
                missing.add(input.name());
            } else if (!present && input.defaultValue() != null) {
                resolved.put(input.name(), input.defaultValue());
            }
        }
        if (!missing.isEmpty()) {
            throw new IllegalArgumentException("missing required workflow inputs: "
                    + String.join(", ", missing));
        }
        return resolved;
    }

    private Map<String, Object> mergeInputs(String originalInputsJson,
                                             Map<String, Object> overrides) {
        Map<String, Object> merged = readMap(originalInputsJson);
        if (overrides != null) {
            merged.putAll(overrides);
        }
        return merged;
    }

    private static Map<String, Object> gateOptions(GateSpec gate) {
        Map<String, Object> options = new LinkedHashMap<>();
        if (gate == null || gate.mode() == null) {
            options.put("options", List.of("APPROVED", "REJECTED"));
            return options;
        }
        switch (gate.mode()) {
            case SELECT_OPTION -> options.put("options",
                    gate.options() == null ? List.of() : gate.options());
            case INPUT_FORM -> options.put("fields",
                    gate.fields() == null ? List.of() : gate.fields());
            case APPROVE_REJECT -> options.put("options", List.of("APPROVED", "REJECTED"));
        }
        options.put("mode", gate.mode().name());
        return options;
    }

    private Map<String, Object> buildFailureBrief(WorkflowRun run, String failedNodeId,
                                                  String errorCode, String errorSummary,
                                                  List<String> suggestedActions) {
        Map<String, Object> brief = new LinkedHashMap<>();
        brief.put("failedNodeId", failedNodeId);
        brief.put("errorCode", errorCode);
        brief.put("errorSummary", errorSummary == null ? "" : errorSummary);
        brief.put("lastArtifactIds", artifactRepository
                .findByWorkflowRunIdOrderByCreatedAtAsc(run.getId()).stream()
                .map(WorkflowArtifact::getId)
                .collect(Collectors.toList()));
        brief.put("suggestedActions", suggestedActions == null ? List.of() : suggestedActions);
        return brief;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> readAttempts(WorkflowRun run) {
        Map<String, Object> context = readMap(run.getContextJson());
        Object attempts = context.get("attempts");
        if (attempts instanceof Map<?, ?> map) {
            return (Map<String, Object>) map;
        }
        return new LinkedHashMap<>();
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> readEdgeAttempts(WorkflowRun run) {
        Map<String, Object> context = readMap(run.getContextJson());
        Object edges = context.get("edges");
        if (edges instanceof Map<?, ?> map) {
            return (Map<String, Object>) map;
        }
        return new LinkedHashMap<>();
    }

    private void saveRunContext(WorkflowRun run, Map<String, Object> attempts,
                                Map<String, Object> edges) {
        Map<String, Object> context = new LinkedHashMap<>();
        context.put("attempts", attempts);
        context.put("edges", edges);
        run.setContextJson(write(context));
    }

    private void updateActive(WorkflowRun run, List<String> activeIds) {
        run.setActiveNodeIdsJson(write(activeIds));
    }

    private void publishStatusChange(WorkflowRun run, String previousStatus, String errorMessage) {
        if (eventPublisher == null || run == null || run.getStatus() == null) {
            return;
        }
        if (previousStatus != null && previousStatus.equals(run.getStatus())) {
            return;
        }
        eventPublisher.publishEvent(new WorkflowRunStatusEvent(this, run.getId(),
                run.getDefinitionSlug(), run.getStatus(), previousStatus, errorMessage));
    }

    private void appendEvent(String runId, String nodeRunId, String eventType, String actor,
                             Map<String, Object> payload) {
        eventRepository.save(WorkflowEvent.builder()
                .workflowRunId(runId)
                .nodeRunId(nodeRunId)
                .eventType(eventType)
                .actor(actor == null || actor.isBlank() ? ACTOR_SYSTEM : actor)
                .payloadJson(payload == null ? null : write(payload))
                .build());
    }

    private void expireApproval(String approvalId, String reason) {
        try {
            approvalRepository.findById(UUID.fromString(approvalId)).ifPresent(approval -> {
                if (approval.getStatus() == ApprovalStatus.PENDING) {
                    approval.setStatus(ApprovalStatus.EXPIRED);
                    approval.setReason(reason);
                    approval.setDecidedAt(Instant.now());
                    approvalRepository.save(approval);
                }
            });
        } catch (IllegalArgumentException ignored) {
            // a malformed id is not a stored approval
        }
    }

    private static String actorOf(WorkflowRun run) {
        return run.getTriggeredBy() == null || run.getTriggeredBy().isBlank()
                ? ACTOR_SYSTEM : run.getTriggeredBy();
    }

    private static String decisionOf(JsonNode output) {
        if (output != null && output.hasNonNull("decision")) {
            return output.path("decision").asText();
        }
        return null;
    }

    private static String decisionOf(Approval approval, ApprovalDecidedEvent event) {
        if (approval != null && approval.getStatus() != null) {
            return switch (approval.getStatus()) {
                case APPROVED -> "APPROVED";
                case DENIED -> "REJECTED";
                case EXPIRED -> "EXPIRED";
                case PENDING -> null;
            };
        }
        if (event.getDecision() != null) {
            return switch (event.getDecision()) {
                case APPROVED -> "APPROVED";
                case DENIED -> "REJECTED";
                case EXPIRED -> "EXPIRED";
                case PENDING -> null;
            };
        }
        return null;
    }

    private static long durationMillis(WorkflowNodeRun nodeRun) {
        if (nodeRun.getStartedAt() == null) {
            return 0L;
        }
        return Math.max(0L, Duration.between(nodeRun.getStartedAt(), Instant.now()).toMillis());
    }

    private JsonNode parseJson(String json) {
        if (json == null || json.isBlank()) {
            return null;
        }
        return tryParse(json);
    }

    private JsonNode tryParse(String json) {
        if (json == null || json.isBlank()) {
            return null;
        }
        try {
            return mapper.readTree(json);
        } catch (JsonProcessingException e) {
            return null;
        }
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> readMap(String json) {
        if (json == null || json.isBlank()) {
            return new LinkedHashMap<>();
        }
        try {
            Object value = mapper.readValue(json, Object.class);
            return value instanceof Map<?, ?> map ? (Map<String, Object>) map : new LinkedHashMap<>();
        } catch (JsonProcessingException e) {
            return new LinkedHashMap<>();
        }
    }

    private String write(Object value) {
        try {
            return mapper.writeValueAsString(value);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("could not serialize workflow state", e);
        }
    }

    private enum Outcome { COMPLETED, WAITING, DISPATCHED, FAILED }

    private record NodeOutcome(Outcome outcome, WorkflowNodeRun nodeRun, JsonNode output) {
    }
}
