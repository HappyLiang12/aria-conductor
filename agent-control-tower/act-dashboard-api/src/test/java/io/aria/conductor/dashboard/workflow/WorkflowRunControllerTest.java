package io.aria.conductor.dashboard.workflow;

import io.aria.conductor.common.model.WorkflowRun;
import io.aria.conductor.execution.workflow.engine.WorkflowExecutionService;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class WorkflowRunControllerTest {

    private final WorkflowExecutionService service = mock(WorkflowExecutionService.class);
    private final WorkflowRunController controller = new WorkflowRunController(service);

    @Test
    void startResolvesTheSlugAndReturns201() {
        WorkflowRun run = run("run-1", "def-1", "RUNNING");
        when(service.startRun(eq("quote"), any(), eq("USER"), eq("Title"))).thenReturn(run);

        var response = controller.start(new WorkflowRunController.StartRunRequest(
                null, "quote", Map.of("customer", "Ada"), "USER", "Title"));

        assertThat(response.getStatusCode().value()).isEqualTo(201);
        assertThat(response.getBody()).isSameAs(run);
    }

    @Test
    void startPrefersDefinitionIdAndRequiresOneTarget() {
        WorkflowRun run = run("run-1", "def-1", "RUNNING");
        when(service.startRun(eq("def-1"), any(), any(), any())).thenReturn(run);

        assertThat(controller.start(new WorkflowRunController.StartRunRequest(
                "def-1", "ignored", Map.of(), null, null)).getBody()).isSameAs(run);
        assertThatThrownBy(() -> controller.start(new WorkflowRunController.StartRunRequest(
                null, null, Map.of(), null, null)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void getReturnsRunWithNodeRunsArtifactsEventsAndFailureBrief() {
        WorkflowRun run = run("run-1", "def-1", "FAILED");
        when(service.getRun("run-1")).thenReturn(run);
        when(service.nodeRuns("run-1")).thenReturn(List.of());
        when(service.artifacts("run-1")).thenReturn(List.of());
        when(service.events("run-1")).thenReturn(List.of());
        when(service.failureBrief("run-1")).thenReturn(Map.of("errorCode", "X"));

        var detail = controller.get("run-1").getBody();

        assertThat(detail.run()).isSameAs(run);
        assertThat(detail.failureBrief()).containsEntry("errorCode", "X");
    }

    @Test
    void resumeReplayAndCancelDelegate() {
        WorkflowRun run = run("run-1", "def-1", "COMPLETED");
        when(service.resumeFromNode("run-1", "review")).thenReturn(run);
        when(service.replayFromStage("run-1", "report", Map.of("x", 1))).thenReturn(run);
        when(service.cancelRun("run-1")).thenReturn(run);

        assertThat(controller.resume("run-1", new WorkflowRunController.ResumeRequest("review"))
                .getBody()).isSameAs(run);
        assertThat(controller.replay("run-1", new WorkflowRunController.ReplayRequest(
                "report", Map.of("x", 1))).getBody()).isSameAs(run);
        assertThat(controller.cancel("run-1").getBody()).isSameAs(run);
        verify(service).resumeFromNode("run-1", "review");
        verify(service).replayFromStage("run-1", "report", Map.of("x", 1));
    }

    @Test
    void resumeAndReplayValidateTheirNodeIds() {
        assertThatThrownBy(() -> controller.resume("run-1",
                new WorkflowRunController.ResumeRequest(" ")))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> controller.replay("run-1",
                new WorkflowRunController.ReplayRequest(null, Map.of())))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void listFiltersByDefinitionAndStatus() {
        when(service.listRuns()).thenReturn(List.of(
                run("run-1", "def-1", "RUNNING"),
                run("run-2", "def-2", "COMPLETED")));

        assertThat(controller.list(null, null).getBody()).hasSize(2);
        assertThat(controller.list("def-1", null).getBody()).hasSize(1);
        assertThat(controller.list(null, "completed").getBody()).hasSize(1);
    }

    private static WorkflowRun run(String id, String definitionId, String status) {
        return WorkflowRun.builder()
                .id(id)
                .definitionId(definitionId)
                .definitionSlug("slug")
                .definitionVersion(1)
                .title("run")
                .status(status)
                .triggeredBy("USER")
                .build();
    }
}
