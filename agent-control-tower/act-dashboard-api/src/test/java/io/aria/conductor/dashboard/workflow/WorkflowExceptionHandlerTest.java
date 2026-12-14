package io.aria.conductor.dashboard.workflow;

import io.aria.conductor.execution.artifact.ArtifactAccessException;
import io.aria.conductor.execution.artifact.ArtifactNotFoundException;
import io.aria.conductor.execution.mcp.registry.RemoteMcpException;
import io.aria.conductor.execution.mcp.registry.RemoteMcpNotFoundException;
import io.aria.conductor.execution.workflow.dsl.WorkflowParseException;
import io.aria.conductor.execution.workflow.dsl.WorkflowValidationException;
import io.aria.conductor.execution.workflow.engine.WorkflowNotFoundException;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class WorkflowExceptionHandlerTest {

    private final WorkflowExceptionHandler handler = new WorkflowExceptionHandler();

    @Test
    void mapsNotFoundWorkflowValidationAndConflictErrors() {
        assertThat(handler.notFound(new WorkflowNotFoundException("workflow run", "x"))
                .getStatusCode().value()).isEqualTo(404);
        assertThat(handler.notFound(new ArtifactNotFoundException("a"))
                .getStatusCode().value()).isEqualTo(404);
        assertThat(handler.notFound(new RemoteMcpNotFoundException("s"))
                .getStatusCode().value()).isEqualTo(404);

        var invalid = handler.invalid(new WorkflowValidationException(List.of("bad node")));
        assertThat(invalid.getStatusCode().value()).isEqualTo(400);
        assertThat(invalid.getBody()).containsEntry("error", "INVALID_WORKFLOW");
        assertThat(invalid.getBody().get("details")).isEqualTo(List.of("bad node"));

        assertThat(handler.badRequest(new WorkflowParseException("bad yaml"))
                .getStatusCode().value()).isEqualTo(400);
        assertThat(handler.badRequest(new IllegalArgumentException("nope"))
                .getStatusCode().value()).isEqualTo(400);
        assertThat(handler.badRequest(new ArtifactAccessException("escape"))
                .getStatusCode().value()).isEqualTo(400);

        assertThat(handler.conflict(new IllegalStateException("wrong state"))
                .getStatusCode().value()).isEqualTo(409);
        assertThat(handler.conflict(new RemoteMcpException("down"))
                .getStatusCode().value()).isEqualTo(409);
    }
}
