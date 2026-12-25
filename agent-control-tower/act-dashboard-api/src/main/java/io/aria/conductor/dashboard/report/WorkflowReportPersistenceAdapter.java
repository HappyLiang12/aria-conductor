package io.aria.conductor.dashboard.report;

import io.aria.conductor.execution.workflow.engine.WorkflowReportPersistencePort;
import org.springframework.stereotype.Component;

/**
 * Adapts the workflow engine's report persistence port to the dashboard report
 * store so a REPORT node appears in {@code GET /api/v1/reports} immediately.
 */
@Component
public class WorkflowReportPersistenceAdapter implements WorkflowReportPersistencePort {

    private final ReportService reportService;

    public WorkflowReportPersistenceAdapter(ReportService reportService) {
        this.reportService = reportService;
    }

    @Override
    public String persistReport(String workflowRunId, String definitionSlug, String nodeId,
                                String title, String html) {
        ReportArtifact artifact = reportService.capture(
                title == null || title.isBlank() ? nodeId : title,
                definitionSlug,
                html,
                workflowRunId);
        return artifact.getId();
    }
}
