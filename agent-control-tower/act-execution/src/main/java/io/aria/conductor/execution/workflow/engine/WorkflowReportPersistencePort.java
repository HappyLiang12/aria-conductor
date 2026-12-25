package io.aria.conductor.execution.workflow.engine;

/**
 * Persistence hook for REPORT nodes: turns the rendered HTML into a real Report
 * entity in the dashboard's report store. Defined as a port so {@code act-execution}
 * stays independent of the downstream {@code act-dashboard-api} module.
 */
public interface WorkflowReportPersistencePort {

    /**
     * Persists a generated workflow report and returns its report id, or {@code null}
     * when the deployment did not record one.
     */
    String persistReport(String workflowRunId, String definitionSlug, String nodeId,
                         String title, String html);
}
