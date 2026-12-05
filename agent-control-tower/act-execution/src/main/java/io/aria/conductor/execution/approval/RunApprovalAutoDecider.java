package io.aria.conductor.execution.approval;

import io.aria.conductor.common.event.ApprovalRequestedEvent;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.RiskTier;
import io.aria.conductor.execution.pipeline.ToolRiskResolver;
import io.aria.conductor.execution.repository.ApprovalRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

import java.util.UUID;
import java.util.concurrent.Executor;

/**
 * The central dashboard run-mode policy (design §5.3): settles a tool permission ask policy-side
 * when the run it belongs to was recorded {@code AUTO} or {@code FULL}.
 *
 * <p>The matrix, applied to {@code Approval.ApprovalType.TOOL_CALL} + {@code AskType.APPROVAL}
 * rows only:
 * <ul>
 *   <li>{@code ASK} or no recorded mode — leave the ask for the operator.</li>
 *   <li>{@code AUTO} — settle only a <em>known</em>, non-destructive tier; a destructive or
 *       unknown tier stays pending (fail-closed).</li>
 *   <li>{@code FULL} — settle every tool permission ask, including destructive,
 *       {@code OPERATOR_ONLY}/identity ({@code PUSH}) and host-file asks the READ_ONLY host
 *       policy would otherwise deny.</li>
 * </ul>
 *
 * <p>Human checkpoints are never answered. The policy owns only tool-call permission rows, so it
 * skips anything whose {@code approvalType} is not {@code TOOL_CALL} (a {@code SPEC_REVIEW} ask
 * is a governance review, not a tool permission, and has {@code askType=APPROVAL} +
 * {@code source=LEGACY_GATE} by default), any ask whose {@code askType} is not {@code APPROVAL}
 * ({@code QUESTION}, {@code REVIEW_REQUEST}, {@code FINAL_REVIEW}), and every
 * {@code CLARIFICATION} row. That guard runs before the mode is even read.
 *
 * <p>Settlement uses the owning authority so every existing status/delivery/event path stays
 * identical to an operator decision: an ACP native permission ask goes through
 * {@link PermissionCoordinator#decideAsPolicy} (a one-use allow, already {@code REQUIRES_NEW}), a
 * legacy gated tool approval through {@link ApprovalGate#decideApprovalAsPolicy} (a
 * {@code REQUIRES_NEW} settle that reports whether it actually moved the row). The recorded
 * reason names the mode and the policy, so the decision is distinguishable from an operator's.
 *
 * <p>The listener body only schedules the work; it never settles on the publisher's thread. An
 * {@code AFTER_COMMIT} listener still runs before Spring releases the publisher's connection, so
 * a {@code REQUIRES_NEW} settle there would ask the pool for a second connection on a thread
 * that already holds one — a burst of concurrent publishers as large as the pool then starves
 * every connection. Handing the work to the bounded {@code kanbanMirrorExecutor} releases the
 * publisher's connection first (the same hand-off the kanban mirroring listeners use). The body
 * is exception-proof: a rejected submission or a failed settle is logged and the ask stays
 * pending, and there is deliberately no retry loop, which could otherwise double-execute a write.
 */
@Slf4j
@Component
public class RunApprovalAutoDecider {

    private final ApprovalRepository approvals;
    private final RunApprovalModeReader modes;
    private final ToolRiskResolver risks;
    private final PermissionCoordinator permissions;
    private final ApprovalGate approvalGate;
    private final Executor settleExecutor;

    @Autowired
    public RunApprovalAutoDecider(ApprovalRepository approvals, RunApprovalModeReader modes,
                                  ToolRiskResolver risks, PermissionCoordinator permissions,
                                  ApprovalGate approvalGate,
                                  @Qualifier("kanbanMirrorExecutor") Executor settleExecutor) {
        this.approvals = approvals;
        this.modes = modes;
        this.risks = risks;
        this.permissions = permissions;
        this.approvalGate = approvalGate;
        this.settleExecutor = settleExecutor;
    }

    /**
     * Schedules the settle off the publisher's thread (see the class comment). The body is
     * exception-proof: neither a rejected submission nor a settle failure may travel back into
     * the event multicaster and silence the listeners registered after this one.
     */
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onRequested(ApprovalRequestedEvent event) {
        UUID approvalId = event.getApprovalId();
        try {
            settleExecutor.execute(() -> settle(approvalId));
        } catch (RuntimeException e) {
            log.warn("dashboard approval policy settle could not be scheduled: approval={} reason={}",
                    approvalId, e.toString());
        }
    }

    /** The settlement matrix; every read and the settle itself are wrapped (M1). */
    private void settle(UUID approvalId) {
        try {
            Approval approval = approvals.findById(approvalId).orElse(null);
            if (approval == null || approval.getStatus() != ApprovalStatus.PENDING) {
                return;
            }
            if (!isToolPermission(approval)) {
                return;
            }
            ApprovalMode mode = modes.modeOf(approval.getRunId());
            if (mode == ApprovalMode.ASK) {
                return;
            }
            String tool = approval.getToolName() == null ? "tool" : approval.getToolName();
            RiskTier risk = risks.knows(tool) ? risks.resolve(tool) : null;
            if (mode == ApprovalMode.AUTO && (risk == null || risk == RiskTier.DESTRUCTIVE)) {
                return;
            }
            String reason = "auto-approved by approvalMode=" + mode.name()
                    + " (policy=dashboard.approval-mode) tool=" + tool;
            boolean settled;
            if (approval.getSource() == ApprovalSource.ACP_PERMISSION) {
                permissions.decideAsPolicy(approval.getId(), PermissionChoice.ALLOW_ONCE, reason);
                // decideAsPolicy throws when the row is not PENDING, so reaching here settled it.
                settled = true;
            } else {
                // REQUIRES_NEW: this runs off an AFTER_COMMIT synchronization. The boolean is
                // false when the row was already settled (an operator won the race) — never log
                // a settle this call did not perform (M3).
                settled = approvalGate.decideApprovalAsPolicy(approval.getId(), true, reason);
            }
            if (settled) {
                log.info("dashboard run-mode policy settled approval={} run={} mode={} tool={}",
                        approval.getId(), approval.getRunId(), mode.name(), tool);
            }
        } catch (RuntimeException e) {
            log.warn("dashboard approval policy settle failed: approval={} reason={}",
                    approvalId, e.toString());
        }
    }

    /**
     * True only for a human tool-permission ask: a tool-call governance row of the APPROVAL kind
     * that is neither a clarification nor another review surface. A SPEC_REVIEW (default
     * {@code askType=APPROVAL} + {@code source=LEGACY_GATE}) is excluded by the approval-type
     * guard even though its ask kind looks like a permission.
     */
    private static boolean isToolPermission(Approval approval) {
        if (approval.getApprovalType() != Approval.ApprovalType.TOOL_CALL) {
            return false;
        }
        return approval.getAskType() == Approval.AskType.APPROVAL
                && approval.getSource() != ApprovalSource.CLARIFICATION;
    }
}
