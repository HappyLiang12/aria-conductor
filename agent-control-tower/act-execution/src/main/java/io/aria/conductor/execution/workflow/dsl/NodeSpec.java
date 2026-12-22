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
 *
 * <p>{@code mcp_servers} is an optional allowlist for an AGENT node: only the named
 * enabled registered remote MCP servers are forwarded into the agent runtime.
 *
 * <p>{@code orca_agent}, {@code model}, {@code effort} and {@code worktree} are
 * optional per-node Orca routing overrides for an AGENT node. Each one falls back
 * to the agent's own routing configuration when omitted.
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
        Map<String, Object> args,
        List<String> mcpServers,
        String orcaAgent,
        String model,
        String effort,
        String worktree) {

    /** Pre-args constructor kept so existing positional callers and tests compile unchanged. */
    public NodeSpec(String id, NodeKind kind, String title, String agent, String prompt,
                    String tool, String report, GateSpec gate, String subworkflow,
                    ParallelSpec parallel, String next, List<RouteSpec> routes) {
        this(id, kind, title, agent, prompt, tool, report, gate, subworkflow, parallel, next,
                routes, null, null, null, null, null, null);
    }

    /** Pre-mcp_servers constructor kept so existing positional callers and tests compile unchanged. */
    public NodeSpec(String id, NodeKind kind, String title, String agent, String prompt,
                    String tool, String report, GateSpec gate, String subworkflow,
                    ParallelSpec parallel, String next, List<RouteSpec> routes,
                    Map<String, Object> args) {
        this(id, kind, title, agent, prompt, tool, report, gate, subworkflow, parallel, next,
                routes, args, null, null, null, null, null);
    }

    /** Pre-Orca-routing constructor kept so existing positional callers and tests compile unchanged. */
    public NodeSpec(String id, NodeKind kind, String title, String agent, String prompt,
                    String tool, String report, GateSpec gate, String subworkflow,
                    ParallelSpec parallel, String next, List<RouteSpec> routes,
                    Map<String, Object> args, List<String> mcpServers) {
        this(id, kind, title, agent, prompt, tool, report, gate, subworkflow, parallel, next,
                routes, args, mcpServers, null, null, null, null);
    }
}
