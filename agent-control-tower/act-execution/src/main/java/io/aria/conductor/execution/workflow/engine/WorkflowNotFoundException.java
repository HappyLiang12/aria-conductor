package io.aria.conductor.execution.workflow.engine;

/** The requested workflow definition or run does not exist. */
public class WorkflowNotFoundException extends RuntimeException {

    public WorkflowNotFoundException(String what, String id) {
        super(what + " not found: " + id);
    }
}
