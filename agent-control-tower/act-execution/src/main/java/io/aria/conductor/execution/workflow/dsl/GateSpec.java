package io.aria.conductor.execution.workflow.dsl;

import java.util.List;

/**
 * Gate payload. {@code options} are the SELECT_OPTION choices; {@code fields} are the
 * INPUT_FORM parameters. APPROVE_REJECT needs neither.
 *
 * <p>The optional decision-card fields ({@code title}, {@code riskTier},
 * {@code summaryMarkdown}, {@code links}, {@code metrics}, the action labels and their
 * effects) are purely presentational: a gate that omits all of them keeps the legacy
 * markdown-only decision card.
 */
public record GateSpec(
        GateMode mode,
        List<String> options,
        List<InputParamSpec> fields,
        String title,
        String riskTier,
        String summaryMarkdown,
        List<GateLink> links,
        List<GateMetric> metrics,
        String approveLabel,
        String rejectLabel,
        String approveEffect,
        String rejectEffect) {

    /** Pre-structured constructor kept so existing positional callers and tests compile unchanged. */
    public GateSpec(GateMode mode, List<String> options, List<InputParamSpec> fields) {
        this(mode, options, fields, null, null, null, null, null, null, null, null, null);
    }
}
