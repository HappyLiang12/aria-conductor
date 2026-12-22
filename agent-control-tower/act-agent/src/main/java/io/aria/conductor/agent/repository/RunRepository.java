package io.aria.conductor.agent.repository;

import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface RunRepository extends JpaRepository<Run, UUID> {
    List<Run> findByAgentId(UUID agentId);
    List<Run> findByStatus(RunStatus status);
    List<Run> findByStatusIn(List<RunStatus> statuses);
    List<Run> findByAgentIdAndStatus(UUID agentId, RunStatus status);
    long countByStatus(RunStatus status);

    /** Per-agent token sum and run count since a boundary, grouped by agent. */
    @Query("SELECT r.agentId, COALESCE(SUM(r.totalTokensUsed), 0), COUNT(r) FROM Run r "
            + "WHERE r.createdAt >= :since GROUP BY r.agentId")
    List<Object[]> aggregateTokensByAgentSince(@Param("since") Instant since);
    List<Run> findByConversationIdOrderByCreatedAtAsc(String conversationId);

    /**
     * The conversation switcher's aggregate: one row per conversation id with its
     * newest run time and run count, newest conversation first. A null or blank
     * conversation id is not a conversation and is excluded in the query.
     */
    @Query("SELECT r.conversationId AS conversationId, MAX(r.createdAt) AS lastMessageAt, COUNT(r) AS runCount "
            + "FROM Run r WHERE r.conversationId IS NOT NULL AND TRIM(r.conversationId) <> '' "
            + "GROUP BY r.conversationId ORDER BY MAX(r.createdAt) DESC, r.conversationId ASC")
    List<ConversationAggregate> findConversationAggregates(Pageable pageable);

    interface ConversationAggregate {
        String getConversationId();
        Instant getLastMessageAt();
        long getRunCount();
    }

    /** Bulk first-seed lookup for the aggregates above; avoids one query per conversation. */
    List<Run> findByConversationIdInOrderByCreatedAtAsc(List<String> conversationIds);

    /**
     * P6: the bounded conversation-history load. The last 20 runs of a conversation,
     * newest first, are selected by the database — no full-table read followed by a
     * {@code subList}. A conversation with no runs yields an empty list.
     */
    List<Run> findTop20ByConversationIdOrderByCreatedAtDesc(String conversationId);

    List<Run> findByDispatchedByRunId(UUID dispatchedByRunId);

    /**
     * The newest conversation ids an agent has run in, newest first, selected by the
     * database. Only the {@code conversation_id} column is read: a full-entity scan
     * would load every run's {@code prompt_seed}/{@code final_output} text just to
     * pick a maximum. Scoped to one agent so a caller can never adopt a foreign run's
     * conversation.
     */
    @Query("SELECT r.conversationId FROM Run r WHERE r.agentId = :agentId"
            + " AND r.conversationId IS NOT NULL AND r.conversationId <> ''"
            + " ORDER BY r.createdAt DESC")
    List<String> findLatestConversationIds(@Param("agentId") UUID agentId, Pageable pageable);

    /**
     * The run's committed status and output, read straight from the database.
     * Deliberately a projection: {@code findById} serves the persistence-context
     * instance (Open Session In View binds it to the HTTP request), so a watcher
     * polling for another transaction's terminal state would keep seeing its own
     * stale snapshot. This query always issues its SELECT.
     */
    @Query("SELECT r.status AS status, r.finalOutput AS finalOutput FROM Run r WHERE r.id = :id")
    Optional<RunStateView> findStateById(@Param("id") UUID id);

    interface RunStateView {
        RunStatus getStatus();
        String getFinalOutput();
    }

    /**
     * Single-statement status write that refuses to touch a terminal run. A read-then-
     * save would let a cancel commit between the read and the save, and the stale save
     * would resurrect the run; the condition is evaluated by the database atomically.
     * Returns the number of rows updated (0 = the run is terminal or missing).
     */
    @Modifying(clearAutomatically = true)
    @Transactional
    @Query("UPDATE Run r SET r.status = :status, r.updatedAt = :updatedAt "
            + "WHERE r.id = :id AND r.status NOT IN :terminal")
    int updateStatusUnlessTerminal(@Param("id") UUID id,
                                   @Param("status") RunStatus status,
                                   @Param("updatedAt") Instant updatedAt,
                                   @Param("terminal") List<RunStatus> terminal);

    /**
     * The one terminal CANCELLED write for a run (#111 fix round 1). The cancelable
     * set is evaluated by the database against the row's committed status, so a run
     * that finalized (COMPLETED/FAILED/CANCELLED) between the caller's read and this
     * update can never be overwritten with CANCELLED -- and a concurrent cancel can
     * never publish a second completion event. {@code completedAt} is set by this
     * single statement; there is no read-then-save path left.
     * <p>
     * The caller passes every status whose recorded transition allows CANCELLED
     * ({@code RunService.cancelableStatuses()}); ABORTED is included deliberately
     * because a task-level abort is still cancelable.
     *
     * @return 1 when this caller won the terminal transition, 0 when the run is
     *         already terminal or missing (nothing was written)
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Transactional
    @Query("UPDATE Run r SET r.status = :cancelled, r.completedAt = :completedAt, r.updatedAt = :updatedAt "
            + "WHERE r.id = :id AND r.status IN :cancelable")
    int cancelIfCancelable(@Param("id") UUID id,
                           @Param("cancelled") RunStatus cancelled,
                           @Param("completedAt") Instant completedAt,
                           @Param("updatedAt") Instant updatedAt,
                           @Param("cancelable") List<RunStatus> cancelable);

    /**
     * The one terminal completion write for a run (#111 fix round 1, I1). The
     * terminal set is evaluated inside the UPDATE, so exactly one writer -- the
     * engine's completion or a cancel -- owns the terminal transition and its
     * {@code RunCompletedEvent}. Null final/error values preserve the existing row
     * value, matching the old conditional entity mutations.
     *
     * @return 1 when this caller won the terminal transition, 0 when the run is
     *         already terminal or missing (nothing was written)
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Transactional
    @Query("UPDATE Run r SET r.status = :status, r.iterationCount = :iterationCount, "
            // F9: a zero the engine carries means "it observed none", not "overwrite
            // the provider usage the bridge already recorded". A positive engine total
            // still wins; an observed provider total survives an engine zero.
            + "r.totalTokensUsed = CASE WHEN :totalTokensUsed > 0 THEN :totalTokensUsed "
            + "ELSE r.totalTokensUsed END, r.completedAt = :completedAt, "
            + "r.finalOutput = COALESCE(:finalOutput, r.finalOutput), "
            + "r.errorMessage = COALESCE(:errorMessage, r.errorMessage), "
            + "r.errorCode = COALESCE(:errorCode, r.errorCode), "
            + "r.errorSurface = COALESCE(:errorSurface, r.errorSurface), "
            + "r.updatedAt = :updatedAt "
            + "WHERE r.id = :id AND r.status NOT IN :terminal")
    int completeIfNotTerminal(@Param("id") UUID id,
                              @Param("status") RunStatus status,
                              @Param("iterationCount") int iterationCount,
                              @Param("totalTokensUsed") long totalTokensUsed,
                              @Param("completedAt") Instant completedAt,
                              @Param("finalOutput") String finalOutput,
                              @Param("errorMessage") String errorMessage,
                              @Param("errorCode") String errorCode,
                              @Param("errorSurface") String errorSurface,
                              @Param("updatedAt") Instant updatedAt,
                              @Param("terminal") List<RunStatus> terminal);

    /**
     * F9: writes provider usage without touching lifecycle state. A load-and-save of
     * the whole entity would flush {@code status}/{@code completedAt} too, so an
     * operator cancel committing between the read and the flush could be reverted
     * to RUNNING; this single statement only writes the usage columns, and only
     * while the run is still non-terminal.
     *
     * @return 1 when the usage was written, 0 when the run is already terminal or
     *         missing (late usage is dropped, never resurrected)
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Transactional
    @Query("UPDATE Run r SET r.inputTokens = COALESCE(:inputTokens, r.inputTokens), "
            + "r.outputTokens = COALESCE(:outputTokens, r.outputTokens), "
            + "r.totalTokensUsed = :totalTokens, r.updatedAt = :updatedAt "
            + "WHERE r.id = :id AND r.status NOT IN :terminal")
    int updateUsageIfNotTerminal(@Param("id") UUID id,
                                 @Param("inputTokens") Long inputTokens,
                                 @Param("outputTokens") Long outputTokens,
                                 @Param("totalTokens") long totalTokens,
                                 @Param("updatedAt") Instant updatedAt,
                                 @Param("terminal") List<RunStatus> terminal);

    /**
     * Persists the Orca runtime session/terminal handle when a native turn launches.
     * A single-column write avoids clobbering lifecycle columns written concurrently by
     * the run coordinator.
     */
    @Modifying(clearAutomatically = true)
    @Transactional
    @Query("UPDATE Run r SET r.orcaSessionId = :orcaSessionId, r.updatedAt = :updatedAt WHERE r.id = :id")
    int updateOrcaSessionId(@Param("id") UUID id,
                            @Param("orcaSessionId") String orcaSessionId,
                            @Param("updatedAt") Instant updatedAt);

    /**
     * Persists the resolved iteration cap only while the run is still startable, so a
     * queued/cancelled run never receives the write.
     */
    @Modifying(clearAutomatically = true)
    @Transactional
    @Query("UPDATE Run r SET r.maxIterations = :maxIterations WHERE r.id = :id AND r.status IN :startable")
    int updateMaxIterationsIfStartable(@Param("id") UUID id,
                                       @Param("maxIterations") int maxIterations,
                                       @Param("startable") List<RunStatus> startable);

    /**
     * The one non-terminal state write for a run the operator paused or resumed
     * (#111 fix round 2, M4). Exactly the shape of {@link #cancelIfCancelable}: the
     * allowed predecessor set is evaluated by the database against the row's
     * committed status, so a run that finalized (COMPLETED/FAILED/CANCELLED) -- or
     * moved elsewhere -- while the runtime's verified pause/resume was in flight can
     * never be overwritten by a stale entity save. {@code promptSeed} is written only
     * when supplied (a resume with a new instruction), matching the old entity
     * mutation's COALESCE semantics.
     *
     * @return 1 when this caller won the transition, 0 when the committed row is not
     *         one of {@code allowedFrom} (nothing was written)
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Transactional
    @Query("UPDATE Run r SET r.status = :status, "
            + "r.promptSeed = COALESCE(:promptSeed, r.promptSeed), r.updatedAt = :updatedAt "
            + "WHERE r.id = :id AND r.status IN :allowedFrom")
    int updateStatusIfCurrentIn(@Param("id") UUID id,
                                @Param("status") RunStatus status,
                                @Param("promptSeed") String promptSeed,
                                @Param("updatedAt") Instant updatedAt,
                                @Param("allowedFrom") List<RunStatus> allowedFrom);

    /**
     * Records the durable pending-stop intent of a run whose verified core stop was
     * refused (#111 fix round 2, ruling 5). The status is left untouched -- the run is
     * still live -- and the run's failure identity carries the intent, which the board
     * and the run views already surface and the retry sweep reads back. The write is
     * conditional on a cancelable status, so a run that finalized meanwhile keeps its
     * terminal row and its own failure identity.
     *
     * @return 1 when the intent is now recorded on a live run, 0 when the run is
     *         terminal or missing
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Transactional
    @Query("UPDATE Run r SET r.errorMessage = :message, r.errorCode = :code, "
            + "r.errorSurface = :surface, r.updatedAt = :updatedAt "
            + "WHERE r.id = :id AND r.status IN :cancelable")
    int recordPendingStopIfCancelable(@Param("id") UUID id,
                                      @Param("message") String message,
                                      @Param("code") String code,
                                      @Param("surface") String surface,
                                      @Param("updatedAt") Instant updatedAt,
                                      @Param("cancelable") List<RunStatus> cancelable);

    /** The ids of the runs still carrying a pending-stop intent, restricted to live statuses. */
    @Query("SELECT r.id FROM Run r WHERE r.errorCode = :code AND r.status IN :cancelable")
    List<UUID> findIdsPendingStop(@Param("code") String code,
                                  @Param("cancelable") List<RunStatus> cancelable);

    /**
     * Task 7 (spec 5.4): the dashboard KPI's token burn, summed in the database over
     * runs that actually reported usage. A run whose counters are all zero reported
     * nothing (or the pinned CLI's placeholder), so it contributes nothing here and is
     * counted by {@link #countWithoutReportedUsage()} instead. Bounded: an aggregate,
     * never a table scan into the JVM.
     *
     * <p>Contract (fix round 1, M1): the value is {@code totalTokensUsed} when it is
     * positive, else the sum of the reported parts. That is the same rule the run DTO
     * serves ({@code RunService#observedTotalTokens}); a parts-only report must not be
     * admitted by the filter and then added as zero.
     */
    @Query("SELECT COALESCE(SUM(CASE WHEN r.totalTokensUsed > 0 THEN r.totalTokensUsed "
            + "ELSE COALESCE(r.inputTokens, 0) + COALESCE(r.outputTokens, 0) END), 0) FROM Run r "
            + "WHERE r.totalTokensUsed > 0 OR r.inputTokens > 0 OR r.outputTokens > 0")
    long sumReportedUsage();

    /**
     * Task 7: how many runs never reported a usable measurement, so the summary can say
     * "N runs without usage" instead of presenting a bare zero as if it were a cost.
     *
     * <p>Fix round 1 (m1): {@code total_tokens_used} is nullable in the shipped schema
     * while the entity maps it primitive, so a NULL total must be accepted by the
     * predicate; otherwise the row is in neither bucket and the partition claim breaks.
     */
    @Query("SELECT COUNT(r) FROM Run r "
            + "WHERE (r.totalTokensUsed IS NULL OR r.totalTokensUsed = 0) "
            + "AND (r.inputTokens IS NULL OR r.inputTokens = 0) "
            + "AND (r.outputTokens IS NULL OR r.outputTokens = 0)")
    long countWithoutReportedUsage();

    /** The same silence count, scoped to a window so a "today" tile states today. */
    @Query("SELECT COUNT(r) FROM Run r "
            + "WHERE r.createdAt >= :since "
            + "AND (r.totalTokensUsed IS NULL OR r.totalTokensUsed = 0) "
            + "AND (r.inputTokens IS NULL OR r.inputTokens = 0) "
            + "AND (r.outputTokens IS NULL OR r.outputTokens = 0)")
    long countWithoutReportedUsageSince(@Param("since") Instant since);

    /**
     * Housekeeping S1: single-statement bulk delete of terminal runs (children purged first). */
    @Modifying
    @Query("DELETE FROM Run r WHERE r.id IN :ids")
    int deleteByIdInBulk(@Param("ids") List<UUID> ids);
}
