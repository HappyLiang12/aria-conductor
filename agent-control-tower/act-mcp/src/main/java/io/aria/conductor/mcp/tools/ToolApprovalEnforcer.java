package io.aria.conductor.mcp.tools;

import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.RiskTier;
import io.aria.conductor.common.tool.ToolPolicy;
import io.aria.conductor.execution.approval.McpApprovalGate;
import io.aria.conductor.execution.approval.RunApprovalModeReader;
import io.aria.conductor.execution.pipeline.ToolRiskResolver;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * The one enforcement of the unified tool policy on the {@code /mcp} surface:
 * {@code ApprovalMode (ASK | AUTO | FULL)} × {@code RiskTier (READ | WRITE | DESTRUCTIVE)}.
 *
 * <ul>
 *   <li>{@code READ} — execute immediately in every mode.</li>
 *   <li>{@code WRITE} ({@code WRITE_LOCAL} / {@code PUSH}) — execute immediately in
 *       {@code AUTO}/{@code FULL}; in {@code ASK} the call waits on an
 *       {@link McpApprovalGate} decision for exactly this argument document.</li>
 *   <li>{@code DESTRUCTIVE} — execute immediately only in {@code FULL}; in
 *       {@code ASK}/{@code AUTO} the call waits on the gate.</li>
 * </ul>
 *
 * <p>The effective mode is the calling run's recorded mode when the transport
 * carried {@code X-Aria-Run-Id}; a call without a run id falls back to the
 * configurable {@code aria.approvals.default-mode} (default {@code AUTO}). A gate
 * needs a run to attach its approval row to, so a call that would have to wait
 * without one is refused before anything is registered.
 *
 * <p>An unclassified tool ({@link ToolPolicy#GATED}) is still refused: unknown
 * names are never guessed an authority. A tool whose reviewed policy is
 * {@link ToolPolicy#APPROVAL_REQUIRED} is skipped here because it owns its
 * per-call gate (the ask tool's redacted approval document cannot be rebuilt
 * from raw arguments); its own gate stays the only authority path.
 */
@Component
public class ToolApprovalEnforcer {

    /** Default window one policy-raised approval waits for its decision. */
    static final Duration DEFAULT_GATE_TIMEOUT = Duration.ofMinutes(5);

    private final ToolPolicyRegistry policies;
    private final ToolRiskResolver risks;
    private final RunApprovalModeReader runModes;
    private final McpApprovalGate gate;
    private final ApprovalMode defaultMode;
    private final Clock clock;

    @Autowired
    public ToolApprovalEnforcer(ToolPolicyRegistry policies, ToolRiskResolver risks,
                                RunApprovalModeReader runModes, McpApprovalGate gate,
                                @Value("${aria.approvals.default-mode:AUTO}") String defaultMode) {
        this(policies, risks, runModes, gate, parseDefaultMode(defaultMode), Clock.systemUTC());
    }

    /** Test/override seam: explicit fallback mode and clock. */
    public ToolApprovalEnforcer(ToolPolicyRegistry policies, ToolRiskResolver risks,
                                RunApprovalModeReader runModes, McpApprovalGate gate,
                                ApprovalMode defaultMode, Clock clock) {
        this.policies = Objects.requireNonNull(policies, "policies");
        this.risks = Objects.requireNonNull(risks, "risks");
        this.runModes = Objects.requireNonNull(runModes, "runModes");
        this.gate = Objects.requireNonNull(gate, "gate");
        this.defaultMode = Objects.requireNonNull(defaultMode, "defaultMode");
        this.clock = Objects.requireNonNull(clock, "clock");
    }

    /**
     * The mode that governs this call: the run's recorded mode when it has one,
     * otherwise the configured fallback ({@code aria.approvals.default-mode}).
     */
    public ApprovalMode effectiveMode(UUID runId) {
        return runId == null ? defaultMode : runModes.modeOf(runId);
    }

    /**
     * Applies the policy to one tool call with the default gate window.
     *
     * @return the approval ticket when the call was gated and approved, or
     *         {@code null} when the call needed no gate
     * @throws SecurityException when the tool is unclassified, when the gate
     *                           refused/denied/expired the call, or when a gate
     *                           would be required but the call carries no run
     */
    public McpApprovalGate.ApprovalTicket enforce(String toolName, UUID runId, String redactedPayload) {
        return enforce(toolName, runId, redactedPayload, clock.instant().plus(DEFAULT_GATE_TIMEOUT));
    }

    /** Applies the policy to one tool call with an explicit gate deadline. */
    public McpApprovalGate.ApprovalTicket enforce(String toolName, UUID runId, String redactedPayload,
                                                  Instant expiresAt) {
        ToolPolicy policy = policies.policyOf(toolName);
        if (policy == ToolPolicy.GATED) {
            throw new SecurityException("Tool '" + toolName
                    + "' is not classified by the reviewed tool policy; unknown tools stay gated");
        }
        if (policy == ToolPolicy.APPROVAL_REQUIRED) {
            // Self-gating tool (ask_knowledge): its own redacted approval document
            // is the only payload that may reach the gate, so it gates itself.
            return null;
        }
        RiskTier risk = risks.resolve(toolName);
        ApprovalMode mode = effectiveMode(runId);
        boolean gateRequired = switch (risk) {
            case READ -> false;
            case WRITE_LOCAL, PUSH -> mode == ApprovalMode.ASK;
            case DESTRUCTIVE -> mode != ApprovalMode.FULL;
        };
        if (!gateRequired) {
            return null;
        }
        if (runId == null) {
            throw new SecurityException("The '" + toolName + "' call requires operator approval "
                    + "(risk=" + risk + ", approvalMode=" + mode + "), but this MCP call carries no "
                    + "X-Aria-Run-Id header, so no approval gate can be attached to a run; reconnect "
                    + "from the run or set aria.approvals.default-mode=FULL");
        }
        return gate.request(runId, toolName, redactedPayload, expiresAt);
    }

    private static ApprovalMode parseDefaultMode(String raw) {
        if (raw == null || raw.isBlank()) {
            return ApprovalMode.AUTO;
        }
        return ApprovalMode.parse(raw);
    }
}
