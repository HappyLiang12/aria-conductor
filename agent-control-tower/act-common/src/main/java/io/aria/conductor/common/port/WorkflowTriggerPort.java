package io.aria.conductor.common.port;

import java.util.Map;

/**
 * Decoupled trigger seam for scheduled jobs that target a workflow: act-aria owns
 * the job scheduler while act-execution owns the workflow engine, so the job
 * service starts a run through this port instead of reaching into the engine.
 */
public interface WorkflowTriggerPort {

    /**
     * Starts a workflow run and returns its id. Implementations may throw when the
     * workflow is missing, its inputs are invalid, or the run cannot be started.
     */
    String triggerWorkflow(String workflowSlug, Map<String, Object> inputs,
                           String triggeredBy, String title);
}
