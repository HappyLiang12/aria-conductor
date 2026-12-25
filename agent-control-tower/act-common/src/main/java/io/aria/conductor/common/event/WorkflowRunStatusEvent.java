package io.aria.conductor.common.event;

import lombok.Getter;
import org.springframework.context.ApplicationEvent;

/**
 * Published whenever a workflow run transitions to a lifecycle status the dashboard
 * surfaces live (RUNNING, WAITING_DECISION, COMPLETED, FAILED, CANCELLED).
 */
@Getter
public class WorkflowRunStatusEvent extends ApplicationEvent {

    private final String runId;
    private final String definitionSlug;
    private final String status;
    private final String previousStatus;
    private final String errorMessage;

    public WorkflowRunStatusEvent(Object source, String runId, String definitionSlug,
                                  String status, String previousStatus, String errorMessage) {
        super(source);
        this.runId = runId;
        this.definitionSlug = definitionSlug;
        this.status = status;
        this.previousStatus = previousStatus;
        this.errorMessage = errorMessage;
    }

    public WorkflowRunStatusEvent(Object source, String runId, String definitionSlug, String status) {
        this(source, runId, definitionSlug, status, null, null);
    }
}
