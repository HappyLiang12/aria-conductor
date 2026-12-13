package io.aria.conductor.mcp.tools;

import io.aria.conductor.common.tool.ToolDescriptor;
import io.aria.conductor.common.tool.ToolPolicy;
import io.aria.conductor.mcp.catalog.ToolCatalog;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.util.Objects;
import java.util.Set;

/**
 * The reviewed tool policy of the platform MCP surface (spec §6, "explicit
 * policy, not naming heuristics"). Every tool the embedded MCP endpoint
 * registers is classified explicitly in {@link ToolCatalog}; names starting
 * with {@code list_}, {@code get_} or {@code query_} are evidence of nothing,
 * and an unclassified tool is GATED — never automatically allowed.
 *
 * <ul>
 *   <li>{@code WORKER_READ} — no mutation; executes immediately in every
 *       approval mode.</li>
 *   <li>{@code WORKER_WRITE} — a side-effecting call; executes immediately in
 *       {@code AUTO}/{@code FULL} and waits on the approval gate in
 *       {@code ASK}.</li>
 *   <li>{@code OPERATOR_ONLY} — historically the operator credential's sole
 *       class. Phase 1 removes human authentication, so these tools are
 *       governed by their risk tier like every other tool
 *       ({@code ToolRiskResolver} maps them to {@code DESTRUCTIVE}); nothing
 *       refuses a {@code /mcp} caller merely for holding this class.</li>
 *   <li>{@code GATED} — unclassified: the answer for every tool name that is not
 *       in the reviewed map. It is still refused: unknown tools are never
 *       guessed an authority.</li>
 *   <li>{@code APPROVAL_REQUIRED} — a reviewed tool that owns a per-call
 *       approval gate (the ask tool). It is neither an auto-approved read nor a
 *       bypass: the tool's own gate makes the per-call decision.</li>
 * </ul>
 */
@Component
public class ToolPolicyRegistry {

    private final ToolCatalog catalog;

    /** Test convenience: the catalog is stateless, so a fresh instance is equivalent. */
    ToolPolicyRegistry() {
        this(new ToolCatalog());
    }

    @Autowired
    public ToolPolicyRegistry(ToolCatalog catalog) {
        this.catalog = Objects.requireNonNull(catalog, "catalog");
    }

    /** The reviewed classification; an unknown name is GATED, never guessed. */
    public ToolPolicy policyOf(String toolName) {
        return catalog.find(toolName).map(ToolDescriptor::policy).orElse(ToolPolicy.GATED);
    }

    /** True only for an explicitly classified read-only tool. */
    public boolean isAutomaticallyAllowed(String toolName) {
        return policyOf(toolName) == ToolPolicy.WORKER_READ;
    }

    /** True only for a tool that owns its own per-call approval gate. */
    public boolean isApprovalRequired(String toolName) {
        return policyOf(toolName) == ToolPolicy.APPROVAL_REQUIRED;
    }

    /**
     * Refuses an unclassified tool name. The authority decision itself belongs to
     * the unified policy ({@link ToolApprovalEnforcer}), not to this registry.
     *
     * @throws SecurityException for every GATED (unclassified) name
     */
    public void requireClassified(String toolName) {
        if (policyOf(toolName) == ToolPolicy.GATED) {
            throw new SecurityException("Tool '" + toolName
                    + "' is not classified by the reviewed tool policy; unknown tools stay gated");
        }
    }

    /** The exact set of registered tool names (coverage guard for tests). */
    public Set<String> classifiedToolNames() {
        return catalog.names();
    }
}
