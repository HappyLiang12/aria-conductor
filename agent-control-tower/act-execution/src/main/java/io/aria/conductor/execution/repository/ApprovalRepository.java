package io.aria.conductor.execution.repository;

import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.common.model.ApprovalStatus;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface ApprovalRepository extends JpaRepository<Approval, UUID> {
    List<Approval> findByStatus(ApprovalStatus status);

    /** P6: the state section's pending-approval count, without loading the rows. */
    long countByStatus(ApprovalStatus status);

    /**
     * The single authority for the operator's open decisions: every PENDING human
     * decision — approvals, questions/clarifications and chain-level
     * {@code FINAL_REVIEW}s. The legacy post-run {@code REVIEW_REQUEST} is the one
     * exclusion: it is a display-only board review that blocks nothing (V86
     * expires the pending ones). Every surface that shows "decisions waiting"
     * (REST summary, MCP summary, the Aria live tool, the top bar) reads this.
     */
    @Query("select count(a) from Approval a " +
           "where a.status = io.aria.conductor.common.model.ApprovalStatus.PENDING " +
           "and a.askType <> io.aria.conductor.common.model.Approval.AskType.REVIEW_REQUEST")
    long countPendingDecisions();

    /** PENDING rows of one ask kind; zero after V86 for the legacy {@code REVIEW_REQUEST}. */
    long countByStatusAndAskType(ApprovalStatus status, Approval.AskType askType);

    List<Approval> findByRunId(UUID runId);
    List<Approval> findByStatusAndExpiresAtBefore(ApprovalStatus status, Instant expiresAtBefore);
    List<Approval> findByStatusAndApprovalType(ApprovalStatus status, Approval.ApprovalType type);

    /** Source-scoped scan: the ACP startup recovery walks only {@code ACP_PERMISSION} rows. */
    List<Approval> findByStatusAndSource(ApprovalStatus status, ApprovalSource source);

    /**
     * Atomic PENDING → EXPIRED transition for the ACP expiry path: only the caller whose
     * conditional update matches proceeds to deliver the cancel, so a decision that landed
     * first can never be rewritten (returns 0 for it). Single-statement bulk update, no
     * entity load; callers must be @Transactional and results bypass the persistence context.
     */
    @Modifying
    @Query("update Approval a set a.status = io.aria.conductor.common.model.ApprovalStatus.EXPIRED, " +
           "a.reason = :reason, a.decidedAt = :now " +
           "where a.id = :id and a.status = io.aria.conductor.common.model.ApprovalStatus.PENDING")
    int expirePendingById(@Param("id") UUID id, @Param("reason") String reason, @Param("now") Instant now);

    /**
     * Atomic PENDING → decided transition for the ACP decision path (C3): only the caller whose
     * conditional update matches wins, so a decision, the expiry sweep and the run-end sweep can
     * never both apply (the losers read 0). The deadline is checked server-side in the same
     * statement, so a decision landing after expiry loses even when its own clock pre-check
     * passed. Single-statement bulk update, no entity load; callers must be @Transactional and
     * results bypass the persistence context. {@code clearAutomatically} because the loser
     * re-reads the row to classify its rejection: without it, a caller with an ambient
     * persistence context (open-in-view) would be handed its own stale PENDING instance.
     */
    @Modifying(clearAutomatically = true)
    @Query("update Approval a set a.status = :status, a.reason = :reason, a.decidedAt = :now " +
           "where a.id = :id and a.status = io.aria.conductor.common.model.ApprovalStatus.PENDING " +
           "and (a.expiresAt is null or a.expiresAt >= :now)")
    int decidePendingById(@Param("id") UUID id,
                          @Param("status") ApprovalStatus status,
                          @Param("reason") String reason,
                          @Param("now") Instant now);

    /** Run-end sweep: the PENDING ACP asks of one run, by approval row (R23). */
    List<Approval> findByRunIdAndStatusAndSource(UUID runId, ApprovalStatus status, ApprovalSource source);

    /** HITL ask surface: asks linked to a kanban card. */
    List<Approval> findByKanbanItemId(String kanbanItemId);

    /** The open (PENDING) human decision, if any: at most one per chain. */
    Optional<Approval> findByWorkflowChainIdAndStatusAndAskType(
            UUID workflowChainId, ApprovalStatus status, Approval.AskType askType);

    /**
     * The run's open human decisions, oldest first. A run has at most one
     * (single decision model): ask creation goes through
     * {@link io.aria.conductor.execution.approval.ApprovalGate#openRunDecision},
     * which refuses a second. The legacy post-run {@code REVIEW_REQUEST} is a
     * board review, not a decision, and is not counted.
     */
    @Query("select a from Approval a " +
           "where a.runId = :runId " +
           "and a.status = io.aria.conductor.common.model.ApprovalStatus.PENDING " +
           "and a.askType <> io.aria.conductor.common.model.Approval.AskType.REVIEW_REQUEST " +
           "order by a.requestedAt, a.id")
    List<Approval> findOpenDecisionsForRun(@Param("runId") UUID runId);

    /**
     * The one-final-review-per-chain write (single decision model). Insert-if-absent
     * in a single statement: a duplicate publish, a retried completion event or a
     * concurrent publisher inserts no second row and reads 0. The V85 partial
     * unique index is the database-level backstop for an interleaving this
     * statement still loses.
     *
     * <p>Callers must be @Transactional; the statement bypasses the persistence
     * context (nothing is loaded or flushed).
     *
     * <p>The same run guard is part of this statement: a completed run that still
     * owns an open decision (a question, another review) does not also get a
     * final review, so no run ever holds two PENDING decisions.
     *
     * @return 1 when the decision was opened, 0 when the chain already had one
     */
    @Modifying
    @Query(value = "insert into approvals (id, run_id, status, reason, requested_at, approval_type, ask_type, "
            + "source, content, context_md, workflow_chain_id) "
            + "select :id, :runId, 'PENDING', :reason, :now, 'TOOL_CALL', 'FINAL_REVIEW', 'LEGACY_GATE', "
            + ":content, :contextMd, :chainId "
            + "where not exists (select 1 from approvals a where a.workflow_chain_id = :chainId "
            + "and a.status = 'PENDING' and a.ask_type = 'FINAL_REVIEW') "
            // At most one open decision per run: the completed run's own open
            // decision (a question, or another review) wins over a second one.
            + "and not exists (select 1 from approvals b where b.run_id = :runId "
            + "and b.status = 'PENDING' and b.ask_type <> 'REVIEW_REQUEST')",
            nativeQuery = true)
    int insertFinalReviewIfAbsent(@Param("id") UUID id,
                                  @Param("runId") UUID runId,
                                  @Param("chainId") UUID chainId,
                                  @Param("content") String content,
                                  @Param("contextMd") String contextMd,
                                  @Param("reason") String reason,
                                  @Param("now") Instant now);

    List<Approval> findByStatusAndKanbanItemId(ApprovalStatus status, String kanbanItemId);

    @Query("select a.kanbanItemId, count(a) from Approval a " +
           "where a.status = io.aria.conductor.common.model.ApprovalStatus.PENDING " +
           "and a.kanbanItemId in :ids group by a.kanbanItemId")
    List<Object[]> countPendingByKanbanItemIds(@Param("ids") Collection<String> ids);

    /**
     * Review-card sweep: a card leaving REVIEW supersedes its display-only post-run
     * asks. Single-statement PENDING → EXPIRED scoped to the given ask type, so an
     * ACP permission ask (owned by the permission coordinator) is never touched.
     */
    @Modifying
    @Query("update Approval a set a.status = io.aria.conductor.common.model.ApprovalStatus.EXPIRED, " +
           "a.reason = :reason, a.decidedAt = :now " +
           "where a.kanbanItemId = :itemId and a.status = io.aria.conductor.common.model.ApprovalStatus.PENDING " +
           "and a.askType = :askType " +
           "and a.source = io.aria.conductor.common.model.ApprovalSource.LEGACY_GATE")
    int expirePendingAsksByKanbanItemId(@Param("itemId") String itemId,
                                        @Param("askType") Approval.AskType askType,
                                        @Param("reason") String reason,
                                        @Param("now") Instant now);

    /** Bulk deny of a card's PENDING asks (work cancelled): single-statement
     *  bulk update, no entity load; callers must be @Transactional and results
     *  bypass the persistence context. Only {@code LEGACY_GATE} rows are swept:
     *  rows with {@code source = ACP_PERMISSION} are owned by
     *  {@code AcpPermissionCoordinator} ({@code cancelPendingForRun} / the run-end
     *  listener) and must never be mutated by a legacy card sweep — a card
     *  transition would otherwise diverge an ask from its companion with no delivery. */
    @Modifying
    @Query("update Approval a set a.status = io.aria.conductor.common.model.ApprovalStatus.DENIED, " +
           "a.reason = :reason, a.decidedAt = :now " +
           "where a.kanbanItemId = :itemId and a.status = io.aria.conductor.common.model.ApprovalStatus.PENDING " +
           "and a.source = io.aria.conductor.common.model.ApprovalSource.LEGACY_GATE")
    int denyPendingByKanbanItemId(@Param("itemId") String itemId,
                                  @Param("reason") String reason,
                                  @Param("now") Instant now);

    /** Bulk approve of a card's PENDING review asks (the operator accepted the
     *  work): single-statement bulk update, no entity load; callers must be
     *  @Transactional and results bypass the persistence context. Only
     *  {@code LEGACY_GATE} rows are swept: rows with {@code source = ACP_PERMISSION}
     *  are owned by the ACP permission coordinator and must never be decided by
     *  a legacy card sweep. */
    @Modifying
    @Query("update Approval a set a.status = io.aria.conductor.common.model.ApprovalStatus.APPROVED, " +
           "a.reason = :reason, a.decidedAt = :now " +
           "where a.kanbanItemId = :itemId and a.status = io.aria.conductor.common.model.ApprovalStatus.PENDING " +
           "and a.source = io.aria.conductor.common.model.ApprovalSource.LEGACY_GATE")
    int approvePendingByKanbanItemId(@Param("itemId") String itemId,
                                     @Param("reason") String reason,
                                     @Param("now") Instant now);

    /** Review-card mirror: writes only the column the mirror owns, guarded on it
     *  still being null, so a mirror that read the approval while it was PENDING
     *  and commits after an operator decision can never rewrite the decision
     *  (nor anything else) from its stale snapshot. Single-statement bulk update,
     *  no entity load; callers must be @Transactional and results bypass the
     *  persistence context. Returns the number of rows linked (0 or 1): 0 when
     *  another writer won the link or the approval is already linked. */
    @Modifying
    @Query("update Approval a set a.kanbanItemId = :kanbanItemId " +
           "where a.id = :id and a.kanbanItemId is null")
    int linkKanbanItemIdIfAbsent(@Param("id") UUID id, @Param("kanbanItemId") String kanbanItemId);

    /** Housekeeping S1: single-statement bulk delete (set-based, no entity load). */
    @Modifying
    @Query("DELETE FROM Approval a WHERE a.runId IN :ids")
    int deleteByRunIdInBulk(@Param("ids") List<UUID> ids);
}