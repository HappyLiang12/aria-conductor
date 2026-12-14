package io.aria.conductor.dashboard.workflow;

import io.aria.conductor.execution.artifact.ArtifactAccessException;
import io.aria.conductor.execution.artifact.ArtifactNotFoundException;
import io.aria.conductor.execution.mcp.registry.RemoteMcpException;
import io.aria.conductor.execution.mcp.registry.RemoteMcpNotFoundException;
import io.aria.conductor.execution.workflow.dsl.WorkflowParseException;
import io.aria.conductor.execution.workflow.dsl.WorkflowValidationException;
import io.aria.conductor.execution.workflow.engine.WorkflowNotFoundException;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * HTTP mapping for the workflow/artifact/registry surfaces.
 *
 * <p>Ordered before the application-wide {@code GlobalExceptionHandler}: Spring's
 * resolver returns the first matching advice, and that advice's
 * {@code @ExceptionHandler(Exception.class)} catch-all would otherwise turn a
 * {@link WorkflowParseException} (bad YAML) into a 500 before this scoped mapping is
 * consulted.
 */
@Order(Ordered.HIGHEST_PRECEDENCE)
@RestControllerAdvice(assignableTypes = {
        WorkflowDefinitionController.class,
        WorkflowRunController.class,
        ArtifactController.class,
        RemoteMcpServerController.class,
        DecisionLessonController.class})
public class WorkflowExceptionHandler {

    @ExceptionHandler({WorkflowNotFoundException.class, ArtifactNotFoundException.class,
            RemoteMcpNotFoundException.class})
    public ResponseEntity<Map<String, Object>> notFound(RuntimeException exception) {
        return body(HttpStatus.NOT_FOUND, "NOT_FOUND", exception.getMessage(), null);
    }

    @ExceptionHandler(WorkflowValidationException.class)
    public ResponseEntity<Map<String, Object>> invalid(WorkflowValidationException exception) {
        return body(HttpStatus.BAD_REQUEST, "INVALID_WORKFLOW", exception.getMessage(),
                exception.errors());
    }

    @ExceptionHandler({WorkflowParseException.class, IllegalArgumentException.class,
            ArtifactAccessException.class})
    public ResponseEntity<Map<String, Object>> badRequest(RuntimeException exception) {
        String error = exception instanceof WorkflowParseException
                ? "INVALID_WORKFLOW" : "BAD_REQUEST";
        return body(HttpStatus.BAD_REQUEST, error, exception.getMessage(), null);
    }

    @ExceptionHandler({IllegalStateException.class, RemoteMcpException.class})
    public ResponseEntity<Map<String, Object>> conflict(RuntimeException exception) {
        return body(HttpStatus.CONFLICT, "CONFLICT", exception.getMessage(), null);
    }

    private static ResponseEntity<Map<String, Object>> body(HttpStatus status, String error,
                                                            String message, List<String> details) {
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("error", error);
        payload.put("message", message);
        if (details != null) {
            payload.put("details", details);
        }
        return ResponseEntity.status(status).body(payload);
    }
}
