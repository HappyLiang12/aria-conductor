package io.aria.conductor.execution.workflow.engine;

import io.aria.conductor.common.port.WorkflowTriggerPort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.util.Map;

/**
 * Starts scheduled-job workflow runs. A separate transaction keeps a failed trigger
 * from marking the caller's job-fire transaction rollback-only, so the job service
 * can record an error notification after catching the failure.
 */
@Service
public class WorkflowTriggerAdapter implements WorkflowTriggerPort {

    private final WorkflowExecutionService workflowExecutionService;

    public WorkflowTriggerAdapter(WorkflowExecutionService workflowExecutionService) {
        this.workflowExecutionService = workflowExecutionService;
    }

    @Override
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public String triggerWorkflow(String workflowSlug, Map<String, Object> inputs,
                                  String triggeredBy, String title) {
        return workflowExecutionService.startRun(workflowSlug, inputs, triggeredBy, title).getId();
    }
}
