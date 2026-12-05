package io.aria.conductor.execution.approval;

import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.RiskTier;
import io.aria.conductor.execution.pipeline.ToolRiskResolver;
import org.springframework.stereotype.Component;

import java.util.Optional;

/**
 * The one reading of the dashboard run-mode policy (design §5.3). Everything that has to know
 * "will the run's recorded mode answer this ask without the operator?" — the settle decider that
 * acts on it, and the SSE/notification listeners that must not surface a decision surface the
 * policy is already answering — asks this class instead of re-deriving the matrix.
 *
 * <p>The matrix, applied to {@code Approval.ApprovalType.TOOL_CALL} + {@code AskType.APPROVAL}
 * rows only:
 * <ul>
 *   <li>{@code ASK} or no recorded mode — leave the ask for the operator.</li>
 *   <li>{@code AUTO} — answer only a <em>known</em>, non-destructive tier; a destructive or
 *       unknown tier stays pending (fail-closed).</li>
 *   <li>{@code FULL} — answer every tool permission ask, including destructive,
 *       {@code OPERATOR_ONLY}/identity ({@code PUSH}) and host-file asks the READ_ONLY host
 *       policy would otherwise deny.</li>
 * </ul>
 *
 * <p>Human checkpoints are never answered: only a {@code TOOL_CALL} row with
 * {@code askType=APPROVAL} that is not a {@code CLARIFICATION} qualifies. That guard runs before
 * the mode is even read, so a {@code SPEC_REVIEW} (default {@code askType=APPROVAL} +
 * {@code source=LEGACY_GATE}) or a {@code QUESTION}/{@code REVIEW_REQUEST}/{@code FINAL_REVIEW}
 * ask always reaches the operator.
 *
 * <p>Only a {@code PENDING} row has a verdict: a row that is already settled has nothing left to
 * answer, and it must not reopen a card or a notification either.
 */
@Component
public class RunApprovalPolicy {

    private final RunApprovalModeReader modes;
    private final ToolRiskResolver risks;

    public RunApprovalPolicy(RunApprovalModeReader modes, ToolRiskResolver risks) {
        this.modes = modes;
        this.risks = risks;
    }

    /**
     * The verdict for one persisted ask, or empty when the ask must stay with the operator (ASK,
     * a human checkpoint, a clarification, an AUTO destructive/unknown tier, or a row that is no
     * longer pending).
     */
    public Optional<Verdict> evaluate(Approval approval) {
        if (approval == null || approval.getStatus() != ApprovalStatus.PENDING) {
            return Optional.empty();
        }
        if (!isToolPermission(approval)) {
            return Optional.empty();
        }
        ApprovalMode mode = modes.modeOf(approval.getRunId());
        // A reader seam answers null for "no recorded mode"; the fail-closed meaning is ASK.
        if (mode == null || mode == ApprovalMode.ASK) {
            return Optional.empty();
        }
        String tool = toolOf(approval);
        RiskTier risk = risks.knows(tool) ? risks.resolve(tool) : null;
        if (mode == ApprovalMode.AUTO && (risk == null || risk == RiskTier.DESTRUCTIVE)) {
            return Optional.empty();
        }
        return Optional.of(new Verdict(mode, tool, risk));
    }

    /** True when the recorded run mode settles this ask, so no card or notification may open. */
    public boolean settlesPolicySide(Approval approval) {
        return evaluate(approval).isPresent();
    }

    /** True only for a human tool-permission ask, as opposed to a checkpoint or a review surface. */
    private static boolean isToolPermission(Approval approval) {
        if (approval.getApprovalType() != Approval.ApprovalType.TOOL_CALL) {
            return false;
        }
        return approval.getAskType() == Approval.AskType.APPROVAL
                && approval.getSource() != ApprovalSource.CLARIFICATION;
    }

    /** The governed tool name the verdict and its audit reason name; never blank. */
    private static String toolOf(Approval approval) {
        return approval.getToolName() == null ? "tool" : approval.getToolName();
    }

    /**
     * What the policy will do with one ask. {@link #reason()} is the recorded decision reason
     * (design §5.5): it names the mode and the policy, so a policy decision is always
     * distinguishable from an operator's.
     */
    public record Verdict(ApprovalMode mode, String tool, RiskTier risk) {

        public String reason() {
            return "auto-approved by approvalMode=" + mode.name()
                    + " (policy=dashboard.approval-mode) tool=" + tool;
        }
    }
}
