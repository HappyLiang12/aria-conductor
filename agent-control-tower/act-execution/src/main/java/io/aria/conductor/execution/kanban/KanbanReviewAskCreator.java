package io.aria.conductor.execution.kanban;

import io.aria.conductor.common.event.KanbanItemTransitionedEvent;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.execution.repository.ApprovalRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * Legacy post-run review-ask cleanup.
 *
 * <p>A card moving {@code IN_PROGRESS -> REVIEW} creates nothing: REVIEW is a
 * result state, not a human decision, and the single decision model removed the
 * default post-run sign-off ({@code REVIEW_REQUEST}). What remains here is the
 * cleanup half — a card that leaves REVIEW supersedes any legacy
 * {@code REVIEW_REQUEST} ask still PENDING on it, so an old row can never hold
 * the decision queue open after the work moved on.
 *
 * <p>The sweep is scoped to {@code REVIEW_REQUEST} and {@code LEGACY_GATE}: a
 * native ACP permission ask is owned by the permission coordinator and a
 * clarification by the run's lifecycle, and neither may be rewritten here.
 * In-listener failures are swallowed (a display cleanup must never break the
 * transition).
 */
@Slf4j
@Component
public class KanbanReviewAskCreator {

    private static final String SUPERSEDED_REASON = "Superseded: the card left REVIEW";

    private final ApprovalRepository approvalRepository;

    public KanbanReviewAskCreator(ApprovalRepository approvalRepository) {
        this.approvalRepository = approvalRepository;
    }

    @EventListener
    @Transactional
    public void onKanbanItemTransitioned(KanbanItemTransitionedEvent event) {
        if ("REVIEW".equals(event.getFromStatus()) && !"REVIEW".equals(event.getToStatus())) {
            expireReviewRequest(event.getItemId());
        }
    }

    private void expireReviewRequest(String itemId) {
        try {
            int expired = approvalRepository.expirePendingAsksByKanbanItemId(
                    itemId, Approval.AskType.REVIEW_REQUEST, SUPERSEDED_REASON,
                    java.time.Instant.now());
            if (expired > 0) {
                log.info("Expired {} legacy review ask(s) for card {} after it left REVIEW", expired, itemId);
            }
        } catch (Exception e) {
            log.warn("Review ask expiry failed for {}: {}", itemId, e.getMessage());
        }
    }
}
