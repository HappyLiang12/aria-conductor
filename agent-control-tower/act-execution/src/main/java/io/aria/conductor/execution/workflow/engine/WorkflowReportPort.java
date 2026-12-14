package io.aria.conductor.execution.workflow.engine;

import java.util.Map;

/**
 * Renderer hook for REPORT nodes that name a report instead of carrying inline HTML.
 * {@code act-execution} ships {@link InlineWorkflowReportPort}; a deployment may
 * replace/add a bean backed by the generative {@code ReportService}.
 */
public interface WorkflowReportPort {

    ReportRender render(String reportName, String title, Map<String, Object> variables);

    record ReportRender(String name, String html, String mimeType) {
    }
}
