package io.aria.conductor.mcp.tools;

import io.aria.conductor.common.model.DecisionLesson;
import io.aria.conductor.common.model.RemoteMcpServer;
import io.aria.conductor.common.model.WorkflowArtifact;
import io.aria.conductor.common.model.WorkflowDefinition;
import io.aria.conductor.common.model.WorkflowRun;
import io.aria.conductor.execution.artifact.ArtifactKind;
import io.aria.conductor.execution.artifact.ArtifactService;
import io.aria.conductor.execution.mcp.McpProperties;
import io.aria.conductor.execution.mcp.registry.RemoteMcpServerCommand;
import io.aria.conductor.execution.mcp.registry.RemoteMcpServerService;
import io.aria.conductor.execution.workflow.dsl.WorkflowValidationException;
import io.aria.conductor.execution.workflow.engine.DecisionLessonService;
import io.aria.conductor.execution.workflow.engine.WorkflowDefinitionService;
import io.aria.conductor.execution.workflow.engine.WorkflowExecutionService;
import io.aria.conductor.execution.workflow.engine.WorkflowNotFoundException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class DynamicWorkflowToolsTest {

    private final WorkflowDefinitionService definitionService = mock(WorkflowDefinitionService.class);
    private final WorkflowExecutionService executionService = mock(WorkflowExecutionService.class);
    private final DecisionLessonService lessonService = mock(DecisionLessonService.class);
    private final RemoteMcpServerService remoteMcpServerService = mock(RemoteMcpServerService.class);
    private final ArtifactService artifactService = mock(ArtifactService.class);
    private final DynamicWorkflowTools tools = new DynamicWorkflowTools(definitionService,
            executionService, lessonService, remoteMcpServerService, new McpProperties(),
            artifactService);

    @BeforeEach
    void defaults() {
        when(definitionService.listAll(any(), any())).thenReturn(List.of());
        when(executionService.listRuns()).thenReturn(List.of());
        when(lessonService.list(any(), any())).thenReturn(List.of());
        when(remoteMcpServerService.list()).thenReturn(List.of());
    }

    @Test
    void listWorkflowDefinitionsDelegatesTheFilters() {
        WorkflowDefinition definition = WorkflowDefinition.builder()
                .id("def-1").slug("pa-daily-brief").version(1).name("PA Daily Brief")
                .category(WorkflowDefinition.Category.PA)
                .status(WorkflowDefinition.Status.ACTIVE).build();
        when(definitionService.listAll("PA", "ACTIVE")).thenReturn(List.of(definition));

        String json = tools.listWorkflowDefinitions("PA", "ACTIVE");

        assertThat(json).contains("\"ok\":true").contains("pa-daily-brief");
    }

    @Test
    void anUnknownCategoryIsAValidationError() {
        when(definitionService.listAll("NOPE", null)).thenThrow(new IllegalArgumentException("unknown"));

        assertThat(tools.listWorkflowDefinitions("NOPE", null)).contains("\"ok\":false")
                .contains("\"errorType\":\"VALIDATION\"");
    }

    @Test
    void createWorkflowDraftAuthorsAYamlDraft() {
        WorkflowDefinition draft = WorkflowDefinition.builder()
                .id("def-2").slug("new-flow").version(1).name("New Flow")
                .status(WorkflowDefinition.Status.DRAFT).build();
        when(definitionService.createDraft(eq("new-flow"), eq("New Flow"), eq("desc"),
                eq(WorkflowDefinition.Category.DEV), eq("slug: new-flow"),
                eq(WorkflowDefinition.CreatedBy.ARIA))).thenReturn(draft);

        String json = tools.createWorkflowDraft("new-flow", "New Flow", "desc", "DEV", "slug: new-flow");

        assertThat(json).contains("\"ok\":true").contains("def-2");
    }

    @Test
    void anInvalidYamlDraftIsReportedAsInvalidWorkflow() {
        when(definitionService.createDraft(any(), any(), any(), any(), any(), any()))
                .thenThrow(new WorkflowValidationException(List.of("entry node is not defined")));

        assertThat(tools.createWorkflowDraft("new-flow", "New Flow", null, "DEV", "slug: x"))
                .contains("\"ok\":false")
                .contains("\"errorType\":\"INVALID_WORKFLOW\"")
                .contains("entry node is not defined");
    }

    @Test
    void updateWorkflowDraftDelegatesOnlyTheSuppliedFields() {
        WorkflowDefinition draft = WorkflowDefinition.builder().id("def-3").slug("new-flow").build();
        when(definitionService.updateDraft("def-3", "Renamed", null,
                WorkflowDefinition.Category.PA, "slug: new-flow")).thenReturn(draft);

        assertThat(tools.updateWorkflowDraft("def-3", "Renamed", null, "PA", "slug: new-flow"))
                .contains("\"ok\":true");
    }

    @Test
    void validateWorkflowYamlReturnsTheValidationResult() {
        when(definitionService.validateYaml("bad")).thenReturn(
                new WorkflowDefinitionService.ValidationResult(false, List.of("slug is required")));

        assertThat(tools.validateWorkflowYaml("bad"))
                .contains("\"valid\":false").contains("slug is required");
    }

    @Test
    void getWorkflowRunMapsMissingRunsToNotFound() {
        when(executionService.getRun("missing"))
                .thenThrow(new WorkflowNotFoundException("workflow run", "missing"));

        assertThat(tools.getWorkflowRun("missing"))
                .contains("\"ok\":false")
                .contains("\"errorType\":\"NOT_FOUND\"");
    }

    @Test
    void listWorkflowRunsFiltersByStatusAndDefinition() {
        WorkflowRun match = run("run-1", "def-1", "RUNNING");
        WorkflowRun other = run("run-2", "def-2", "COMPLETED");
        when(executionService.listRuns()).thenReturn(List.of(match, other));

        assertThat(tools.listWorkflowRuns("RUNNING", "def-1"))
                .contains("run-1").doesNotContain("run-2");
    }

    @Test
    void listWorkflowArtifactsDelegatesToTheRunArtifacts() {
        when(executionService.artifacts("run-1")).thenReturn(List.of(WorkflowArtifact.builder()
                .id("art-1").name("brief.html").kind("HTML").mimeType("text/html").build()));

        assertThat(tools.listWorkflowArtifacts("run-1"))
                .contains("art-1").contains("brief.html");
    }

    @Test
    void listRemoteMcpServersNeverReturnsTheEncryptedSecret() {
        when(remoteMcpServerService.list()).thenReturn(List.of(RemoteMcpServer.builder()
                .id("srv-1").name("homelab").endpointUrl("https://mcp.example")
                .transport(RemoteMcpServer.Transport.STREAMABLE_HTTP)
                .authSecretEncrypted("super-secret-ciphertext")
                .healthStatus(RemoteMcpServer.Health.UP)
                .build()));

        String json = tools.listRemoteMcpServers();

        assertThat(json).contains("homelab").contains("https://mcp.example").contains("UP")
                .doesNotContain("super-secret-ciphertext")
                .doesNotContain("authSecret");
    }

    @Test
    void listLessonsLearnedReturnsTheCompactedRuleFields() {
        when(lessonService.list("homelab-uat", "VERIFIED")).thenReturn(List.of(DecisionLesson.builder()
                .id("lesson-1")
                .domain("homelab-uat")
                .userDecision("DENIED")
                .userComment("never on fridays")
                .ruleSummary("Never deploy on a Friday")
                .status("VERIFIED")
                .hitCount(3)
                .memoryFactId("fact-9")
                .build()));

        String json = tools.listLessonsLearned("homelab-uat", "VERIFIED");

        assertThat(json).contains("\"ok\":true")
                .contains("Never deploy on a Friday")
                .contains("\"domain\":\"homelab-uat\"")
                .contains("\"userDecision\":\"DENIED\"")
                .contains("\"userComment\":\"never on fridays\"")
                .contains("\"status\":\"VERIFIED\"")
                .contains("\"hitCount\":3")
                .contains("\"memoryFactId\":\"fact-9\"");
    }

    @Test
    void publishWorkflowDefinitionValidatesAndActivatesIt() {
        when(definitionService.publish("def-1")).thenReturn(WorkflowDefinition.builder()
                .id("def-1").slug("flow").status(WorkflowDefinition.Status.ACTIVE).build());

        assertThat(tools.publishWorkflowDefinition("def-1"))
                .contains("\"ok\":true").contains("ACTIVE");
    }

    @Test
    void startWorkflowRunParsesInputsAndStartsAnAriaRun() {
        when(executionService.startRun(eq("pa-daily-brief"), anyMap(),
                eq(WorkflowExecutionService.TRIGGER_ARIA), eq("Morning")))
                .thenReturn(run("run-1", "def-1", "RUNNING"));

        String json = tools.startWorkflowRun("pa-daily-brief", "{\"focus\":\"inbox\"}", "Morning");

        assertThat(json).contains("\"ok\":true").contains("run-1");
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> inputs = ArgumentCaptor.forClass(Map.class);
        verify(executionService).startRun(eq("pa-daily-brief"), inputs.capture(),
                eq(WorkflowExecutionService.TRIGGER_ARIA), eq("Morning"));
        assertThat(inputs.getValue()).containsEntry("focus", "inbox");
    }

    @Test
    void malformedStartInputsAreAValidationError() {
        assertThat(tools.startWorkflowRun("pa-daily-brief", "[not-an-object]", null))
                .contains("\"ok\":false")
                .contains("\"errorType\":\"VALIDATION\"");
    }

    @Test
    void resumeReplayAndCancelDelegateToTheEngine() {
        WorkflowRun waiting = run("run-1", "def-1", "WAITING_DECISION");
        when(executionService.resumeFromNode("run-1", "qa")).thenReturn(waiting);
        when(executionService.replayFromStage(eq("run-1"), eq("qa"), anyMap())).thenReturn(run("run-2", "def-1", "RUNNING"));
        when(executionService.cancelRun("run-1")).thenReturn(run("run-1", "def-1", "CANCELLED"));

        assertThat(tools.resumeWorkflowNode("run-1", "qa")).contains("\"ok\":true");
        assertThat(tools.replayWorkflowFromStage("run-1", "qa", "{}")).contains("\"ok\":true");
        assertThat(tools.cancelWorkflowRun("run-1")).contains("CANCELLED");
    }

    @Test
    void anInvalidStateTransitionIsAConflict() {
        when(executionService.cancelRun("run-1"))
                .thenThrow(new IllegalStateException("already completed"));

        assertThat(tools.cancelWorkflowRun("run-1"))
                .contains("\"ok\":false")
                .contains("\"errorType\":\"CONFLICT\"");
    }

    @Test
    void registerRemoteMcpServerDefaultsToStreamableHttp() {
        when(remoteMcpServerService.create(any())).thenAnswer(invocation -> {
            RemoteMcpServerCommand command = invocation.getArgument(0);
            return RemoteMcpServer.builder()
                    .id("srv-1").name(command.name()).endpointUrl(command.endpointUrl())
                    .transport(command.transport())
                    .healthStatus(RemoteMcpServer.Health.UNKNOWN)
                    .build();
        });

        String json = tools.registerRemoteMcpServer("homelab", "https://mcp.example",
                null, "Authorization", "token-1");

        assertThat(json).contains("\"ok\":true").contains("STREAMABLE_HTTP")
                .doesNotContain("token-1");
        ArgumentCaptor<RemoteMcpServerCommand> command =
                ArgumentCaptor.forClass(RemoteMcpServerCommand.class);
        verify(remoteMcpServerService).create(command.capture());
        assertThat(command.getValue().transport())
                .isEqualTo(RemoteMcpServer.Transport.STREAMABLE_HTTP);
        assertThat(command.getValue().authSecret()).isEqualTo("token-1");
    }

    @Test
    void anUnknownTransportIsAValidationError() {
        assertThat(tools.registerRemoteMcpServer("homelab", "https://mcp.example",
                "CARRIER_PIGEON", null, null))
                .contains("\"ok\":false")
                .contains("\"errorType\":\"VALIDATION\"");
    }

    @Test
    void uploadWorkflowArtifactStoresBinaryContentAndReturnsDownloadUrl() {
        byte[] png = new byte[] { (byte) 0x89, 0x50, 0x4E, 0x47 };
        when(artifactService.registerFile(eq("wf-run-1"), eq("node-1"), eq("home.png"),
                eq(ArtifactKind.IMAGE), eq("image/png"), any(byte[].class), any()))
                .thenAnswer(invocation -> WorkflowArtifact.builder()
                        .id("art-png").workflowRunId("wf-run-1").nodeRunId("node-1")
                        .name("home.png").kind("IMAGE").mimeType("image/png")
                        .sizeBytes((long) ((byte[]) invocation.getArgument(5)).length)
                        .build());

        String json = tools.uploadWorkflowArtifact("wf-run-1", "node-1", "home.png",
                "image/png", Base64.getEncoder().encodeToString(png), null);

        assertThat(json).contains("\"ok\":true")
                .contains("\"artifactId\":\"art-png\"")
                .contains("\"name\":\"home.png\"")
                .contains("\"sizeBytes\":4")
                .contains("\"downloadUrl\":\"/api/v1/artifacts/art-png/content\"")
                .doesNotContain(new String(png, StandardCharsets.ISO_8859_1));
        ArgumentCaptor<byte[]> bytes = ArgumentCaptor.forClass(byte[].class);
        verify(artifactService).registerFile(eq("wf-run-1"), eq("node-1"), eq("home.png"),
                eq(ArtifactKind.IMAGE), eq("image/png"), bytes.capture(), any());
        assertThat(bytes.getValue()).isEqualTo(png);
    }

    @Test
    void uploadWorkflowArtifactStoresHtmlTextInline() {
        when(artifactService.registerInline(eq("wf-run-1"), eq(null), eq("report.html"),
                eq(ArtifactKind.HTML), eq("text/html"), eq("<h1>Report</h1>"), any()))
                .thenAnswer(invocation -> WorkflowArtifact.builder()
                        .id("art-html").workflowRunId("wf-run-1").name("report.html")
                        .kind("HTML").mimeType("text/html").sizeBytes(17L).build());

        String json = tools.uploadWorkflowArtifact("wf-run-1", null, "report.html",
                "text/html", null, "<h1>Report</h1>");

        assertThat(json).contains("\"ok\":true")
                .contains("\"artifactId\":\"art-html\"")
                .contains("\"sizeBytes\":17")
                .contains("/api/v1/artifacts/art-html/content");
        verify(artifactService).registerInline(eq("wf-run-1"), eq(null), eq("report.html"),
                eq(ArtifactKind.HTML), eq("text/html"), eq("<h1>Report</h1>"), any());
    }

    @Test
    void uploadWorkflowArtifactRequiresContent() {
        assertThat(tools.uploadWorkflowArtifact("wf-run-1", null, "empty.txt", "text/plain",
                null, null))
                .contains("\"ok\":false")
                .contains("\"errorType\":\"VALIDATION\"");
    }

    private static WorkflowRun run(String id, String definitionId, String status) {
        return WorkflowRun.builder()
                .id(id)
                .definitionId(definitionId)
                .definitionSlug("flow")
                .definitionVersion(1)
                .title("run " + id)
                .status(status)
                .triggeredBy("USER")
                .build();
    }
}
