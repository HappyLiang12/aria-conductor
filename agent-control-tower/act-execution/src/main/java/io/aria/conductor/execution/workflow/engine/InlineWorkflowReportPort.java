package io.aria.conductor.execution.workflow.engine;

import org.springframework.stereotype.Component;

import java.util.Map;

/**
 * Default REPORT renderer: a small, deterministic HTML document built from the report
 * name, title and the interpolated variable bag. No LLM, no I/O — a REPORT node always
 * produces its artifact.
 */
@Component
public class InlineWorkflowReportPort implements WorkflowReportPort {

    @Override
    public ReportRender render(String reportName, String title, Map<String, Object> variables) {
        String name = reportName == null || reportName.isBlank() ? "report" : reportName;
        StringBuilder body = new StringBuilder();
        body.append("<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>")
                .append(escape(title == null || title.isBlank() ? name : title))
                .append("</title></head><body><h1>")
                .append(escape(name))
                .append("</h1>");
        if (variables != null && !variables.isEmpty()) {
            body.append("<dl>");
            for (Map.Entry<String, Object> entry : variables.entrySet()) {
                body.append("<dt>").append(escape(entry.getKey())).append("</dt><dd>")
                        .append(escape(String.valueOf(entry.getValue())))
                        .append("</dd>");
            }
            body.append("</dl>");
        }
        body.append("</body></html>");
        return new ReportRender(name, body.toString(), "text/html");
    }

    private static String escape(String value) {
        return value.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;")
                .replace("'", "&#39;");
    }
}
