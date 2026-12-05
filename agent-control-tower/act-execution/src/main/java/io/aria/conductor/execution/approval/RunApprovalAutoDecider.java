package io.aria.conductor.execution.approval;

import io.aria.conductor.common.event.ApprovalRequestedEvent;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.execution.repository.ApprovalRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.Executor;

/**
 * Acts on the dashboard run-mode policy (design §5.3): settles a tool permission ask policy-side
 * when the run it belongs to was recorded {@code AUTO} or {@code FULL}. The matrix itself —
 * which modes, risk tiers and human checkpoints count — lives in {@link RunApprovalPolicy}, the
 * same reading the SSE and notification listeners consult to keep a policy-settled ask from ever
 * surfacing as an actionable card.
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
 * every connection. Handing the work to the single-threaded {@code kanbanMirrorExecutor}
 * releases the publisher's connection first (the same hand-off the kanban mirroring listeners
 * use; its queue is unbounded, so submission never blocks a publisher). The body is
 * exception-proof: a rejected submission or a failed settle is logged and the ask stays pending,
 * and there is deliberately no retry loop, which could otherwise double-execute a write.
 */
@Slf4j
@Component
public class RunApprovalAutoDecider {

    private final ApprovalRepository approvals;
    private final RunApprovalPolicy policy;
    private final PermissionCoordinator permissions;
    private final ApprovalGate approvalGate;
    private final Executor settleExecutor;

    @Autowired
    public RunApprovalAutoDecider(ApprovalRepository approvals, RunApprovalPolicy policy,
                                  PermissionCoordinator permissions,
                                  ApprovalGate approvalGate,
                                  @Qualifier("kanbanMirrorExecutor") Executor settleExecutor) {
        this.approvals = approvals;
        this.policy = policy;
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
            Optional<RunApprovalPolicy.Verdict> verdict = policy.evaluate(approval);
            if (verdict.isEmpty()) {
                return;
            }
            String reason = verdict.get().reason();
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
                        approval.getId(), approval.getRunId(), verdict.get().mode().name(),
                        verdict.get().tool());
            }
        } catch (RuntimeException e) {
            log.warn("dashboard approval policy settle failed: approval={} reason={}",
                    approvalId, e.toString());
        }
    }
}
