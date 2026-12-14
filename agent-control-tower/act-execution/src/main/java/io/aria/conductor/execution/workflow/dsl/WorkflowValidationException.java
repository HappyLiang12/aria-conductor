package io.aria.conductor.execution.workflow.dsl;

import java.util.List;

/** One or more structural problems in a parsed workflow spec. All problems are reported. */
public class WorkflowValidationException extends RuntimeException {

    private final List<String> errors;

    public WorkflowValidationException(List<String> errors) {
        super("workflow validation failed: " + String.join("; ", errors));
        this.errors = List.copyOf(errors);
    }

    public List<String> errors() {
        return errors;
    }
}
