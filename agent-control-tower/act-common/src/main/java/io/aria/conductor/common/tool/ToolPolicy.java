package io.aria.conductor.common.tool;

/**
 * What authority a tool call requires (spec §6.1, "explicit policy, not naming
 * heuristics"). Moved verbatim from the MCP tool policy registry so the shared
 * tool catalog can carry the reviewed classification.
 *
 * <p>{@link #APPROVAL_REQUIRED} is a registered tool that an operator must approve for
 * every call: it is neither an auto-approved read nor an operator-only bypass. It stays
 * distinct from {@link #GATED}, which marks a name whose authority was never reviewed.
 */
public enum ToolPolicy {
    WORKER_READ,
    WORKER_WRITE,
    OPERATOR_ONLY,
    GATED,
    APPROVAL_REQUIRED
}
