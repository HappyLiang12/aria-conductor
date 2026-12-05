package io.aria.conductor.execution.kanban;

import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.event.ApprovalRequestedEvent;
import io.aria.conductor.common.model.AcpPermissionRequest;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.common.repository.AcpPermissionRequestRepository;
import io.aria.conductor.execution.repository.ApprovalRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.Comparator;
import java.util.EnumSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executor;

/**
 * Surfaces every pending approval as a Review-column card (spec 4.3): links the
 * ask to the card already associated with the run, or creates a REVIEW card for
 * orphan approvals. An ask that already settled while the mirror was in flight
 * is skipped; an ask that settles around the mirror's own write is settled by
 * the post-write re-check, so no card is left without a settle path.
 *
 * <p>One review card per run (M4): a run whose earlier ask was approved — its
 * card settled to DONE, which is D7's ruling — turns up with no open card when
 * the next tool call asks, and creating a fresh card for it stacked the board
 * with one identical "Review: tool call" card per ask (17 in the live QA run).
 * As long as the run is still active, its newest terminal card (DONE or
 * CANCELLED) is reused: its face is refreshed for the new ask and it is walked
 * back into REVIEW. Reusing a CANCELLED card is what keeps a deny-then-retry
 * sequence on one card instead of stacking a DONE twin beside it. A card closed
 * after the run finished is history and is never reopened — that ask gets its
 * own card. Historical duplicates are left alone; operator housekeeping owns
 * cleanup.
 *
 * <p>Runs after the requesting transaction commits, in its own transaction: the
 * approval is recorded before the board is touched, and a failure here must
 * neither roll back the approval that triggered it nor surface to the caller
 * that recorded it. ApprovalGate raises asks outside any transaction, so the
 * listener must fall back to running immediately for those; without it the ask
 * would silently get no card.
 *
 * <p>The linking work sits inside a {@link TransactionTemplate} instead of a
 * {@code @Transactional} method so the catch can sit outside the transaction
 * boundary. A failure caught inside it — say a run link {@code create} refuses —
 * leaves that transaction rollback-only, and its commit then throws
 * {@code UnexpectedRollbackException} from the proxy, past the catch and into
 * the event multicaster. The multicaster stops dispatching on a throw, so that
 * would silently skip every listener registered after this one.
 *
 * <p>The work runs on the {@code kanbanMirrorExecutor} rather than on the
 * publisher's thread: an after-commit listener still runs before Spring releases
 * the publisher's connection, so linking there would ask the pool for a second
 * connection on a thread that already holds one.
 */
@Slf4j
@Component
public class KanbanReviewCardListener {

    /** Card states an ask can join as they are: the card is already on the board's live half. */
    private static final Set<KanbanStatus> OPEN_CARD_STATUSES = EnumSet.of(
            KanbanStatus.REVIEW, KanbanStatus.IN_PROGRESS, KanbanStatus.TODO);

    /**
     * Run states that may still raise asks. A DONE card of such a run can only be
     * an ask card settled by D7 (the run-active guard refuses any other Done), so
     * reopening it cannot override an operator's close. A finished run's card is
     * history.
     */
    private static final Set<RunStatus> ACTIVE_RUN_STATUSES = EnumSet.of(
            RunStatus.PENDING, RunStatus.INITIALIZING, RunStatus.RUNNING,
            RunStatus.PAUSED, RunStatus.WAITING_INPUT);

    /** DONE -> TODO -> IN_PROGRESS -> REVIEW: the matrix has no direct way back. */
    private static final List<KanbanStatus> REOPEN_WALK = List.of(
            KanbanStatus.TODO, KanbanStatus.IN_PROGRESS, KanbanStatus.REVIEW);

    private final ApprovalRepository approvalRepository;
    private final KanbanRepository kanbanRepository;
    private final KanbanService kanbanService;
    private final AcpPermissionRequestRepository permissions;
    private final RunRepository runRepository;
    private final TransactionTemplate reviewTransaction;
    private final Executor mirrorExecutor;

    public KanbanReviewCardListener(ApprovalRepository approvalRepository,
                                    KanbanRepository kanbanRepository,
                                    KanbanService kanbanService,
                                    AcpPermissionRequestRepository permissions,
                                    RunRepository runRepository,
                                    PlatformTransactionManager transactionManager,
                                    @Qualifier("kanbanMirrorExecutor") Executor mirrorExecutor) {
        this.approvalRepository = approvalRepository;
        this.kanbanRepository = kanbanRepository;
        this.kanbanService = kanbanService;
        this.permissions = permissions;
        this.runRepository = runRepository;
        this.reviewTransaction = new TransactionTemplate(transactionManager);
        this.reviewTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.mirrorExecutor = mirrorExecutor;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onApprovalRequested(ApprovalRequestedEvent event) {
        // Defensive mirroring of RunKanbanAutoCreator: a listener must never
        // break the publisher's transaction.
        if (event.getRunId() == null) {
            log.warn("ApprovalRequestedEvent without runId (approval {}) — skipping review-card linkage",
                    event.getApprovalId());
            return;
        }
        submitMirror(() -> {
            try {
                String linkedCardId = reviewTransaction.execute(status -> linkReviewCard(event));
                if (linkedCardId != null) {
                    settleCardIfAskSettledAfterLink(event.getApprovalId(), linkedCardId);
                }
            } catch (Exception e) {
                log.warn("Failed to surface review card for approval {}: {}",
                        event.getApprovalId(), e.getMessage());
            }
        });
    }

    /**
     * A rejected submission (the executor is shutting down) must not travel
     * back into the event multicaster: it stops dispatching on a throw, which
     * would silence every listener registered after this one.
     */
    private void submitMirror(Runnable work) {
        try {
            mirrorExecutor.execute(work);
        } catch (RuntimeException e) {
            log.warn("Kanban mirroring could not be scheduled: {}", e.getMessage());
        }
    }

    /**
     * Links the ask by writing only the {@code kanban_item_id} column, guarded
     * on it still being null — never by saving the loaded entity. The approval
     * is read while it may still be PENDING and the operator's decision can
     * commit while this mirror is in flight: a full-row write from the stale
     * snapshot would revert a settled decision to PENDING (a lost update the
     * decision path's row lock cannot prevent), and a further decision could
     * then re-arm an already consumed one-use grant. The entity is neither
     * mutated nor saved, so no dirty snapshot can flush over the decision.
     *
     * <p>A settled ask is skipped before anything is read or written: nothing
     * would ever settle a card created or linked now (a second decision is
     * refused) — it would linger in REVIEW forever. The opposite interleaving —
     * the ask settles after this first read but around the write — is closed by
     * the re-check in {@link #settleCardIfAskSettledAfterLink}, which runs once
     * the write below has committed.
     *
     * @return the id of the card this mirror linked or created, or {@code null}
     *         when nothing was written (settled elsewhere, already linked, or
     *         the link write lost to another link)
     */
    private String linkReviewCard(ApprovalRequestedEvent event) {
        Approval approval = approvalRepository.findById(event.getApprovalId()).orElse(null);
        if (approval == null || approval.getStatus() != ApprovalStatus.PENDING
                || approval.getKanbanItemId() != null) {
            return null;
        }
        List<KanbanItem> cards = kanbanRepository.findByLinkedRunId(event.getRunId().toString());
        Optional<KanbanItem> openCard = cards.stream()
                .filter(candidate -> OPEN_CARD_STATUSES.contains(candidate.getStatus()))
                .findFirst();
        if (openCard.isPresent()) {
            return link(approval, openCard.get().getId());
        }
        Optional<KanbanItem> settledCard = reuseCandidate(cards);
        if (settledCard.isPresent()) {
            KanbanItem card = settledCard.get();
            refreshFaceForAsk(card.getId(), approval, event);
            reopen(card);
            return link(approval, card.getId());
        }
        return createCard(approval, event);
    }

    /**
     * @return the id of the card the ask now points at, or {@code null} when the
     *         link write lost to another writer
     */
    private String link(Approval approval, String cardId) {
        return approvalRepository.linkKanbanItemIdIfAbsent(approval.getId(), cardId) == 1 ? cardId : null;
    }

    /**
     * The run's newest settled card, while the run can still raise asks. A
     * settled card is the one an earlier ask produced; the next ask reuses it
     * instead of stacking another. CANCELLED is included: a deny followed by a
     * retry must land back on the same card, not leave the cancelled card beside
     * a new DONE twin (the live M4 reproduction).
     *
     * <p>When legacy history already carries several settled cards (the live DB
     * had many), the newest is the only one the current run can still be using;
     * older rows stay untouched for housekeeping. A card whose run has finished
     * is history and is never reopened.
     */
    private Optional<KanbanItem> reuseCandidate(List<KanbanItem> cards) {
        Optional<KanbanItem> newestSettled = cards.stream()
                .filter(card -> card.getStatus() == KanbanStatus.DONE
                        || card.getStatus() == KanbanStatus.CANCELLED)
                .max(Comparator.comparing(KanbanItem::getCreatedAt,
                        Comparator.nullsFirst(Comparator.naturalOrder())));
        if (newestSettled.isEmpty()) {
            return Optional.empty();
        }
        KanbanItem settledCard = newestSettled.get();
        return runRepository.findById(UUID.fromString(settledCard.getLinkedRunId()))
                .filter(run -> ACTIVE_RUN_STATUSES.contains(run.getStatus()))
                .map(run -> settledCard);
    }

    /**
     * The reused card must describe the ask it now carries: the earlier ask's
     * tool name and arguments would otherwise sit under a decision about a
     * different tool call. The approvals' own ledger rows keep the per-ask,
     * per-tool linkage; only the card face is rewritten.
     */
    private void refreshFaceForAsk(String cardId, Approval approval, ApprovalRequestedEvent event) {
        CardFace face = faceFor(approval);
        kanbanService.update(cardId, UpdateKanbanItemRequest.builder()
                .title(face.title())
                .description(face.description())
                .build());
    }

    /**
     * DONE cannot step straight to REVIEW, so the card walks the matrix the way a
     * redo does. CANCELLED has no public outgoing transition (operator cancel is
     * terminal), so the listener uses the service's ask-only reopen seam.
     */
    private void reopen(KanbanItem card) {
        if (card.getStatus() == KanbanStatus.CANCELLED) {
            kanbanService.reopenCancelledForAsk(card.getId());
            log.info("Reopened cancelled review card {} for a new ask on the same run", card.getId());
            return;
        }
        for (KanbanStatus step : REOPEN_WALK) {
            kanbanService.transition(card.getId(), step);
        }
        log.info("Reopened review card {} for a new ask on the same run", card.getId());
    }

    /**
     * @return the created card's id when the backfill link landed, else {@code null}
     */
    private String createCard(Approval approval, ApprovalRequestedEvent event) {
        CardFace face = faceFor(approval);
        KanbanItem card = kanbanService.create(CreateKanbanItemRequest.builder()
                .title(face.title())
                .description(face.description())
                .status(KanbanStatus.REVIEW)
                .linkedRunId(event.getRunId().toString())
                .build());
        log.info("Auto-created review card {} for orphan approval {}", card.getId(), approval.getId());
        return link(approval, card.getId());
    }

    /**
     * The title and description a card carries for this ask. A native ask knows
     * its tool and arguments (D7): its card must say what the operator is
     * deciding, not just "tool call". Review asks keep the readable
     * approval-type title; they have no tool correlation.
     */
    private CardFace faceFor(Approval approval) {
        Optional<AcpPermissionRequest> permission = permissions.findByApprovalId(approval.getId());
        if (permission.isPresent()) {
            // F7: the card stores the whole (already redacted and bounded) argument
            // document; the old 200-character excerpt cut the tool name out of the
            // very payload the reviewer needed. The card face truncates for display.
            return new CardFace("Review: tool call - " + permission.get().getToolName(),
                    permission.get().getArgumentsJson());
        }
        String type = approval.getApprovalType() != null
                ? approval.getApprovalType().name().toLowerCase().replace('_', ' ')
                : "approval";
        return new CardFace("Review: " + type, approval.getContent());
    }

    /** What a review card says about one ask; never persisted as such. */
    private record CardFace(String title, String description) {
    }

    /**
     * The two settle writers can interleave either way: this mirror may have read
     * the approval while it was still PENDING and written its card after the ask
     * settled — in that order the settle listener had already run and, seeing no
     * {@code kanbanItemId} on record, left the card alone. Once the mirror's own
     * write has committed the approval is read again: a settled ask's fresh card
     * is settled on the spot, with the settle listener's mapping — approved
     * reaches Done, denied or expired is cancelled — and only a card still in
     * Review is moved, so the second of the two writes settles the card and both
     * interleavings converge.
     */
    private void settleCardIfAskSettledAfterLink(UUID approvalId, String cardId) {
        try {
            Approval current = approvalRepository.findById(approvalId).orElse(null);
            if (current == null || current.getStatus() == ApprovalStatus.PENDING) {
                return; // still pending: the settle listener owns the later settle
            }
            KanbanItem card = kanbanRepository.findById(cardId).orElse(null);
            if (card == null || card.getStatus() != KanbanStatus.REVIEW) {
                return; // the settle listener got there first, or the operator moved it
            }
            KanbanStatus target = switch (current.getStatus()) {
                case APPROVED -> KanbanStatus.DONE;
                default -> KanbanStatus.CANCELLED;
            };
            kanbanService.transition(cardId, target);
        } catch (RuntimeException e) {
            log.warn("Ask {} settled while its review card {} was being mirrored, but the card could not be settled: {}",
                    approvalId, cardId, e.getMessage());
        }
    }

}
