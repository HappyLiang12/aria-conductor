package io.aria.conductor.execution.approval;

import io.aria.conductor.common.event.ApprovalExpiredEvent;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.ToolCallStatus;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.execution.repository.ToolCallRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;

/**
 * Approval decisions and run-level cancellation.
 *
 * <p>The run-owned cores wait for a permission answer through the ACP
 * permission coordinator, not through a JVM thread blocked in this class;
 * this gate owns the shared decision bookkeeping (approval row, associated
 * tool call, decided event) and the run-end sweep.
 */
@Slf4j
@Component
public class ApprovalGate {

    private final ApprovalRepository approvalRepository;
    private final ToolCallRepository toolCallRepository;
    private final ApplicationEventPublisher eventPublisher;
    /** Serializes decision creation per run; null in the pre-single-decision test seam. */
    private final DecisionScopeLockRepository decisionScopeLocks;

    @Autowired
    public ApprovalGate(ApprovalRepository approvalRepository,
                        ToolCallRepository toolCallRepository,
                        ApplicationEventPublisher eventPublisher,
                        DecisionScopeLockRepository decisionScopeLocks) {
        this.approvalRepository = approvalRepository;
        this.toolCallRepository = toolCallRepository;
        this.eventPublisher = eventPublisher;
        this.decisionScopeLocks = decisionScopeLocks;
    }

    /** Test seam: no run lock is taken (the pre-single-decision wiring). */
    public ApprovalGate(ApprovalRepository approvalRepository,
                        ToolCallRepository toolCallRepository,
                        ApplicationEventPublisher eventPublisher) {
        this(approvalRepository, toolCallRepository, eventPublisher, null);
    }

    /**
     * Opens one run-scoped human decision, enforcing "at most one open decision
     * per run".
     *
     * <p>The run row is locked first, so two writers cannot both read an empty
     * run and both insert; the loser observes the winner's PENDING row and gets
     * {@link Optional#empty()}. The legacy post-run {@code REVIEW_REQUEST} is not
     * a decision and never blocks the slot.
     *
     * <p>Callers document their own refusal rule: a permission ask is refused
     * (throws upstream), a duplicate clarification is refused and the engine
     * wakes the parked run instead of stranding it behind an ask no surface
     * shows, and a chain final review is simply not opened (the repository
     * insert carries the same run guard).
     *
     * @return the persisted ask, or empty when the run already has an open decision
     */
    @Transactional
    public Optional<Approval> openRunDecision(Approval ask) {
        Objects.requireNonNull(ask, "ask");
        UUID runId = Objects.requireNonNull(ask.getRunId(), "runId");
        if (decisionScopeLocks != null) {
            decisionScopeLocks.lockRun(runId);
        }
        if (!approvalRepository.findOpenDecisionsForRun(runId).isEmpty()) {
            return Optional.empty();
        }
        return Optional.of(approvalRepository.save(ask));
    }

    /** The run's open decision, if any (oldest first). */
    @Transactional(readOnly = true)
    public Optional<Approval> openDecisionForRun(UUID runId) {
        return approvalRepository.findOpenDecisionsForRun(Objects.requireNonNull(runId, "runId"))
                .stream().findFirst();
    }

    /** Every open decision of the run; used by tests and diagnostics, never for counting. */
    @Transactional(readOnly = true)
    public List<Approval> openDecisionsForRun(UUID runId) {
        return approvalRepository.findOpenDecisionsForRun(Objects.requireNonNull(runId, "runId"));
    }

    /**
     * Process an approval decision — updates the entity and publishes the
     * decided event.
     *
     * <p>Operator authority is established by the caller (spec §6.2): the REST
     * boundary resolves the authenticated operator session before it calls here,
     * native permission asks are dispatched through
     * {@link PermissionCoordinator#decide(java.util.UUID, PermissionChoice, io.aria.conductor.common.security.ActorPrincipal)},
     * and the remaining callers are the platform's own sweeps (housekeeping
     * expiry/cancellation) rather than an external request. A decision for a
     * request that is no longer PENDING stays a no-op, preserving the existing
     * idempotent behaviour for repeated delivery. A {@code CLARIFICATION} ask is
     * refused outright (IllegalStateException, HTTP 409 at the REST boundary):
     * its answer lives on the ask row via {@code /approvals/{id}/answer}, and
     * run continuation is finalized via {@code /runs/{id}/finalize}.
     */
    @Transactional
    public void decideApproval(UUID approvalId, boolean approved, String reason) {
        decideApprovalInternal(approvalId, approved, reason, true);
    }

    /**
     * Policy settlement of a legacy gated tool ask (dashboard run-mode decider, design §5.3).
     *
     * <p>Runs in its own transaction ({@code REQUIRES_NEW}) because the caller is an
     * {@code AFTER_COMMIT} listener: the ask's own transaction has committed but its
     * synchronization (and bound EntityManager) is still on the thread, so a {@code REQUIRED}
     * write would join that completed transaction and never commit. Suspending it binds a fresh
     * EntityManager for the decision.
     *
     * @return {@code true} when this call transitioned the row from PENDING to
     *         APPROVED/DENIED, {@code false} when the row was absent or already settled (an
     *         operator decision that won the race) — the caller must not report a settle it did
     *         not perform (M3)
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public boolean decideApprovalAsPolicy(UUID approvalId, boolean approved, String reason) {
        return decideApprovalInternal(approvalId, approved, reason, false);
    }

    /**
     * The single decision body shared by the operator path ({@link #decideApproval}, REQUIRED)
     * and the policy path ({@link #decideApprovalAsPolicy}, REQUIRES_NEW).
     *
     * @return whether this call actually settled a PENDING row
     */
    private boolean decideApprovalInternal(UUID approvalId, boolean approved, String reason,
                                           boolean throwIfMissing) {
        log.info("Processing approval decision: approvalId={}, approved={}", approvalId, approved);

        Approval approval = approvalRepository.findById(approvalId).orElse(null);
        if (approval == null) {
            if (throwIfMissing) {
                throw new IllegalArgumentException("Approval not found: " + approvalId);
            }
            return false;
        }

        // Plan B task 2: CLARIFICATION asks are answered via /approvals/{id}/answer or the run
        // finalize path — the legacy decide flow must never record an approve/deny for them
        // (the controller surfaces this refusal as HTTP 409 on /decide).
        if (approval.getSource() == ApprovalSource.CLARIFICATION) {
            throw new IllegalStateException(
                    "CLARIFICATION asks are answered via /approvals/{id}/answer or finalized via /runs/{id}/finalize");
        }

        if (approval.getStatus() != ApprovalStatus.PENDING) {
            log.warn("Approval {} is already in status {}, ignoring decision", approvalId, approval.getStatus());
            return false;
        }

        approval.setStatus(approved ? ApprovalStatus.APPROVED : ApprovalStatus.DENIED);
        approval.setReason(reason);
        approval.setDecidedAt(Instant.now());
        approvalRepository.save(approval);

        if (approval.getToolCallId() != null) {
            toolCallRepository.findById(approval.getToolCallId()).ifPresent(tc -> {
                tc.setStatus(approved ? ToolCallStatus.EXECUTING : ToolCallStatus.DENIED);
                toolCallRepository.save(tc);
            });
        }

        eventPublisher.publishEvent(new io.aria.conductor.common.event.ApprovalDecidedEvent(
                this, approvalId, approval.getStatus()));
        return true;
    }

    /**
     * Cancel all pending approvals for a given run.
     *
     * <p>Only TOOL_CALL approvals are cancelled: SPEC_REVIEW approvals are created after
     * the BA run has already completed (by {@code SpecReviewCoordinator}) and their
     * lifecycle is governed by the spec-approval flow, not the originating run.
     *
     * <p>R20.5: ACP permission asks are likewise left alone — their lifecycle belongs to
     * {@code AcpPermissionCoordinator.cancelPendingForRun}. CLARIFICATION asks are left
     * alone for the same ownership reason: the run-input lifecycle settles them
     * (the completion sweep, restart adjudication), never this legacy broad sweep.
     *
     * <p>REVIEW_REQUEST asks are display-only post-run prompts (the review card the
     * operator answers after completion); they never block the run and are not
     * cancelled by its end.
     *
     * <p>Each settled ask is an expiry, not a silent lapse: an
     * {@link ApprovalExpiredEvent} is emitted after the row is saved, so the request
     * notification flips and the operator gets an expiry notice. Listeners run
     * synchronously here (this method is non-transactional), and the native-only
     * card-settle listener no-ops for these legacy rows.
     */
    public void cancelAllPendingForRun(UUID runId) {
        approvalRepository.findByRunId(runId).stream()
                .filter(a -> a.getStatus() == ApprovalStatus.PENDING)
                .filter(a -> a.getSource() != ApprovalSource.ACP_PERMISSION)
                .filter(a -> a.getSource() != ApprovalSource.CLARIFICATION)
                .filter(a -> a.getAskType() != Approval.AskType.REVIEW_REQUEST)
                .filter(a -> a.getApprovalType() == null
                        || a.getApprovalType() == Approval.ApprovalType.TOOL_CALL)
                .forEach(a -> {
                    a.setStatus(ApprovalStatus.EXPIRED);
                    a.setReason("Run cancelled");
                    a.setDecidedAt(Instant.now());
                    approvalRepository.save(a);
                    eventPublisher.publishEvent(new ApprovalExpiredEvent(
                            this, a.getId(), a.getRunId(), a.getReason()));
                });
    }
}
