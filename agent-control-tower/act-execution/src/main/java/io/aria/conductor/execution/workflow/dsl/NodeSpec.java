package io.aria.conductor.execution.workflow.dsl;

import java.util.List;
import java.util.Map;

/**
 * One declarative workflow node. Which fields are required depends on {@link #kind};
 * {@link WorkflowValidator} enforces that mapping.
 *
 * <p>{@code args} is the interpolated argument document a TOOL or SUBWORKFLOW node
 * receives (and the variable bag a REPORT node renders with). Values may contain
 * {@code {{inputs.*}}} / {@code {{nodes.<id>.output.*}}} placeholders.
 */
public record NodeSpec(
        String id,
        NodeKind kind,
        String title,
        String agent,
        String prompt,
        String tool,
        String report,
        GateSpec gate,
        String subworkflow,
        ParallelSpec parallel,
        String next,
        List<RouteSpec> routes,
        Map<String, Object> args) {

    /** Pre-args constructor kept so existing positional callers and tests compile unchanged. */
    public NodeSpec(String id, NodeKind kind, String title, String agent, String prompt,
                    String tool, String report, GateSpec gate, String subworkflow,
                    ParallelSpec parallel, String next, List<RouteSpec> routes) {
        this(id, kind, title, agent, prompt, tool, report, gate, subworkflow, parallel, next,
                routes, null);
    }
}
