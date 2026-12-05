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
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * The central dashboard run-mode policy (design §5.3): settles a tool permission ask policy-side
 * when the run it belongs to was recorded {@code AUTO} or {@code FULL}.
 *
 * <p>The matrix, applied to {@code Approval.AskType.APPROVAL} rows only:
 * <ul>
 *   <li>{@code ASK} or no recorded mode — leave the ask for the operator.</li>
 *   <li>{@code AUTO} — settle only a <em>known</em>, non-destructive tier; a destructive or
 *       unknown tier stays pending (fail-closed).</li>
 *   <li>{@code FULL} — settle every tool permission ask, including destructive,
 *       {@code OPERATOR_ONLY}/identity ({@code PUSH}) and host-file asks the READ_ONLY host
 *       policy would otherwise deny.</li>
 * </ul>
 *
 * <p>Human checkpoints are never answered: a {@code CLARIFICATION} (and every non-{@code
 * APPROVAL} ask kind) is skipped before the mode is even read.
 *
 * <p>Settlement uses the owning authority so every existing status/delivery/event path stays
 * identical to an operator decision: an ACP native permission ask goes through
 * {@link PermissionCoordinator#decideAsPolicy} (a one-use allow), a legacy gated tool approval
 * through {@link ApprovalGate#decideApproval}. The recorded reason names the mode and the policy,
 * so the decision is distinguishable from an operator's.
 *
 * <p>The listener runs {@code AFTER_COMMIT}: the ask's own transaction is completed before the
 * settle reads it, and {@code fallbackExecution} covers publishers outside any transaction. A
 * failed settle is caught and logged — the ask stays pending — and there is deliberately no retry
 * loop, which could otherwise double-execute a write.
 */
@Slf4j
@Component
public class RunApprovalAutoDecider {

    private final ApprovalRepository approvals;
    private final RunApprovalModeReader modes;
    private final ToolRiskResolver risks;
    private final PermissionCoordinator permissions;
    private final ApprovalGate approvalGate;

    @Autowired
    public RunApprovalAutoDecider(ApprovalRepository approvals, RunApprovalModeReader modes,
                                  ToolRiskResolver risks, PermissionCoordinator permissions,
                                  ApprovalGate approvalGate) {
        this.approvals = approvals;
        this.modes = modes;
        this.risks = risks;
        this.permissions = permissions;
        this.approvalGate = approvalGate;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onRequested(ApprovalRequestedEvent event) {
        Approval approval = approvals.findById(event.getApprovalId()).orElse(null);
        if (approval == null || approval.getStatus() != ApprovalStatus.PENDING) {
            return;
        }
        if (approval.getAskType() != Approval.AskType.APPROVAL
                || approval.getSource() == ApprovalSource.CLARIFICATION) {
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
        try {
            if (approval.getSource() == ApprovalSource.ACP_PERMISSION) {
                permissions.decideAsPolicy(approval.getId(), PermissionChoice.ALLOW_ONCE, reason);
            } else {
                approvalGate.decideApproval(approval.getId(), true, reason);
            }
            log.info("dashboard run-mode policy settled approval={} run={} mode={} tool={}",
                    approval.getId(), approval.getRunId(), mode.name(), tool);
        } catch (RuntimeException e) {
            log.warn("dashboard approval policy settle failed: approval={} reason={}",
                    approval.getId(), e.toString());
        }
    }
}
