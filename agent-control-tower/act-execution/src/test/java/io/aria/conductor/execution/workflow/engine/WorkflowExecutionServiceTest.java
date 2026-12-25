package io.aria.conductor.execution.workflow.engine;

import com.fasterxml.jackson.databind.ObjectMapper;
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
import io.aria.conductor.execution.workflow.dsl.WorkflowYamlParser;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.context.ApplicationEventPublisher;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class WorkflowExecutionServiceTest {

    private WorkflowDefinitionRepository definitionRepository;
    private WorkflowRunRepository runRepository;
    private WorkflowNodeRunRepository nodeRunRepository;
    private WorkflowArtifactRepository artifactRepository;
    private WorkflowEventRepository eventRepository;
    private ApprovalRepository approvalRepository;
    private DecisionLessonRepository decisionLessonRepository;
    private ToolInvocationPort toolPort;
    private ArtifactService artifactService;
    private WorkflowReportPersistencePort reportPersistencePort;
    private RunService runService;
    private AgentRepository agentRepository;
    private RunRepository agentRunRepository;
    private WorkflowExecutionService service;
    private ObjectMapper mapper;
    private ApplicationEventPublisher eventPublisher;

    private final Map<String, WorkflowDefinition> definitions = new LinkedHashMap<>();
    private final Map<String, WorkflowRun> runs = new LinkedHashMap<>();
    private final Map<String, WorkflowNodeRun> nodeRuns = new LinkedHashMap<>();
    private final Map<String, WorkflowArtifact> artifacts = new LinkedHashMap<>();
    private final Map<String, WorkflowEvent> events = new LinkedHashMap<>();
    private final Map<UUID, Approval> approvals = new LinkedHashMap<>();
    private final AtomicLong clock = new AtomicLong();

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        mapper = new ObjectMapper();
        definitionRepository = mock(WorkflowDefinitionRepository.class);
        runRepository = mock(WorkflowRunRepository.class);
        nodeRunRepository = mock(WorkflowNodeRunRepository.class);
        artifactRepository = mock(WorkflowArtifactRepository.class);
        eventRepository = mock(WorkflowEventRepository.class);
        approvalRepository = mock(ApprovalRepository.class);
        decisionLessonRepository = mock(DecisionLessonRepository.class);
        toolPort = mock(ToolInvocationPort.class);
        artifactService = mock(ArtifactService.class);
        reportPersistencePort = mock(WorkflowReportPersistencePort.class);
        runService = mock(RunService.class);
        agentRepository = mock(AgentRepository.class);
        agentRunRepository = mock(RunRepository.class);
        eventPublisher = mock(ApplicationEventPublisher.class);

        when(definitionRepository.save(any())).thenAnswer(invocation -> {
            WorkflowDefinition definition = invocation.getArgument(0);
            if (definition.getId() == null) {
                definition.setId(UUID.randomUUID().toString());
            }
            definitions.put(definition.getId(), definition);
            return definition;
        });
        when(definitionRepository.findById(anyString())).thenAnswer(invocation ->
                Optional.ofNullable(definitions.get(invocation.getArgument(0))));
        when(definitionRepository.findBySlugOrderByVersionDesc(anyString())).thenAnswer(invocation ->
                definitions.values().stream()
                        .filter(definition -> definition.getSlug().equals(invocation.getArgument(0)))
                        .sorted((a, b) -> Integer.compare(b.getVersion(), a.getVersion()))
                        .toList());
        when(definitionRepository.findFirstBySlugAndStatusOrderByVersionDesc(anyString(), any()))
                .thenAnswer(invocation -> definitions.values().stream()
                        .filter(definition -> definition.getSlug().equals(invocation.getArgument(0)))
                        .filter(definition -> definition.getStatus() == invocation.getArgument(1))
                        .max(Comparator.comparingInt(WorkflowDefinition::getVersion)));

        when(runRepository.save(any())).thenAnswer(invocation -> {
            WorkflowRun run = invocation.getArgument(0);
            if (run.getId() == null) {
                run.setId(UUID.randomUUID().toString());
            }
            if (run.getCreatedAt() == null) {
                run.setCreatedAt(nextInstant());
            }
            run.setUpdatedAt(nextInstant());
            runs.put(run.getId(), run);
            return run;
        });
        when(runRepository.findById(anyString())).thenAnswer(invocation ->
                Optional.ofNullable(runs.get(invocation.getArgument(0))));
        when(runRepository.findAllByOrderByCreatedAtDesc()).thenAnswer(invocation ->
                runs.values().stream()
                        .sorted(Comparator.comparing(WorkflowRun::getCreatedAt).reversed())
                        .toList());

        when(nodeRunRepository.save(any())).thenAnswer(invocation -> {
            WorkflowNodeRun nodeRun = invocation.getArgument(0);
            if (nodeRun.getId() == null) {
                nodeRun.setId(UUID.randomUUID().toString());
            }
            if (nodeRun.getCreatedAt() == null) {
                nodeRun.setCreatedAt(nextInstant());
            }
            nodeRuns.put(nodeRun.getId(), nodeRun);
            return nodeRun;
        });
        when(nodeRunRepository.findById(anyString())).thenAnswer(invocation ->
                Optional.ofNullable(nodeRuns.get(invocation.getArgument(0))));
        when(nodeRunRepository.findByWorkflowRunIdOrderByCreatedAtAsc(anyString()))
                .thenAnswer(invocation -> sortedNodeRuns(invocation.getArgument(0)));
        when(nodeRunRepository.findByWorkflowRunIdAndStatus(anyString(), anyString()))
                .thenAnswer(invocation -> sortedNodeRuns(invocation.getArgument(0)).stream()
                        .filter(nodeRun -> nodeRun.getStatus().equals(invocation.getArgument(1)))
                        .toList());
        when(nodeRunRepository.findFirstByWorkflowRunIdAndNodeIdOrderByAttemptDesc(
                anyString(), anyString())).thenAnswer(invocation ->
                sortedNodeRuns(invocation.getArgument(0)).stream()
                        .filter(nodeRun -> nodeRun.getNodeId().equals(invocation.getArgument(1)))
                        .max(Comparator.comparingInt(WorkflowNodeRun::getAttempt)));
        when(nodeRunRepository.findFirstByAgentRunId(anyString())).thenAnswer(invocation ->
                nodeRuns.values().stream()
                        .filter(nodeRun -> invocation.getArgument(0).equals(nodeRun.getAgentRunId()))
                        .findFirst());
        when(nodeRunRepository.findFirstByApprovalId(anyString())).thenAnswer(invocation ->
                nodeRuns.values().stream()
                        .filter(nodeRun -> invocation.getArgument(0).equals(nodeRun.getApprovalId()))
                        .findFirst());

        when(artifactRepository.save(any())).thenAnswer(invocation -> {
            WorkflowArtifact artifact = invocation.getArgument(0);
            if (artifact.getId() == null) {
                artifact.setId(UUID.randomUUID().toString());
            }
            if (artifact.getCreatedAt() == null) {
                artifact.setCreatedAt(nextInstant());
            }
            artifacts.put(artifact.getId(), artifact);
            return artifact;
        });
        when(artifactRepository.findByWorkflowRunIdOrderByCreatedAtAsc(anyString()))
                .thenAnswer(invocation -> artifacts.values().stream()
                        .filter(artifact -> invocation.getArgument(0).equals(artifact.getWorkflowRunId()))
                        .sorted(Comparator.comparing(WorkflowArtifact::getCreatedAt))
                        .toList());

        when(eventRepository.save(any())).thenAnswer(invocation -> {
            WorkflowEvent event = invocation.getArgument(0);
            if (event.getId() == null) {
                event.setId(UUID.randomUUID().toString());
            }
            if (event.getCreatedAt() == null) {
                event.setCreatedAt(nextInstant());
            }
            events.put(event.getId(), event);
            return event;
        });
        when(eventRepository.findByWorkflowRunIdOrderByCreatedAtAsc(anyString()))
                .thenAnswer(invocation -> events.values().stream()
                        .filter(event -> invocation.getArgument(0).equals(event.getWorkflowRunId()))
                        .sorted(Comparator.comparing(WorkflowEvent::getCreatedAt))
                        .toList());

        when(approvalRepository.save(any())).thenAnswer(invocation -> {
            Approval approval = invocation.getArgument(0);
            approvals.put(approval.getId(), approval);
            return approval;
        });
        when(approvalRepository.findById(any())).thenAnswer(invocation ->
                Optional.ofNullable(approvals.get(invocation.getArgument(0))));

        when(artifactService.registerInline(anyString(), anyString(), anyString(), any(),
                anyString(), anyString(), anyString())).thenAnswer(invocation -> {
            String runId = invocation.getArgument(0);
            String nodeRunId = invocation.getArgument(1);
            WorkflowArtifact artifact = WorkflowArtifact.builder()
                    .id(UUID.randomUUID().toString())
                    .workflowRunId(runId)
                    .nodeRunId(nodeRunId)
                    .name(invocation.getArgument(2))
                    .kind(((ArtifactKind) invocation.getArgument(3)).name())
                    .mimeType(invocation.getArgument(4))
                    .storageUri("inline:test")
                    .inlineContent(invocation.getArgument(5))
                    .metadataJson(invocation.getArgument(6))
                    .build();
            return artifactRepository.save(artifact);
        });

        when(agentRunRepository.findById(any())).thenReturn(Optional.empty());

        service = new WorkflowExecutionService(definitionRepository, runRepository,
                nodeRunRepository, artifactRepository, eventRepository, approvalRepository,
                new WorkflowDefinitionService(definitionRepository, new WorkflowYamlParser(), mapper),
                toolPort, artifactService, new InlineWorkflowReportPort(), runService,
                agentRepository, agentRunRepository, new TemplateInterpolator(mapper),
                new RouteEvaluator(mapper), mapper, decisionLessonRepository, eventPublisher,
                Optional.of(reportPersistencePort));
    }

    @Test
    void toolThenReportCompletesTheRunAndInterpolatesBoth() {
        seedDefinition("def-tool", "tool-report", """
                slug: tool-report
                name: Tool Report
                category: CUSTOM
                entry: clock
                inputs:
                  - name: customer
                    type: STRING
                    required: true
                nodes:
                  - id: clock
                    kind: TOOL
                    tool: get_time
                    args:
                      customer: "{{inputs.customer}}"
                    next: summary
                  - id: summary
                    kind: REPORT
                    report: customer-summary
                    prompt: "<h1>{{inputs.customer}}</h1><p>{{nodes.clock.output.ok}}</p>"
                    next: END
                """);
        when(toolPort.invokeTool(eq("get_time"), any()))
                .thenReturn("{\"ok\":true,\"data\":{\"now\":\"t0\"}}");

        WorkflowRun run = service.startRun("def-tool", Map.of("customer", "Ada"), "USER", "t");

        assertThat(run.getStatus()).isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        List<WorkflowNodeRun> nodeRuns = service.nodeRuns(run.getId());
        assertThat(nodeRuns).extracting(WorkflowNodeRun::getNodeId)
                .containsExactly("clock", "summary");
        assertThat(nodeRuns).allMatch(nodeRun ->
                WorkflowExecutionService.NODE_COMPLETED.equals(nodeRun.getStatus()));
        verify(toolPort).invokeTool(eq("get_time"), org.mockito.ArgumentMatchers.argThat(
                arguments -> "Ada".equals(arguments.get("customer"))));
        WorkflowArtifact artifact = service.artifacts(run.getId()).get(0);
        assertThat(artifact.getKind()).isEqualTo("HTML");
        assertThat(artifact.getInlineContent()).contains("<h1>Ada</h1>");
        assertThat(eventTypes(run.getId())).contains("WORKFLOW_STARTED", "NODE_ENTERED",
                "TOOL_INVOKED", "NODE_COMPLETED", "REPORT_GENERATED", "WORKFLOW_COMPLETED");
    }

    @Test
    void gatePausesAndAnOperatorDecisionAdvancesTheRun() {
        seedDefinition("def-gate", "gate", """
                slug: gate
                name: Gate
                category: CUSTOM
                entry: review
                inputs:
                  - name: customer
                    type: STRING
                    required: true
                nodes:
                  - id: review
                    kind: GATE
                    prompt: "Decision for {{inputs.customer}}"
                    gate:
                      mode: APPROVE_REJECT
                    routes:
                      - when: decision == 'APPROVED'
                        goto: END
                """);

        WorkflowRun run = service.startRun("def-gate", Map.of("customer", "Ada"), "USER", "t");

        assertThat(run.getStatus()).isEqualTo(WorkflowExecutionService.RUN_WAITING_DECISION);
        WorkflowNodeRun gateRun = service.nodeRuns(run.getId()).get(0);
        assertThat(gateRun.getStatus()).isEqualTo(WorkflowExecutionService.NODE_WAITING_DECISION);
        Approval approval = approvals.get(UUID.fromString(gateRun.getApprovalId()));
        assertThat(approval.getContextMarkdown()).contains("Ada");
        assertThat(approval.getArtifactIdsJson()).isNotNull();
        assertThat(approval.getGateContextJson()).isNull();
        assertThat(eventTypes(run.getId())).contains("GATE_OPENED");

        approval.setStatus(ApprovalStatus.APPROVED);
        approval.setReason("looks good");
        service.onApprovalDecided(new ApprovalDecidedEvent(this, approval.getId(),
                ApprovalStatus.APPROVED));

        WorkflowRun completed = service.getRun(run.getId());
        assertThat(completed.getStatus()).isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        assertThat(gateRun.getOutputJson()).contains("\"decision\":\"APPROVED\"")
                .contains("looks good");
        assertThat(eventTypes(run.getId())).contains("GATE_DECIDED", "WORKFLOW_COMPLETED");
    }

    @Test
    void structuredGatePersistsInterpolatedContextAndRiskTier() {
        seedDefinition("def-structured-gate", "structured-gate", """
                slug: structured-gate
                name: Structured Gate
                category: DEV
                entry: produce
                inputs:
                  - name: customer
                    type: STRING
                    required: true
                nodes:
                  - id: produce
                    kind: TOOL
                    tool: get_time
                    next: review
                  - id: review
                    kind: GATE
                    title: Review gate
                    prompt: "Legacy prompt for {{inputs.customer}}"
                    gate:
                      mode: APPROVE_REJECT
                      title: "Merge {{inputs.customer}}"
                      risk_tier: push
                      summary_markdown: "Summary for {{nodes.produce.output.branch}}"
                      links:
                        - label: PR
                          url: "{{nodes.produce.output.prUrl}}"
                      metrics:
                        - label: Branch
                          value: "{{nodes.produce.output.branch}}"
                      approve_label: Merge it
                      reject_label: Send back
                      approve_effect: "Done."
                      reject_effect: "Retry."
                    routes:
                      - when: decision == 'APPROVED'
                        goto: END
                """);
        when(toolPort.invokeTool(eq("get_time"), any()))
                .thenReturn("{\"branch\":\"feat/x\",\"prUrl\":\"https://github.test/pr/1\"}");

        WorkflowRun run = service.startRun("def-structured-gate", Map.of("customer", "Ada"),
                "USER", "t");

        assertThat(run.getStatus()).isEqualTo(WorkflowExecutionService.RUN_WAITING_DECISION);
        WorkflowNodeRun gateRun = service.nodeRuns(run.getId()).stream()
                .filter(nodeRun -> "review".equals(nodeRun.getNodeId()))
                .findFirst().orElseThrow();
        Approval approval = approvals.get(UUID.fromString(gateRun.getApprovalId()));
        assertThat(approval.getRiskTier()).isEqualTo("PUSH");
        assertThat(approval.getGateContextJson())
                .isNotBlank()
                .contains("\"title\":\"Merge Ada\"")
                .contains("\"riskTier\":\"PUSH\"")
                .contains("\"summaryMarkdown\":\"Summary for feat/x\"")
                .contains("\"label\":\"PR\"")
                .contains("\"url\":\"https://github.test/pr/1\"")
                .contains("\"label\":\"Branch\"")
                .contains("\"value\":\"feat/x\"")
                .contains("\"approveLabel\":\"Merge it\"")
                .contains("\"rejectLabel\":\"Send back\"")
                .contains("\"approveEffect\":\"Done.\"")
                .contains("\"rejectEffect\":\"Retry.\"");
    }

    @Test
    void parallelExecutesEveryBranchAndMergesTheirOutputs() {
        seedDefinition("def-parallel", "parallel", """
                slug: parallel
                name: Parallel
                category: CUSTOM
                entry: fan
                nodes:
                  - id: fan
                    kind: PARALLEL
                    parallel:
                      join: ALL
                      branches:
                        - name: left
                          nodes: [left-work]
                        - name: right
                          nodes: [right-work]
                    next: END
                  - id: left-work
                    kind: TOOL
                    tool: get_time
                    next: END
                  - id: right-work
                    kind: TOOL
                    tool: get_time
                    next: END
                """);
        when(toolPort.invokeTool(eq("get_time"), any())).thenReturn("{\"ok\":true}");

        WorkflowRun run = service.startRun("def-parallel", Map.of(), "USER", "t");

        assertThat(run.getStatus()).isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        WorkflowNodeRun parallel = service.nodeRuns(run.getId()).stream()
                .filter(nodeRun -> "fan".equals(nodeRun.getNodeId()))
                .findFirst().orElseThrow();
        assertThat(parallel.getOutputJson()).contains("\"left\"").contains("\"right\"");
        assertThat(parallel.getStatus()).isEqualTo(WorkflowExecutionService.NODE_COMPLETED);
        verify(toolPort, org.mockito.Mockito.times(2)).invokeTool(eq("get_time"), any());
    }

    @Test
    void parallelHandlesNonObjectOutputsWithoutCrashing() {
        seedDefinition("def-parallel-nonobject", "parallel-nonobject", """
                slug: parallel-nonobject
                name: Parallel NonObject
                category: CUSTOM
                entry: fan
                nodes:
                  - id: fan
                    kind: PARALLEL
                    parallel:
                      join: ALL
                      branches:
                        - name: array
                          nodes: [array-work]
                        - name: scalar
                          nodes: [scalar-work]
                        - name: nullish
                          nodes: [null-work]
                    next: END
                  - id: array-work
                    kind: TOOL
                    tool: array_tool
                    next: END
                  - id: scalar-work
                    kind: TOOL
                    tool: scalar_tool
                    next: END
                  - id: null-work
                    kind: TOOL
                    tool: null_tool
                    next: END
                """);
        when(toolPort.invokeTool(eq("array_tool"), any())).thenReturn("[1,2,3]");
        when(toolPort.invokeTool(eq("scalar_tool"), any())).thenReturn("\"hello\"");
        when(toolPort.invokeTool(eq("null_tool"), any())).thenReturn("null");

        WorkflowRun run = service.startRun("def-parallel-nonobject", Map.of(), "USER", "t");

        assertThat(run.getStatus()).isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        WorkflowNodeRun parallel = service.nodeRuns(run.getId()).stream()
                .filter(nodeRun -> "fan".equals(nodeRun.getNodeId()))
                .findFirst().orElseThrow();
        assertThat(parallel.getStatus()).isEqualTo(WorkflowExecutionService.NODE_COMPLETED);
        assertThat(parallel.getOutputJson())
                .contains("\"array\"").contains("\"scalar\"").contains("\"nullish\"")
                .contains("hello");
    }

    @Test
    void parallelParentNodeRunTransitionsToFailedWhenAChildFails() {
        seedDefinition("def-parallel-fail", "parallel-fail", """
                slug: parallel-fail
                name: Parallel Fail
                category: CUSTOM
                entry: fan
                nodes:
                  - id: fan
                    kind: PARALLEL
                    parallel:
                      join: ALL
                      branches:
                        - name: broken
                          nodes: [bad-work]
                    next: END
                  - id: bad-work
                    kind: TOOL
                    tool: bad_tool
                    next: END
                """);
        when(toolPort.invokeTool(eq("bad_tool"), any())).thenThrow(new RuntimeException("boom"));

        WorkflowRun run = service.startRun("def-parallel-fail", Map.of(), "USER", "t");

        assertThat(run.getStatus()).isEqualTo(WorkflowExecutionService.RUN_FAILED);
        WorkflowNodeRun parallel = service.nodeRuns(run.getId()).stream()
                .filter(nodeRun -> "fan".equals(nodeRun.getNodeId()))
                .findFirst().orElseThrow();
        assertThat(parallel.getStatus()).isEqualTo(WorkflowExecutionService.NODE_FAILED);
    }

    @Test
    void subworkflowStartsAChildRunAndCopiesItsContextBack() {
        seedDefinition("def-child", "child", """
                slug: child
                name: Child
                category: CUSTOM
                entry: child-clock
                nodes:
                  - id: child-clock
                    kind: TOOL
                    tool: get_time
                    next: END
                """);
        seedDefinition("def-parent", "parent", """
                slug: parent
                name: Parent
                category: CUSTOM
                entry: spawn
                nodes:
                  - id: spawn
                    kind: SUBWORKFLOW
                    subworkflow: child
                    next: END
                """);
        when(toolPort.invokeTool(eq("get_time"), any())).thenReturn("{\"ok\":true}");

        WorkflowRun parent = service.startRun("def-parent", Map.of(), "USER", "t");

        assertThat(parent.getStatus()).isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        WorkflowNodeRun spawn = service.nodeRuns(parent.getId()).get(0);
        assertThat(spawn.getOutputJson()).contains("\"childRunId\"");
        WorkflowRun child = runs.values().stream()
                .filter(run -> !run.getId().equals(parent.getId()))
                .findFirst().orElseThrow();
        assertThat(child.getTriggeredBy()).isEqualTo(WorkflowExecutionService.TRIGGER_SUBWORKFLOW);
        assertThat(child.getParentNodeRunId()).isEqualTo(spawn.getId());
        assertThat(child.getStatus()).isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
    }

    @Test
    void boundedLoopExhaustionFailsTheRunWithAFailureBrief() {
        seedDefinition("def-loop", "loop", """
                slug: loop
                name: Loop
                category: CUSTOM
                entry: review
                nodes:
                  - id: review
                    kind: GATE
                    gate:
                      mode: APPROVE_REJECT
                    routes:
                      - when: decision == 'REJECTED'
                        goto: review
                        max_attempts: 1
                    next: END
                """);

        WorkflowRun run = service.startRun("def-loop", Map.of(), "USER", "t");
        denyPendingApproval();
        assertThat(service.getRun(run.getId()).getStatus())
                .as("the first rejected attempt is allowed by max_attempts: 1")
                .isEqualTo(WorkflowExecutionService.RUN_WAITING_DECISION);
        denyPendingApproval();

        WorkflowRun failed = service.getRun(run.getId());
        assertThat(failed.getStatus()).isEqualTo(WorkflowExecutionService.RUN_FAILED);
        Map<String, Object> brief = service.failureBrief(run.getId());
        assertThat(brief).containsEntry("failedNodeId", "review")
                .containsEntry("errorCode", "ROUTE_EXHAUSTED");
        assertThat((List<?>) brief.get("suggestedActions")).isNotEmpty();
        assertThat(eventTypes(run.getId())).contains("WORKFLOW_FAILED");
    }

    @Test
    void boundedLoopEscalatesToTheOnExhaustedNode() {
        seedDefinition("def-escalate", "escalate", """
                slug: escalate
                name: Escalate
                category: CUSTOM
                entry: review
                nodes:
                  - id: review
                    kind: GATE
                    gate:
                      mode: APPROVE_REJECT
                    routes:
                      - when: decision == 'REJECTED'
                        goto: review
                        max_attempts: 1
                        on_exhausted: END
                    next: END
                """);

        WorkflowRun run = service.startRun("def-escalate", Map.of(), "USER", "t");
        denyPendingApproval();
        denyPendingApproval();

        assertThat(service.getRun(run.getId()).getStatus())
                .isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
    }

    @Test
    void rejectedGateWithOnlyLinearNextStopsTheRunAndSkipsTheNextNode() {
        seedDefinition("def-reject-stop", "reject-stop", """
                slug: reject-stop
                name: Reject Stop
                category: CUSTOM
                entry: review
                nodes:
                  - id: review
                    kind: GATE
                    gate:
                      mode: APPROVE_REJECT
                    next: after
                  - id: after
                    kind: REPORT
                    report: after
                    prompt: "<p>must not run</p>"
                    next: END
                """);

        WorkflowRun run = service.startRun("def-reject-stop", Map.of(), "USER", "t");
        denyPendingApproval();

        WorkflowRun failed = service.getRun(run.getId());
        assertThat(failed.getStatus()).isEqualTo(WorkflowExecutionService.RUN_FAILED);
        Map<String, Object> brief = service.failureBrief(run.getId());
        assertThat(brief)
                .containsEntry("failedNodeId", "review")
                .containsEntry("errorCode", "GATE_REJECTED")
                .containsEntry("errorSummary", "Gate review rejected by operator");
        assertThat(service.nodeRuns(run.getId())).extracting(WorkflowNodeRun::getNodeId)
                .containsExactly("review");
        assertThat(service.artifacts(run.getId())).isEmpty();
        assertThat(statusEventsFor(run.getId())).extracting(WorkflowRunStatusEvent::getStatus)
                .contains("FAILED");
    }

    @Test
    void reportWithoutPromptOrArgsIncludesLatestUpstreamAgentOutputAndPersistsReport() {
        seedDefinition("def-report-upstream", "report-upstream", """
                slug: report-upstream
                name: Report Upstream
                category: CUSTOM
                entry: work
                nodes:
                  - id: work
                    kind: AGENT
                    agent: worker
                    prompt: "Produce findings"
                    next: summary
                  - id: summary
                    kind: REPORT
                    title: Summary
                    report: report-upstream-report
                    next: END
                """);
        UUID agentId = UUID.randomUUID();
        UUID agentRunId = UUID.randomUUID();
        stubWorkerAgent(agentId, agentRunId);
        when(reportPersistencePort.persistReport(anyString(), anyString(), anyString(),
                anyString(), anyString())).thenReturn("rpt-wf-1");

        WorkflowRun run = service.startRun("def-report-upstream", Map.of(), "USER", "t");
        assertThat(run.getStatus()).isEqualTo(WorkflowExecutionService.RUN_RUNNING);

        service.onRunCompleted(new RunCompletedEvent(this, agentRunId, agentId,
                RunStatus.COMPLETED, "Quarterly launch is on track"));

        assertThat(service.getRun(run.getId()).getStatus())
                .isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        String html = service.artifacts(run.getId()).get(0).getInlineContent();
        assertThat(html).contains("Quarterly launch is on track");
        ArgumentCaptor<String> htmlCaptor = ArgumentCaptor.forClass(String.class);
        verify(reportPersistencePort).persistReport(eq(run.getId()), eq("report-upstream"),
                eq("summary"), eq("Summary"), htmlCaptor.capture());
        assertThat(htmlCaptor.getValue()).contains("Quarterly launch is on track");
        WorkflowNodeRun summary = service.nodeRuns(run.getId()).stream()
                .filter(nodeRun -> "summary".equals(nodeRun.getNodeId()))
                .findFirst().orElseThrow();
        assertThat(summary.getOutputJson()).contains("\"reportId\":\"rpt-wf-1\"");
    }

    @Test
    void boundedLoopReentersThroughAnUnboundedForwardRoute() {
        seedDefinition("def-forward-reentry", "forward-reentry", """
                slug: forward-reentry
                name: Forward Reentry
                category: CUSTOM
                entry: dev
                nodes:
                  - id: dev
                    kind: TOOL
                    tool: get_time
                    routes:
                      - when: output.ok == 'true'
                        goto: qa
                  - id: qa
                    kind: TOOL
                    tool: get_time
                    routes:
                      - when: true
                        goto: dev
                        max_attempts: 2
                        on_exhausted: END
                """);
        when(toolPort.invokeTool(eq("get_time"), any())).thenReturn("{\"ok\":true}");

        WorkflowRun run = service.startRun("def-forward-reentry", Map.of(), "USER", "t");

        assertThat(service.getRun(run.getId()).getStatus())
                .isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        assertThat(service.nodeRuns(run.getId())).extracting(WorkflowNodeRun::getNodeId)
                .containsExactly("dev", "qa", "dev", "qa", "dev", "qa");
    }

    @Test
    void boundedLoopReentersThroughNextEdge() {
        seedDefinition("def-next-reentry", "next-reentry", """
                slug: next-reentry
                name: Next Reentry
                category: CUSTOM
                entry: dev
                nodes:
                  - id: dev
                    kind: TOOL
                    tool: get_time
                    next: qa
                  - id: qa
                    kind: TOOL
                    tool: get_time
                    routes:
                      - when: true
                        goto: dev
                        max_attempts: 1
                        on_exhausted: END
                """);
        when(toolPort.invokeTool(eq("get_time"), any())).thenReturn("{\"ok\":true}");

        WorkflowRun run = service.startRun("def-next-reentry", Map.of(), "USER", "t");

        assertThat(service.getRun(run.getId()).getStatus())
                .isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        assertThat(service.nodeRuns(run.getId())).extracting(WorkflowNodeRun::getNodeId)
                .containsExactly("dev", "qa", "dev", "qa");
    }

    @Test
    void sddQaRetryExhaustionEscalatesInsteadOfFailingUnbounded() {
        seedDefinition("def-sdd-escalate", "sdd-escalate", """
                slug: sdd-escalate
                name: SDD Escalate
                category: DEV
                entry: sandbox_dev
                nodes:
                  - id: sandbox_dev
                    kind: AGENT
                    agent: dev
                    prompt: "Develop"
                    routes:
                      - when: output.status == 'READY'
                        goto: qa_verify
                      - when: true
                        goto: escalate_gate
                  - id: qa_verify
                    kind: AGENT
                    agent: qa
                    prompt: "Verify"
                    routes:
                      - when: output.verdict == 'PASS'
                        goto: qa_report
                      - when: true
                        goto: sandbox_dev
                        max_attempts: 2
                        on_exhausted: escalate_gate
                  - id: qa_report
                    kind: REPORT
                    report: sdd-qa-summary
                    prompt: "<p>report</p>"
                    next: merge_gate
                  - id: merge_gate
                    kind: GATE
                    prompt: "Merge gate"
                    gate:
                      mode: APPROVE_REJECT
                    routes:
                      - when: decision == 'APPROVED'
                        goto: END
                      - when: decision == 'REJECTED'
                        goto: sandbox_dev
                        max_attempts: 3
                        on_exhausted: END
                  - id: escalate_gate
                    kind: GATE
                    prompt: "Escalate"
                    gate:
                      mode: APPROVE_REJECT
                    routes:
                      - when: decision == 'APPROVED'
                        goto: END
                      - when: decision == 'REJECTED'
                        goto: END
                """);
        UUID devAgentId = UUID.randomUUID();
        UUID qaAgentId = UUID.randomUUID();
        when(agentRepository.findByName("dev")).thenReturn(Optional.of(Agent.builder()
                .id(devAgentId).name("dev").healthStatus(HealthStatus.HEALTHY).build()));
        when(agentRepository.findByName("qa")).thenReturn(Optional.of(Agent.builder()
                .id(qaAgentId).name("qa").healthStatus(HealthStatus.HEALTHY).build()));
        when(runService.createRun(any())).thenAnswer(invocation -> {
            CreateRunRequest request = invocation.getArgument(0);
            return RunResponse.builder()
                    .id(UUID.randomUUID())
                    .agentId(request.getAgentId())
                    .status(RunStatus.PENDING)
                    .build();
        });

        WorkflowRun run = service.startRun("def-sdd-escalate", Map.of(), "USER", "t");

        for (int step = 0; step < 10
                && WorkflowExecutionService.RUN_RUNNING.equals(service.getRun(run.getId()).getStatus());
             step++) {
            WorkflowNodeRun running = service.nodeRuns(run.getId()).stream()
                    .filter(nodeRun -> WorkflowExecutionService.NODE_RUNNING.equals(nodeRun.getStatus()))
                    .reduce((first, second) -> second)
                    .orElseThrow();
            boolean dev = "sandbox_dev".equals(running.getNodeId());
            String output = dev
                    ? "{\"status\":\"READY\",\"branch\":\"feat\","
                    + "\"prUrl\":\"https://example.invalid/pull/1\",\"commitSha\":\"abc\","
                    + "\"summary\":\"done\",\"blocker\":\"\"}"
                    : "{\"verdict\":\"FAIL\",\"feedback\":\"tests missing\"}";
            service.onRunCompleted(new RunCompletedEvent(this,
                    UUID.fromString(running.getAgentRunId()), dev ? devAgentId : qaAgentId,
                    RunStatus.COMPLETED, output));
        }

        assertThat(service.getRun(run.getId()).getStatus())
                .isEqualTo(WorkflowExecutionService.RUN_WAITING_DECISION);
        List<String> executed = service.nodeRuns(run.getId()).stream()
                .map(WorkflowNodeRun::getNodeId).toList();
        assertThat(executed).containsOnly("sandbox_dev", "qa_verify", "escalate_gate");
        assertThat(executed.stream().filter("sandbox_dev"::equals).count()).isEqualTo(3);
        assertThat(executed.stream().filter("qa_verify"::equals).count()).isEqualTo(3);
        assertThat(executed.get(executed.size() - 1)).isEqualTo("escalate_gate");

        Approval escalation = approvals.values().stream()
                .filter(candidate -> candidate.getStatus() == ApprovalStatus.PENDING)
                .reduce((first, second) -> second)
                .orElseThrow();
        escalation.setStatus(ApprovalStatus.APPROVED);
        service.onApprovalDecided(new ApprovalDecidedEvent(this, escalation.getId(),
                ApprovalStatus.APPROVED));

        assertThat(service.getRun(run.getId()).getStatus())
                .isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        assertThat(service.nodeRuns(run.getId())).extracting(WorkflowNodeRun::getNodeId)
                .doesNotContain("qa_report", "merge_gate");
    }

    @Test
    void resumeFromNodeReExecutesTheFailedNodeInPlace() {
        seedDefinition("def-resume", "resume", """
                slug: resume
                name: Resume
                category: CUSTOM
                entry: work
                nodes:
                  - id: work
                    kind: TOOL
                    tool: get_time
                    next: END
                """);
        when(toolPort.invokeTool(eq("get_time"), any()))
                .thenThrow(new IllegalStateException("upstream unavailable"));

        WorkflowRun run = service.startRun("def-resume", Map.of(), "USER", "t");
        assertThat(service.getRun(run.getId()).getStatus())
                .isEqualTo(WorkflowExecutionService.RUN_FAILED);
        WorkflowNodeRun failed = service.nodeRuns(run.getId()).get(0);
        assertThat(failed.getErrorCode()).isEqualTo("NODE_ERROR");
        String nodeRunId = failed.getId();

        when(toolPort.invokeTool(eq("get_time"), any())).thenReturn("{\"ok\":true}");
        WorkflowRun resumed = service.resumeFromNode(run.getId(), "work");

        assertThat(resumed.getStatus()).isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        WorkflowNodeRun reRun = service.nodeRuns(run.getId()).get(0);
        assertThat(reRun.getId()).isEqualTo(nodeRunId);
        assertThat(reRun.getStatus()).isEqualTo(WorkflowExecutionService.NODE_COMPLETED);
        assertThat(eventTypes(run.getId())).contains("NODE_RESUMED");
    }

    @Test
    void replayFromStageForksANewRunAndFreezesUpstreamNodes() {
        seedDefinition("def-replay", "replay", """
                slug: replay
                name: Replay
                category: CUSTOM
                entry: clock
                inputs:
                  - name: customer
                    type: STRING
                    required: true
                nodes:
                  - id: clock
                    kind: TOOL
                    tool: get_time
                    next: summary
                  - id: summary
                    kind: REPORT
                    report: summary
                    prompt: "<p>{{inputs.customer}}</p>"
                    next: END
                """);
        when(toolPort.invokeTool(eq("get_time"), any())).thenReturn("{\"ok\":true}");

        WorkflowRun original = service.startRun("def-replay", Map.of("customer", "Ada"),
                "USER", "t");
        int originalNodes = service.nodeRuns(original.getId()).size();
        int originalArtifacts = service.artifacts(original.getId()).size();

        WorkflowRun fork = service.replayFromStage(original.getId(), "summary", Map.of());

        assertThat(fork.getId()).isNotEqualTo(original.getId());
        assertThat(fork.getParentRunId()).isEqualTo(original.getId());
        assertThat(fork.getResumedFromNodeId()).isEqualTo("summary");
        assertThat(fork.getStatus()).isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        assertThat(service.nodeRuns(fork.getId())).extracting(WorkflowNodeRun::getNodeId)
                .containsExactly("clock", "summary");
        assertThat(eventTypes(fork.getId())).contains("RUN_FORKED_FROM_STAGE");

        // The source run is immutable: its rows and artifacts did not change.
        assertThat(service.nodeRuns(original.getId())).hasSize(originalNodes);
        assertThat(service.artifacts(original.getId())).hasSize(originalArtifacts);
        assertThat(service.getRun(original.getId()).getStatus())
                .isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
    }

    @Test
    void cancelRunStopsActiveNodesAndExpiresTheOpenGate() {
        seedDefinition("def-cancel", "cancel", """
                slug: cancel
                name: Cancel
                category: CUSTOM
                entry: review
                nodes:
                  - id: review
                    kind: GATE
                    gate:
                      mode: APPROVE_REJECT
                    next: END
                """);

        WorkflowRun run = service.startRun("def-cancel", Map.of(), "USER", "t");
        WorkflowNodeRun gate = service.nodeRuns(run.getId()).get(0);
        Approval approval = approvals.get(UUID.fromString(gate.getApprovalId()));

        WorkflowRun cancelled = service.cancelRun(run.getId());

        assertThat(cancelled.getStatus()).isEqualTo(WorkflowExecutionService.RUN_CANCELLED);
        assertThat(service.nodeRuns(run.getId()).get(0).getStatus())
                .isEqualTo(WorkflowExecutionService.NODE_CANCELLED);
        assertThat(approval.getStatus()).isEqualTo(ApprovalStatus.EXPIRED);
        assertThat(eventTypes(run.getId())).contains("WORKFLOW_CANCELLED");
    }

    @Test
    void cancelRunCancelsTheActiveChildAgentRunAndLogsTheEvent() {
        seedDefinition("def-cancel-agent", "cancel-agent", """
                slug: cancel-agent
                name: Cancel Agent
                category: CUSTOM
                entry: task
                nodes:
                  - id: task
                    kind: AGENT
                    agent: worker
                    next: END
                """);
        UUID agentId = UUID.randomUUID();
        UUID agentRunId = UUID.randomUUID();
        stubWorkerAgent(agentId, agentRunId);

        WorkflowRun run = service.startRun("def-cancel-agent", Map.of(), "USER", "t");
        WorkflowNodeRun task = service.nodeRuns(run.getId()).get(0);
        assertThat(task.getAgentRunId()).isEqualTo(agentRunId.toString());

        WorkflowRun cancelled = service.cancelRun(run.getId());

        verify(runService).cancelRun(agentRunId);
        assertThat(cancelled.getStatus()).isEqualTo(WorkflowExecutionService.RUN_CANCELLED);
        assertThat(service.nodeRuns(run.getId()).get(0).getStatus())
                .isEqualTo(WorkflowExecutionService.NODE_CANCELLED);
        assertThat(eventTypes(run.getId())).contains("CHILD_RUN_CANCELLED", "WORKFLOW_CANCELLED");
    }

    @Test
    void agentNodeDispatchesThenCompletesOnTheRunCompletedEvent() {
        seedDefinition("def-agent", "agent", """
                slug: agent
                name: Agent
                category: CUSTOM
                entry: task
                inputs:
                  - name: customer
                    type: STRING
                    required: true
                nodes:
                  - id: task
                    kind: AGENT
                    agent: worker
                    prompt: "Handle {{inputs.customer}}"
                    next: END
                """);
        UUID agentId = UUID.randomUUID();
        when(agentRepository.findByName("worker")).thenReturn(Optional.of(Agent.builder()
                .id(agentId).name("worker").healthStatus(HealthStatus.HEALTHY).build()));
        UUID agentRunId = UUID.randomUUID();
        when(runService.createRun(any())).thenReturn(RunResponse.builder()
                .id(agentRunId).agentId(agentId).status(RunStatus.PENDING).build());
        when(agentRunRepository.findById(agentRunId)).thenReturn(Optional.of(Run.builder()
                .id(agentRunId).agentId(agentId).status(RunStatus.COMPLETED)
                .inputTokens(11L).outputTokens(7L).totalTokensUsed(18L).build()));

        WorkflowRun run = service.startRun("def-agent", Map.of("customer", "Ada"), "USER", "t");

        assertThat(run.getStatus()).isEqualTo(WorkflowExecutionService.RUN_RUNNING);
        WorkflowNodeRun task = service.nodeRuns(run.getId()).get(0);
        assertThat(task.getAgentRunId()).isEqualTo(agentRunId.toString());
        assertThat(task.getStatus()).isEqualTo(WorkflowExecutionService.NODE_RUNNING);
        verify(runService).createRun(any(CreateRunRequest.class));

        service.onRunCompleted(new RunCompletedEvent(this, agentRunId, agentId,
                RunStatus.COMPLETED, "{\"summary\":\"done\"}"));

        assertThat(service.getRun(run.getId()).getStatus())
                .isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        WorkflowNodeRun completed = service.nodeRuns(run.getId()).get(0);
        assertThat(completed.getOutputJson()).contains("\"summary\":\"done\"");
        assertThat(completed.getTokenUsageJson()).contains("\"inputTokens\":11");
        assertThat(eventTypes(run.getId())).contains("AGENT_DISPATCHED", "WORKFLOW_COMPLETED");
    }

    @Test
    void agentNodeOrcaRoutingOverridesAreForwardedToTheRun() {
        seedDefinition("def-routed", "routed-agent", """
                slug: routed-agent
                name: Routed Agent
                category: CUSTOM
                entry: task
                nodes:
                  - id: task
                    kind: AGENT
                    agent: worker
                    orca_agent: opencode
                    model: oc-model-1
                    effort: high
                    worktree: wt-1
                    next: END
                """);
        UUID agentId = UUID.randomUUID();
        UUID agentRunId = UUID.randomUUID();
        stubWorkerAgent(agentId, agentRunId);

        service.startRun("def-routed", Map.of(), "USER", "t");

        ArgumentCaptor<CreateRunRequest> request = ArgumentCaptor.forClass(CreateRunRequest.class);
        verify(runService).createRun(request.capture());
        assertThat(request.getValue().getOrcaAgentId()).isEqualTo("opencode");
        assertThat(request.getValue().getOrcaModelId()).isEqualTo("oc-model-1");
        assertThat(request.getValue().getOrcaEffort()).isEqualTo("high");
        assertThat(request.getValue().getWorktreeSelector()).isEqualTo("wt-1");
    }

    @Test
    void agentPromptExposesRunAndNodeRunIdsForArtifactUpload() {
        seedDefinition("def-context", "context-agent", """
                slug: context-agent
                name: Context Agent
                category: CUSTOM
                entry: task
                nodes:
                  - id: task
                    kind: AGENT
                    agent: worker
                    prompt: "runId={{run.id}} nodeRunId={{nodeRun.id}}"
                    next: END
                """);
        UUID agentId = UUID.randomUUID();
        UUID agentRunId = UUID.randomUUID();
        stubWorkerAgent(agentId, agentRunId);

        WorkflowRun run = service.startRun("def-context", Map.of(), "USER", "t");
        WorkflowNodeRun task = service.nodeRuns(run.getId()).get(0);

        ArgumentCaptor<CreateRunRequest> request = ArgumentCaptor.forClass(CreateRunRequest.class);
        verify(runService).createRun(request.capture());
        assertThat(request.getValue().getPromptSeed())
                .contains("runId=" + run.getId())
                .contains("nodeRunId=" + task.getId());
    }

    @Test
    void reportAndGatePromptsExposeRunAndNodeRunIds() {
        seedDefinition("def-report-context", "report-context", """
                slug: report-context
                name: Report Context
                category: CUSTOM
                entry: summary
                nodes:
                  - id: summary
                    kind: REPORT
                    report: summary
                    prompt: "<p>run={{run.id}} nodeRun={{nodeRun.id}}</p>"
                    next: review
                  - id: review
                    kind: GATE
                    prompt: "Gate run={{run.id}} nodeRun={{nodeRun.id}}"
                    gate:
                      mode: APPROVE_REJECT
                    routes:
                      - when: decision == 'APPROVED'
                        goto: END
                      - when: decision == 'REJECTED'
                        goto: END
                """);

        WorkflowRun run = service.startRun("def-report-context", Map.of(), "USER", "t");

        assertThat(run.getStatus()).isEqualTo(WorkflowExecutionService.RUN_WAITING_DECISION);
        List<WorkflowNodeRun> nodeRuns = service.nodeRuns(run.getId());
        WorkflowNodeRun report = nodeRuns.stream()
                .filter(nodeRun -> "summary".equals(nodeRun.getNodeId()))
                .findFirst().orElseThrow();
        WorkflowNodeRun gate = nodeRuns.stream()
                .filter(nodeRun -> "review".equals(nodeRun.getNodeId()))
                .findFirst().orElseThrow();
        assertThat(service.artifacts(run.getId()).get(0).getInlineContent())
                .contains("run=" + run.getId())
                .contains("nodeRun=" + report.getId());
        Approval approval = approvals.get(UUID.fromString(gate.getApprovalId()));
        assertThat(approval.getContextMarkdown())
                .contains("run=" + run.getId())
                .contains("nodeRun=" + gate.getId());
    }

    @Test
    void toolPromptExposesRunAndNodeRunIds() {
        seedDefinition("def-tool-context", "tool-context", """
                slug: tool-context
                name: Tool Context
                category: CUSTOM
                entry: clock
                nodes:
                  - id: clock
                    kind: TOOL
                    tool: get_time
                    args:
                      run: "{{run.id}}"
                      nodeRun: "{{nodeRun.id}}"
                    next: END
                """);
        when(toolPort.invokeTool(eq("get_time"), any())).thenReturn("{\"ok\":true}");

        WorkflowRun run = service.startRun("def-tool-context", Map.of(), "USER", "t");
        WorkflowNodeRun clock = service.nodeRuns(run.getId()).get(0);

        verify(toolPort).invokeTool(eq("get_time"), org.mockito.ArgumentMatchers.argThat(
                arguments -> run.getId().equals(arguments.get("run"))
                        && clock.getId().equals(arguments.get("nodeRun"))));
    }

    @Test
    void blockedDevelopmentRoutesToEscalationGateInsteadOfQa() {
        seedDefinition("def-blocked", "blocked-route", """
                slug: blocked-route
                name: Blocked Route
                category: CUSTOM
                entry: sandbox_dev
                nodes:
                  - id: sandbox_dev
                    kind: AGENT
                    agent: worker
                    prompt: "Develop"
                    routes:
                      - when: output.status == 'READY'
                        goto: qa_verify
                      - when: true
                        goto: escalate_gate
                  - id: qa_verify
                    kind: TOOL
                    tool: get_time
                    next: END
                  - id: escalate_gate
                    kind: GATE
                    gate:
                      mode: APPROVE_REJECT
                    routes:
                      - when: decision == 'APPROVED'
                        goto: END
                      - when: decision == 'REJECTED'
                        goto: END
                """);
        UUID agentId = UUID.randomUUID();
        UUID agentRunId = UUID.randomUUID();
        stubWorkerAgent(agentId, agentRunId);

        WorkflowRun run = service.startRun("def-blocked", Map.of(), "USER", "t");
        assertThat(run.getStatus()).isEqualTo(WorkflowExecutionService.RUN_RUNNING);

        service.onRunCompleted(new RunCompletedEvent(this, agentRunId, agentId,
                RunStatus.COMPLETED,
                "{\"status\":\"BLOCKED\",\"branch\":\"feat\",\"prUrl\":\"\",\"commitSha\":\"\","
                        + "\"summary\":\"\",\"blocker\":\"push failed\"}"));

        assertThat(service.getRun(run.getId()).getStatus())
                .isEqualTo(WorkflowExecutionService.RUN_WAITING_DECISION);
        assertThat(service.nodeRuns(run.getId())).extracting(WorkflowNodeRun::getNodeId)
                .contains("sandbox_dev", "escalate_gate")
                .doesNotContain("qa_verify");
    }

    @Test
    void emptyDevelopmentOutputFailsClosedToEscalationGate() {
        seedDefinition("def-empty-status", "empty-status-route", """
                slug: empty-status-route
                name: Empty Status Route
                category: CUSTOM
                entry: sandbox_dev
                nodes:
                  - id: sandbox_dev
                    kind: AGENT
                    agent: worker
                    prompt: "Develop"
                    routes:
                      - when: output.status == 'READY'
                        goto: qa_verify
                      - when: true
                        goto: escalate_gate
                  - id: qa_verify
                    kind: TOOL
                    tool: get_time
                    next: END
                  - id: escalate_gate
                    kind: GATE
                    gate:
                      mode: APPROVE_REJECT
                    routes:
                      - when: decision == 'APPROVED'
                        goto: END
                      - when: decision == 'REJECTED'
                        goto: END
                """);
        UUID agentId = UUID.randomUUID();
        UUID agentRunId = UUID.randomUUID();
        stubWorkerAgent(agentId, agentRunId);

        WorkflowRun run = service.startRun("def-empty-status", Map.of(), "USER", "t");
        service.onRunCompleted(new RunCompletedEvent(this, agentRunId, agentId,
                RunStatus.COMPLETED, ""));

        assertThat(service.getRun(run.getId()).getStatus())
                .isEqualTo(WorkflowExecutionService.RUN_WAITING_DECISION);
        assertThat(service.nodeRuns(run.getId())).extracting(WorkflowNodeRun::getNodeId)
                .contains("sandbox_dev", "escalate_gate")
                .doesNotContain("qa_verify");
    }

    @Test
    void agentVerdictRoutesFromPlainJsonOutput() {
        WorkflowRun run = startVerdictRouteRun(
                "{\"verdict\":\"FAIL\",\"feedback\":\"tests failed\"}");

        assertThat(service.getRun(run.getId()).getStatus())
                .isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        WorkflowNodeRun task = service.nodeRuns(run.getId()).get(0);
        assertThat(task.getOutputJson()).contains("\"verdict\":\"FAIL\"")
                .contains("\"feedback\":\"tests failed\"");
        assertThat(service.nodeRuns(run.getId()))
                .extracting(WorkflowNodeRun::getNodeId).contains("retry");
    }

    @Test
    void agentVerdictRoutesFromFencedJsonBlock() {
        WorkflowRun run = startVerdictRouteRun("""
                Analysis complete.
                ```json
                {"verdict": "FAIL", "feedback": "fenced failure"}
                ```
                """);

        assertThat(service.getRun(run.getId()).getStatus())
                .isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        WorkflowNodeRun task = service.nodeRuns(run.getId()).get(0);
        assertThat(task.getOutputJson()).contains("\"verdict\":\"FAIL\"")
                .contains("\"feedback\":\"fenced failure\"");
        assertThat(service.nodeRuns(run.getId()))
                .extracting(WorkflowNodeRun::getNodeId).contains("retry");
    }

    @Test
    void agentVerdictRoutesFromVerdictLabelProse() {
        WorkflowRun run = startVerdictRouteRun(
                "Reviewed the patch.\nVerdict: FAIL\nThe tests are broken.");

        assertThat(service.getRun(run.getId()).getStatus())
                .isEqualTo(WorkflowExecutionService.RUN_COMPLETED);
        WorkflowNodeRun task = service.nodeRuns(run.getId()).get(0);
        assertThat(task.getOutputJson()).contains("\"verdict\":\"FAIL\"")
                .contains("\"feedback\":\"Reviewed the patch.");
        assertThat(service.nodeRuns(run.getId()))
                .extracting(WorkflowNodeRun::getNodeId).contains("retry");
    }

    @Test
    void anAgentPromptCarriesVerifiedOperatorLessonsForItsDomainAndTheGeneralOnes() {
        seedDefinition("def-lessons", "lessons-agent", """
                slug: lessons-agent
                name: Lessons Agent
                category: CUSTOM
                entry: task
                inputs:
                  - name: customer
                    type: STRING
                    required: true
                nodes:
                  - id: task
                    kind: AGENT
                    agent: worker
                    prompt: "Handle {{inputs.customer}}"
                    next: END
                """);
        when(decisionLessonRepository.findByDomainAndStatusOrderByHitCountDesc(
                "lessons-agent", DecisionLessonService.STATUS_VERIFIED))
                .thenReturn(List.of(lesson("Never deploy on Friday", "lessons-agent", 3)));
        when(decisionLessonRepository.findByDomainAndStatusOrderByHitCountDesc(
                DecisionLessonService.DOMAIN_GENERAL, DecisionLessonService.STATUS_VERIFIED))
                .thenReturn(List.of(lesson("Ask before deleting", DecisionLessonService.DOMAIN_GENERAL, 1)));
        UUID agentId = UUID.randomUUID();
        when(agentRepository.findByName("worker")).thenReturn(Optional.of(Agent.builder()
                .id(agentId).name("worker").healthStatus(HealthStatus.HEALTHY).build()));
        when(runService.createRun(any())).thenReturn(RunResponse.builder()
                .id(UUID.randomUUID()).agentId(agentId).status(RunStatus.PENDING).build());

        service.startRun("def-lessons", Map.of("customer", "Ada"), "USER", "t");

        ArgumentCaptor<CreateRunRequest> request = ArgumentCaptor.forClass(CreateRunRequest.class);
        verify(runService).createRun(request.capture());
        assertThat(request.getValue().getPromptSeed())
                .contains("Handle Ada")
                .contains("## Verified Operator Lessons")
                .contains("Never deploy on Friday")
                .contains("Ask before deleting");
    }

    private WorkflowRun startVerdictRouteRun(String finalOutput) {
        seedDefinition("def-verdict", "verdict-route", """
                slug: verdict-route
                name: Verdict Route
                category: CUSTOM
                entry: task
                nodes:
                  - id: task
                    kind: AGENT
                    agent: worker
                    routes:
                      - when: output.verdict == 'FAIL'
                        goto: retry
                        max_attempts: 1
                    next: END
                  - id: retry
                    kind: TOOL
                    tool: get_time
                    next: END
                """);
        UUID agentId = UUID.randomUUID();
        UUID agentRunId = UUID.randomUUID();
        stubWorkerAgent(agentId, agentRunId);
        when(toolPort.invokeTool(eq("get_time"), any())).thenReturn("{\"ok\":true}");

        WorkflowRun run = service.startRun("def-verdict", Map.of(), "USER", "t");
        assertThat(run.getStatus()).isEqualTo(WorkflowExecutionService.RUN_RUNNING);

        service.onRunCompleted(new RunCompletedEvent(this, agentRunId, agentId,
                RunStatus.COMPLETED, finalOutput));
        return run;
    }

    private void stubWorkerAgent(UUID agentId, UUID agentRunId) {
        when(agentRepository.findByName("worker")).thenReturn(Optional.of(Agent.builder()
                .id(agentId).name("worker").healthStatus(HealthStatus.HEALTHY).build()));
        when(runService.createRun(any())).thenReturn(RunResponse.builder()
                .id(agentRunId).agentId(agentId).status(RunStatus.PENDING).build());
        when(agentRunRepository.findById(agentRunId)).thenReturn(Optional.of(Run.builder()
                .id(agentRunId).agentId(agentId).status(RunStatus.COMPLETED)
                .inputTokens(1L).outputTokens(1L).totalTokensUsed(2L).build()));
    }

    private static DecisionLesson lesson(String rule, String domain, int hitCount) {
        return DecisionLesson.builder()
                .id(UUID.randomUUID().toString())
                .domain(domain)
                .userDecision("DENIED")
                .ruleSummary(rule)
                .status(DecisionLessonService.STATUS_VERIFIED)
                .hitCount(hitCount)
                .build();
    }

    @Test
    void reportStripsDangerousMarkupFromInterpolatedHtml() {
        seedDefinition("def-sanitize", "sanitize", """
                slug: sanitize
                name: Sanitize
                category: CUSTOM
                entry: summary
                inputs:
                  - name: customer
                    type: STRING
                    required: true
                nodes:
                  - id: summary
                    kind: REPORT
                    report: summary
                    prompt: "<div onclick='steal()'>Hello {{inputs.customer}}</div><script>alert(1)</script>"
                    next: END
                """);

        WorkflowRun run = service.startRun("def-sanitize", Map.of("customer", "Ada"),
                "USER", "t");

        String html = service.artifacts(run.getId()).get(0).getInlineContent();
        assertThat(html).contains("Hello Ada")
                .doesNotContain("<script")
                .doesNotContain("onclick");
    }

    @Test
    void resumeFromAWaitingGateExpiresTheOldApprovalAndReopensIt() {
        seedDefinition("def-wait-resume", "wait-resume", """
                slug: wait-resume
                name: Wait Resume
                category: CUSTOM
                entry: review
                nodes:
                  - id: review
                    kind: GATE
                    gate:
                      mode: APPROVE_REJECT
                    next: END
                """);

        WorkflowRun run = service.startRun("def-wait-resume", Map.of(), "USER", "t");
        WorkflowNodeRun first = service.nodeRuns(run.getId()).get(0);
        String firstApprovalId = first.getApprovalId();
        Approval firstApproval = approvals.get(UUID.fromString(firstApprovalId));

        WorkflowRun resumed = service.resumeFromNode(run.getId(), "review");

        assertThat(resumed.getStatus()).isEqualTo(WorkflowExecutionService.RUN_WAITING_DECISION);
        assertThat(firstApproval.getStatus()).isEqualTo(ApprovalStatus.EXPIRED);
        WorkflowNodeRun reopened = service.nodeRuns(run.getId()).get(0);
        assertThat(reopened.getApprovalId()).isNotEqualTo(firstApprovalId);
        assertThat(approvals.get(UUID.fromString(reopened.getApprovalId())).getStatus())
                .isEqualTo(ApprovalStatus.PENDING);
        assertThat(eventTypes(run.getId())).contains("NODE_RESUMED");
    }

    @Test
    void startRunRejectsMissingRequiredInputs() {
        seedDefinition("def-input", "input", """
                slug: input
                name: Input
                category: CUSTOM
                entry: work
                inputs:
                  - name: customer
                    type: STRING
                    required: true
                nodes:
                  - id: work
                    kind: TOOL
                    tool: get_time
                    next: END
                """);

        assertThatThrownBy(() -> service.startRun("def-input", Map.of(), "USER", "t"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("customer");
    }

    @Test
    void startGateDecisionAndCompletionPublishRunStatusEvents() {
        seedDefinition("def-status-gate", "status-gate", """
                slug: status-gate
                name: Status Gate
                category: CUSTOM
                entry: review
                nodes:
                  - id: review
                    kind: GATE
                    gate:
                      mode: APPROVE_REJECT
                    routes:
                      - when: decision == 'APPROVED'
                        goto: END
                """);

        WorkflowRun run = service.startRun("def-status-gate", Map.of(), "USER", "t");

        List<WorkflowRunStatusEvent> started = statusEventsFor(run.getId());
        assertThat(started).extracting(WorkflowRunStatusEvent::getStatus)
                .containsExactly("RUNNING", "WAITING_DECISION");
        assertThat(started).extracting(WorkflowRunStatusEvent::getPreviousStatus)
                .containsExactly(null, "RUNNING");

        Approval approval = approvals.values().stream()
                .filter(candidate -> candidate.getStatus() == ApprovalStatus.PENDING)
                .findFirst().orElseThrow();
        approval.setStatus(ApprovalStatus.APPROVED);
        service.onApprovalDecided(new ApprovalDecidedEvent(this, approval.getId(),
                ApprovalStatus.APPROVED));

        List<WorkflowRunStatusEvent> all = statusEventsFor(run.getId());
        assertThat(all).extracting(WorkflowRunStatusEvent::getStatus)
                .containsExactly("RUNNING", "WAITING_DECISION", "RUNNING", "COMPLETED");
        assertThat(all).extracting(WorkflowRunStatusEvent::getPreviousStatus)
                .containsExactly(null, "RUNNING", "WAITING_DECISION", "RUNNING");
        assertThat(all).allSatisfy(event ->
                assertThat(event.getDefinitionSlug()).isEqualTo("status-gate"));
    }

    @Test
    void failedRunPublishesStatusWithErrorMessage() {
        seedDefinition("def-status-fail", "status-fail", """
                slug: status-fail
                name: Status Fail
                category: CUSTOM
                entry: work
                nodes:
                  - id: work
                    kind: TOOL
                    tool: get_time
                    next: END
                """);
        when(toolPort.invokeTool(eq("get_time"), any()))
                .thenThrow(new IllegalStateException("upstream unavailable"));

        WorkflowRun run = service.startRun("def-status-fail", Map.of(), "USER", "t");

        List<WorkflowRunStatusEvent> published = statusEventsFor(run.getId());
        assertThat(published).extracting(WorkflowRunStatusEvent::getStatus)
                .containsExactly("RUNNING", "FAILED");
        assertThat(published).extracting(WorkflowRunStatusEvent::getPreviousStatus)
                .containsExactly(null, "RUNNING");
        assertThat(published.get(1).getErrorMessage()).contains("upstream unavailable");
    }

    @Test
    void cancelledRunPublishesCancelledStatus() {
        seedDefinition("def-status-cancel", "status-cancel", """
                slug: status-cancel
                name: Status Cancel
                category: CUSTOM
                entry: review
                nodes:
                  - id: review
                    kind: GATE
                    gate:
                      mode: APPROVE_REJECT
                    next: END
                """);

        WorkflowRun run = service.startRun("def-status-cancel", Map.of(), "USER", "t");
        service.cancelRun(run.getId());

        List<WorkflowRunStatusEvent> published = statusEventsFor(run.getId());
        assertThat(published).extracting(WorkflowRunStatusEvent::getStatus)
                .containsExactly("RUNNING", "WAITING_DECISION", "CANCELLED");
        assertThat(published).extracting(WorkflowRunStatusEvent::getPreviousStatus)
                .containsExactly(null, "RUNNING", "WAITING_DECISION");
    }

    @Test
    void resumeFromNodePublishesRunningTransition() {
        seedDefinition("def-status-resume", "status-resume", """
                slug: status-resume
                name: Status Resume
                category: CUSTOM
                entry: work
                nodes:
                  - id: work
                    kind: TOOL
                    tool: get_time
                    next: END
                """);
        when(toolPort.invokeTool(eq("get_time"), any()))
                .thenThrow(new IllegalStateException("upstream unavailable"))
                .thenReturn("{\"ok\":true}");

        WorkflowRun run = service.startRun("def-status-resume", Map.of(), "USER", "t");
        service.resumeFromNode(run.getId(), "work");

        List<WorkflowRunStatusEvent> published = statusEventsFor(run.getId());
        assertThat(published).extracting(WorkflowRunStatusEvent::getStatus)
                .containsExactly("RUNNING", "FAILED", "RUNNING", "COMPLETED");
        assertThat(published).extracting(WorkflowRunStatusEvent::getPreviousStatus)
                .containsExactly(null, "RUNNING", "FAILED", "RUNNING");
    }

    private List<WorkflowRunStatusEvent> statusEventsFor(String runId) {
        ArgumentCaptor<WorkflowRunStatusEvent> captor =
                ArgumentCaptor.forClass(WorkflowRunStatusEvent.class);
        verify(eventPublisher, org.mockito.Mockito.atLeastOnce()).publishEvent(captor.capture());
        return captor.getAllValues().stream()
                .filter(event -> runId.equals(event.getRunId()))
                .toList();
    }

    private Approval denyPendingApproval() {
        Approval approval = approvals.values().stream()
                .filter(candidate -> candidate.getStatus() == ApprovalStatus.PENDING)
                .reduce((first, second) -> second)
                .orElseThrow();
        approval.setStatus(ApprovalStatus.DENIED);
        service.onApprovalDecided(new ApprovalDecidedEvent(this, approval.getId(),
                ApprovalStatus.DENIED));
        return approval;
    }

    private void seedDefinition(String id, String slug, String yaml) {
        WorkflowDefinition definition = WorkflowDefinition.builder()
                .id(id)
                .slug(slug)
                .version(1)
                .status(WorkflowDefinition.Status.ACTIVE)
                .name(slug)
                .category(WorkflowDefinition.Category.CUSTOM)
                .definitionYaml(yaml)
                .createdBy(WorkflowDefinition.CreatedBy.USER)
                .build();
        definitions.put(id, definition);
    }

    private List<WorkflowNodeRun> sortedNodeRuns(String runId) {
        List<WorkflowNodeRun> result = new ArrayList<>(nodeRuns.values().stream()
                .filter(nodeRun -> runId.equals(nodeRun.getWorkflowRunId()))
                .toList());
        result.sort(Comparator.comparing(WorkflowNodeRun::getCreatedAt));
        return result;
    }

    private List<String> eventTypes(String runId) {
        return events.values().stream()
                .filter(event -> runId.equals(event.getWorkflowRunId()))
                .map(WorkflowEvent::getEventType)
                .collect(Collectors.toList());
    }

    private Instant nextInstant() {
        return Instant.ofEpochMilli(1_700_000_000_000L + clock.incrementAndGet());
    }
}
