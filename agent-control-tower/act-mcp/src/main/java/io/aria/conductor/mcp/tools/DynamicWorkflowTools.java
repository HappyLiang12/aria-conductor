package io.aria.conductor.mcp.tools;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.common.model.DecisionLesson;
import io.aria.conductor.common.model.RemoteMcpServer;
import io.aria.conductor.common.model.WorkflowArtifact;
import io.aria.conductor.common.model.WorkflowDefinition;
import io.aria.conductor.common.model.WorkflowRun;
import io.aria.conductor.execution.artifact.ArtifactAccessException;
import io.aria.conductor.execution.artifact.ArtifactKind;
import io.aria.conductor.execution.artifact.ArtifactService;
import io.aria.conductor.execution.mcp.McpProperties;
import io.aria.conductor.execution.mcp.registry.RemoteMcpServerCommand;
import io.aria.conductor.execution.mcp.registry.RemoteMcpServerService;
import io.aria.conductor.execution.workflow.dsl.WorkflowParseException;
import io.aria.conductor.execution.workflow.dsl.WorkflowValidationException;
import io.aria.conductor.execution.workflow.engine.DecisionLessonService;
import io.aria.conductor.execution.workflow.engine.WorkflowDefinitionService;
import io.aria.conductor.execution.workflow.engine.WorkflowExecutionService;
import io.aria.conductor.execution.workflow.engine.WorkflowNotFoundException;
import io.aria.conductor.mcp.catalog.ToolCatalog;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Component;

import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Declarative workflow authoring and run management for Aria, plus the learned
 * decision lessons and the remote MCP registry. Read tools mirror the REST
 * surface; draft tools author YAML without going live; governed mutations publish,
 * start, resume, replay, cancel and register a remote MCP server.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class DynamicWorkflowTools implements McpTool {

    public static final String DESC_LIST_WORKFLOW_DEFINITIONS =
            "List declarative workflow definitions. Optional category (PA, FACTORY, DEV, HOMELAB, CUSTOM) and status (DRAFT, ACTIVE, ARCHIVED); blank means no filter. Returns each definition's id, slug, version, name, status, category and updatedAt.";
    public static final String DESC_CREATE_WORKFLOW_DRAFT =
            "Create a DRAFT workflow definition from declarative YAML. The YAML is parsed strictly on save; inline code keys (script, python, js, bash, exec, eval, code) are refused. Returns the draft's id and version. Publishing is a separate governed step.";
    public static final String DESC_UPDATE_WORKFLOW_DRAFT =
            "Update a DRAFT workflow definition. Only the supplied fields are applied and YAML is re-parsed when present. Refused for ACTIVE or ARCHIVED revisions.";
    public static final String DESC_VALIDATE_WORKFLOW_YAML =
            "Validate declarative workflow YAML without saving it. Returns valid=true with an empty error list, or valid=false with the parser and validator errors.";
    public static final String DESC_GET_WORKFLOW_RUN =
            "Get a workflow run by id: definition slug and version, status, inputs, active node ids and the failure brief.";
    public static final String DESC_LIST_WORKFLOW_RUNS =
            "List workflow runs, newest first. Optional status (RUNNING, WAITING_DECISION, COMPLETED, FAILED, CANCELLED) and definitionId filter; blank means no filter.";
    public static final String DESC_LIST_WORKFLOW_ARTIFACTS =
            "List the artifacts a workflow run produced: id, name, kind, mimeType and storage uri.";
    public static final String DESC_UPLOAD_WORKFLOW_ARTIFACT =
            "Upload a small workflow artifact through MCP: supply contentBase64 for small binary content (a few KB) or contentText for inline HTML/JSON/TEXT. For binary or large files (screenshots, patches, reports, up to 200 MB), run `aria-upload <file>` in the shell instead: it posts multipart/form-data directly to the artifact bus without base64 overhead. workflowRunId, name and one content field are required; nodeRunId is optional. Returns artifactId, name, sizeBytes and downloadUrl.";
    public static final String DESC_LIST_REMOTE_MCP_SERVERS =
            "List registered remote MCP servers: id, name, endpointUrl, transport, enabled and healthStatus. Auth secrets are never returned.";
    public static final String DESC_LIST_LESSONS_LEARNED =
            "List decision lessons learned from operator decisions. Optional domain and status (CANDIDATE, VERIFIED, DISMISSED). Returns ruleSummary, domain, userDecision, userComment, status, hitCount and memoryFactId from the indexed lesson table.";
    public static final String DESC_PUBLISH_WORKFLOW_DEFINITION =
            "Publish a DRAFT workflow definition: it is validated and becomes the ACTIVE revision, archiving the previous ACTIVE one. Returns the published definition.";
    public static final String DESC_START_WORKFLOW_RUN =
            "Start a workflow run from a definition id or slug. inputs is an optional JSON object of workflow inputs; title is an optional run title.";
    public static final String DESC_RESUME_WORKFLOW_NODE =
            "Resume a FAILED or WAITING_DECISION workflow run from a node. The node's open approval is expired and the node is re-entered.";
    public static final String DESC_REPLAY_WORKFLOW_FROM_STAGE =
            "Fork a new workflow run from a stage of an existing run, optionally overriding inputs with a JSON object. Upstream nodes and artifacts are frozen into the fork.";
    public static final String DESC_CANCEL_WORKFLOW_RUN =
            "Cancel a workflow run and expire its open approval. Terminal runs (COMPLETED, FAILED, CANCELLED) cannot be cancelled.";
    public static final String DESC_REGISTER_REMOTE_MCP_SERVER =
            "Register a remote MCP server whose tools become callable as <server>.<tool> in workflow TOOL nodes. transport is STREAMABLE_HTTP (default) or SSE; authSecret is encrypted at rest and never returned."
                    + ToolCatalog.DESTRUCTIVE_APPROVAL_CLAUSE;

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final WorkflowDefinitionService definitionService;
    private final WorkflowExecutionService executionService;
    private final DecisionLessonService lessonService;
    private final RemoteMcpServerService remoteMcpServerService;
    private final McpProperties mcpProperties;
    private final ArtifactService artifactService;

    @Tool(name = "list_workflow_definitions", description = DESC_LIST_WORKFLOW_DEFINITIONS)
    public String listWorkflowDefinitions(
            @ToolParam(description = "Workflow category (PA/FACTORY/DEV/HOMELAB/CUSTOM) or blank",
                    required = false) String category,
            @ToolParam(description = "Workflow status (DRAFT/ACTIVE/ARCHIVED) or blank",
                    required = false) String status) {
        try {
            return ToolResponses.ok(definitionService.listAll(category, status));
        } catch (IllegalArgumentException e) {
            return ToolResponses.error("VALIDATION", e.getMessage(), e, mcpProperties.isDebug());
        } catch (Exception e) {
            return ToolResponses.error("WORKFLOW_LIST_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "create_workflow_draft", description = DESC_CREATE_WORKFLOW_DRAFT)
    public String createWorkflowDraft(
            @ToolParam(description = "Workflow slug (stable identifier)") String slug,
            @ToolParam(description = "Workflow name") String name,
            @ToolParam(description = "Optional description", required = false) String description,
            @ToolParam(description = "Workflow category (PA/FACTORY/DEV/HOMELAB/CUSTOM)") String category,
            @ToolParam(description = "Declarative workflow YAML") String yaml) {
        try {
            WorkflowDefinition draft = definitionService.createDraft(slug, name, description,
                    WorkflowDefinitionService.parseCategory(category), yaml,
                    WorkflowDefinition.CreatedBy.ARIA);
            return ToolResponses.ok(draft);
        } catch (WorkflowParseException | WorkflowValidationException e) {
            return ToolResponses.error("INVALID_WORKFLOW", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalArgumentException e) {
            return ToolResponses.error("VALIDATION", e.getMessage(), e, mcpProperties.isDebug());
        } catch (Exception e) {
            return ToolResponses.error("WORKFLOW_DRAFT_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "update_workflow_draft", description = DESC_UPDATE_WORKFLOW_DRAFT)
    public String updateWorkflowDraft(
            @ToolParam(description = "Draft definition id") String id,
            @ToolParam(description = "New name, or blank to keep the current one", required = false) String name,
            @ToolParam(description = "New description, or null to keep the current one", required = false)
            String description,
            @ToolParam(description = "New category (PA/FACTORY/DEV/HOMELAB/CUSTOM) or blank to keep it",
                    required = false) String category,
            @ToolParam(description = "New declarative YAML, or blank to keep the current document",
                    required = false) String yaml) {
        try {
            return ToolResponses.ok(definitionService.updateDraft(id, name, description,
                    WorkflowDefinitionService.parseCategory(category), yaml));
        } catch (WorkflowNotFoundException e) {
            return ToolResponses.error("NOT_FOUND", e.getMessage(), e, mcpProperties.isDebug());
        } catch (WorkflowParseException | WorkflowValidationException e) {
            return ToolResponses.error("INVALID_WORKFLOW", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalArgumentException e) {
            return ToolResponses.error("VALIDATION", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalStateException e) {
            return ToolResponses.error("CONFLICT", e.getMessage(), e, mcpProperties.isDebug());
        } catch (Exception e) {
            return ToolResponses.error("WORKFLOW_DRAFT_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "validate_workflow_yaml", description = DESC_VALIDATE_WORKFLOW_YAML)
    public String validateWorkflowYaml(
            @ToolParam(description = "Declarative workflow YAML to validate") String yaml) {
        try {
            return ToolResponses.ok(definitionService.validateYaml(yaml));
        } catch (Exception e) {
            return ToolResponses.error("WORKFLOW_VALIDATE_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "get_workflow_run", description = DESC_GET_WORKFLOW_RUN)
    public String getWorkflowRun(@ToolParam(description = "Workflow run id") String runId) {
        try {
            return ToolResponses.ok(executionService.getRun(runId));
        } catch (WorkflowNotFoundException e) {
            return ToolResponses.error("NOT_FOUND", e.getMessage(), e, mcpProperties.isDebug());
        } catch (Exception e) {
            return ToolResponses.error("WORKFLOW_RUN_READ_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "list_workflow_runs", description = DESC_LIST_WORKFLOW_RUNS)
    public String listWorkflowRuns(
            @ToolParam(description = "Run status or blank for all", required = false) String status,
            @ToolParam(description = "Definition id or blank for all definitions", required = false)
            String definitionId) {
        try {
            String normalizedStatus = status == null || status.isBlank()
                    ? null : status.trim().toUpperCase(Locale.ROOT);
            String normalizedDefinition = definitionId == null || definitionId.isBlank()
                    ? null : definitionId.trim();
            List<WorkflowRun> runs = executionService.listRuns().stream()
                    .filter(run -> normalizedStatus == null
                            || normalizedStatus.equals(run.getStatus()))
                    .filter(run -> normalizedDefinition == null
                            || normalizedDefinition.equals(run.getDefinitionId()))
                    .toList();
            return ToolResponses.ok(runs);
        } catch (Exception e) {
            return ToolResponses.error("WORKFLOW_RUN_LIST_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "list_workflow_artifacts", description = DESC_LIST_WORKFLOW_ARTIFACTS)
    public String listWorkflowArtifacts(@ToolParam(description = "Workflow run id") String runId) {
        try {
            return ToolResponses.ok(executionService.artifacts(runId));
        } catch (WorkflowNotFoundException e) {
            return ToolResponses.error("NOT_FOUND", e.getMessage(), e, mcpProperties.isDebug());
        } catch (Exception e) {
            return ToolResponses.error("WORKFLOW_ARTIFACT_LIST_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "upload_workflow_artifact", description = DESC_UPLOAD_WORKFLOW_ARTIFACT)
    public String uploadWorkflowArtifact(
            @ToolParam(description = "Workflow run id") String workflowRunId,
            @ToolParam(description = "Optional node run id", required = false) String nodeRunId,
            @ToolParam(description = "Artifact name (no path segments)") String name,
            @ToolParam(description = "MIME type, e.g. image/png, text/html, application/json") String mimeType,
            @ToolParam(description = "Base64-encoded bytes for binary artifacts; provide this or contentText",
                    required = false) String contentBase64,
            @ToolParam(description = "UTF-8 text for inline artifacts; provide this or contentBase64",
                    required = false) String contentText) {
        try {
            if (workflowRunId == null || workflowRunId.isBlank()) {
                throw new IllegalArgumentException("workflowRunId is required");
            }
            if (name == null || name.isBlank()) {
                throw new IllegalArgumentException("name is required");
            }
            String normalizedNode = nodeRunId == null || nodeRunId.isBlank() ? null : nodeRunId.trim();
            String resolvedMime = mimeType == null || mimeType.isBlank()
                    ? "application/octet-stream" : mimeType.trim();
            String base64 = contentBase64 == null ? "" : contentBase64.trim();
            if (base64.regionMatches(true, 0, "data:", 0, "data:".length())) {
                int comma = base64.indexOf(',');
                if (comma >= 0) {
                    base64 = base64.substring(comma + 1).trim();
                }
            }
            boolean hasBinary = !base64.isEmpty();
            if (!hasBinary && contentText == null) {
                throw new IllegalArgumentException("contentBase64 or contentText is required");
            }
            WorkflowArtifact artifact;
            if (hasBinary) {
                byte[] bytes;
                try {
                    bytes = Base64.getMimeDecoder().decode(base64);
                } catch (IllegalArgumentException e) {
                    throw new IllegalArgumentException("contentBase64 is not valid base64: " + e.getMessage());
                }
                artifact = artifactService.registerFile(workflowRunId.trim(), normalizedNode,
                        name.trim(), binaryArtifactKind(resolvedMime), resolvedMime, bytes, null);
            } else {
                artifact = artifactService.registerInline(workflowRunId.trim(), normalizedNode,
                        name.trim(), inlineArtifactKind(resolvedMime), resolvedMime, contentText, null);
            }
            Map<String, Object> view = new LinkedHashMap<>();
            view.put("artifactId", artifact.getId());
            view.put("name", artifact.getName());
            view.put("sizeBytes", artifact.getSizeBytes());
            view.put("downloadUrl", "/api/v1/artifacts/" + artifact.getId() + "/content");
            return ToolResponses.ok(view);
        } catch (SecurityException e) {
            return ToolResponses.error("FORBIDDEN", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalArgumentException | ArtifactAccessException e) {
            return ToolResponses.error("VALIDATION", e.getMessage(), e, mcpProperties.isDebug());
        } catch (Exception e) {
            return ToolResponses.error("ARTIFACT_UPLOAD_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    private static ArtifactKind binaryArtifactKind(String mimeType) {
        String mime = mimeType.toLowerCase(Locale.ROOT);
        if (mime.startsWith("image/")) {
            return ArtifactKind.IMAGE;
        }
        if (mime.startsWith("video/")) {
            return ArtifactKind.VIDEO;
        }
        return ArtifactKind.FILE;
    }

    private static ArtifactKind inlineArtifactKind(String mimeType) {
        String mime = mimeType.toLowerCase(Locale.ROOT);
        if (mime.contains("html")) {
            return ArtifactKind.HTML;
        }
        if (mime.equals("application/json") || mime.endsWith("+json")) {
            return ArtifactKind.JSON;
        }
        return ArtifactKind.TEXT;
    }

    @Tool(name = "list_remote_mcp_servers", description = DESC_LIST_REMOTE_MCP_SERVERS)
    public String listRemoteMcpServers() {
        try {
            return ToolResponses.ok(remoteMcpServerService.list().stream()
                    .map(DynamicWorkflowTools::serverView)
                    .toList());
        } catch (Exception e) {
            return ToolResponses.error("MCP_SERVER_LIST_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "list_lessons_learned", description = DESC_LIST_LESSONS_LEARNED)
    public String listLessonsLearned(
            @ToolParam(description = "Workflow domain (slug) or blank for all domains", required = false)
            String domain,
            @ToolParam(description = "Lesson status (CANDIDATE/VERIFIED/DISMISSED) or blank for all",
                    required = false) String status) {
        try {
            return ToolResponses.ok(lessonService.list(domain, status).stream()
                    .map(DynamicWorkflowTools::lessonView)
                    .toList());
        } catch (Exception e) {
            return ToolResponses.error("LESSON_LIST_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "publish_workflow_definition", description = DESC_PUBLISH_WORKFLOW_DEFINITION)
    public String publishWorkflowDefinition(@ToolParam(description = "Draft definition id") String id) {
        try {
            return ToolResponses.ok(definitionService.publish(id));
        } catch (WorkflowNotFoundException e) {
            return ToolResponses.error("NOT_FOUND", e.getMessage(), e, mcpProperties.isDebug());
        } catch (WorkflowParseException | WorkflowValidationException e) {
            return ToolResponses.error("INVALID_WORKFLOW", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalArgumentException e) {
            return ToolResponses.error("VALIDATION", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalStateException e) {
            return ToolResponses.error("CONFLICT", e.getMessage(), e, mcpProperties.isDebug());
        } catch (Exception e) {
            return ToolResponses.error("WORKFLOW_PUBLISH_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "start_workflow_run", description = DESC_START_WORKFLOW_RUN)
    public String startWorkflowRun(
            @ToolParam(description = "Definition id or slug") String definitionIdOrSlug,
            @ToolParam(description = "Optional JSON object of workflow inputs", required = false) String inputs,
            @ToolParam(description = "Optional run title", required = false) String title) {
        try {
            String runTitle = title == null || title.isBlank() ? "Workflow run" : title.trim();
            return ToolResponses.ok(executionService.startRun(definitionIdOrSlug, parseInputs(inputs),
                    WorkflowExecutionService.TRIGGER_ARIA, runTitle));
        } catch (WorkflowNotFoundException e) {
            return ToolResponses.error("NOT_FOUND", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalArgumentException e) {
            return ToolResponses.error("VALIDATION", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalStateException e) {
            return ToolResponses.error("CONFLICT", e.getMessage(), e, mcpProperties.isDebug());
        } catch (Exception e) {
            return ToolResponses.error("WORKFLOW_START_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "resume_workflow_node", description = DESC_RESUME_WORKFLOW_NODE)
    public String resumeWorkflowNode(
            @ToolParam(description = "Workflow run id") String runId,
            @ToolParam(description = "Node id to resume from") String nodeId) {
        try {
            return ToolResponses.ok(executionService.resumeFromNode(runId, nodeId));
        } catch (WorkflowNotFoundException e) {
            return ToolResponses.error("NOT_FOUND", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalArgumentException e) {
            return ToolResponses.error("VALIDATION", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalStateException e) {
            return ToolResponses.error("CONFLICT", e.getMessage(), e, mcpProperties.isDebug());
        } catch (Exception e) {
            return ToolResponses.error("WORKFLOW_RESUME_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "replay_workflow_from_stage", description = DESC_REPLAY_WORKFLOW_FROM_STAGE)
    public String replayWorkflowFromStage(
            @ToolParam(description = "Source workflow run id") String runId,
            @ToolParam(description = "Node id to fork from") String fromNodeId,
            @ToolParam(description = "Optional JSON object overriding workflow inputs", required = false)
            String inputs) {
        try {
            return ToolResponses.ok(executionService.replayFromStage(runId, fromNodeId,
                    parseInputs(inputs)));
        } catch (WorkflowNotFoundException e) {
            return ToolResponses.error("NOT_FOUND", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalArgumentException e) {
            return ToolResponses.error("VALIDATION", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalStateException e) {
            return ToolResponses.error("CONFLICT", e.getMessage(), e, mcpProperties.isDebug());
        } catch (Exception e) {
            return ToolResponses.error("WORKFLOW_REPLAY_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "cancel_workflow_run", description = DESC_CANCEL_WORKFLOW_RUN)
    public String cancelWorkflowRun(@ToolParam(description = "Workflow run id") String runId) {
        try {
            return ToolResponses.ok(executionService.cancelRun(runId));
        } catch (WorkflowNotFoundException e) {
            return ToolResponses.error("NOT_FOUND", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalArgumentException e) {
            return ToolResponses.error("VALIDATION", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalStateException e) {
            return ToolResponses.error("CONFLICT", e.getMessage(), e, mcpProperties.isDebug());
        } catch (Exception e) {
            return ToolResponses.error("WORKFLOW_CANCEL_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "register_remote_mcp_server", description = DESC_REGISTER_REMOTE_MCP_SERVER)
    public String registerRemoteMcpServer(
            @ToolParam(description = "Server name (letters, digits, _ or -, max 120)") String name,
            @ToolParam(description = "Server endpoint URL (absolute http(s))") String endpointUrl,
            @ToolParam(description = "Transport: STREAMABLE_HTTP (default) or SSE", required = false)
            String transport,
            @ToolParam(description = "Auth header name, if the server needs one", required = false)
            String authHeaderName,
            @ToolParam(description = "Auth secret; encrypted at rest and never returned", required = false)
            String authSecret) {
        try {
            RemoteMcpServer server = remoteMcpServerService.create(new RemoteMcpServerCommand(
                    name, endpointUrl, parseTransport(transport), authHeaderName, authSecret, Boolean.TRUE));
            return ToolResponses.ok(serverView(server));
        } catch (SecurityException e) {
            return ToolResponses.error("FORBIDDEN", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalArgumentException e) {
            return ToolResponses.error("VALIDATION", e.getMessage(), e, mcpProperties.isDebug());
        } catch (Exception e) {
            return ToolResponses.error("MCP_SERVER_REGISTER_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    private static Map<String, Object> serverView(RemoteMcpServer server) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("id", server.getId());
        view.put("name", server.getName());
        view.put("endpointUrl", server.getEndpointUrl());
        view.put("transport", server.getTransport());
        view.put("enabled", server.isEnabled());
        view.put("healthStatus", server.getHealthStatus());
        view.put("lastCheckedAt", server.getLastCheckedAt());
        return view;
    }

    private static Map<String, Object> lessonView(DecisionLesson lesson) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("id", lesson.getId());
        view.put("ruleSummary", lesson.getRuleSummary());
        view.put("domain", lesson.getDomain());
        view.put("userDecision", lesson.getUserDecision());
        view.put("userComment", lesson.getUserComment());
        view.put("status", lesson.getStatus());
        view.put("hitCount", lesson.getHitCount());
        view.put("memoryFactId", lesson.getMemoryFactId());
        return view;
    }

    private static Map<String, Object> parseInputs(String inputs) {
        if (inputs == null || inputs.isBlank()) {
            return new LinkedHashMap<>();
        }
        try {
            JsonNode node = MAPPER.readTree(inputs);
            if (node == null || !node.isObject()) {
                throw new IllegalArgumentException("inputs must be a JSON object");
            }
            return MAPPER.convertValue(node, new TypeReference<LinkedHashMap<String, Object>>() { });
        } catch (JsonProcessingException e) {
            throw new IllegalArgumentException("inputs must be a JSON object: " + e.getOriginalMessage());
        }
    }

    private static RemoteMcpServer.Transport parseTransport(String raw) {
        if (raw == null || raw.isBlank()) {
            return RemoteMcpServer.Transport.STREAMABLE_HTTP;
        }
        try {
            return RemoteMcpServer.Transport.valueOf(raw.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("Invalid transport '" + raw
                    + "'. Valid: STREAMABLE_HTTP, SSE");
        }
    }
}
