package io.aria.conductor.execution.workflow.dsl;

/** The YAML document is syntactically invalid or violates the strict declarative schema. */
public class WorkflowParseException extends RuntimeException {

    public WorkflowParseException(String message) {
        super(message);
    }

    public WorkflowParseException(String message, Throwable cause) {
        super(message, cause);
    }
}
