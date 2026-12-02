package io.aria.conductor.execution.kanban;

import io.aria.conductor.common.event.KanbanItemTransitionedEvent;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.execution.repository.ApprovalRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * The single decision model removed the default post-run sign-off: a card
 * entering REVIEW creates no ask (REVIEW is a result state), and only the
 * legacy {@code REVIEW_REQUEST} rows left on a card are superseded when it
 * leaves REVIEW.
 */
class KanbanReviewAskCreatorTest {

    private ApprovalRepository approvalRepository;
    private KanbanReviewAskCreator creator;

    @BeforeEach
    void setUp() {
        approvalRepository = mock(ApprovalRepository.class);
        creator = new KanbanReviewAskCreator(approvalRepository);
    }

    private KanbanItemTransitionedEvent event(String from, String to) {
        return new KanbanItemTransitionedEvent(this, "c1", from, to);
    }

    @Test
    void enteringReviewCreatesNoDecision() {
        creator.onKanbanItemTransitioned(event("IN_PROGRESS", "REVIEW"));

        // Nothing to create and nothing to sweep: the card's result state is not
        // a human decision, and every repository call is avoided entirely.
        verifyNoInteractions(approvalRepository);
        verify(approvalRepository, never()).save(any());
    }

    @Test
    void aChainStepCardAlsoGetsNoReviewRow() {
        // F18 used to key this on the run belonging to a chain; the rule is now
        // unconditional, so a chain step's card is covered by the same no-op.
        creator.onKanbanItemTransitioned(event("IN_PROGRESS", "REVIEW"));

        verify(approvalRepository, never()).save(any());
    }

    @Test
    void leavingReviewSupersedesTheLegacyReviewAsk() {
        when(approvalRepository.expirePendingAsksByKanbanItemId(any(), any(), any(), any()))
                .thenReturn(1);

        creator.onKanbanItemTransitioned(event("REVIEW", "DONE"));

        ArgumentCaptor<Instant> now = ArgumentCaptor.forClass(Instant.class);
        verify(approvalRepository).expirePendingAsksByKanbanItemId(
                eq("c1"), eq(Approval.AskType.REVIEW_REQUEST),
                argThat(reason -> reason.contains("left REVIEW")), now.capture());
        assertThat(now.getValue()).isNotNull();
        verify(approvalRepository, never()).save(any());
    }

    @Test
    void leavingReviewIsScopedToReviewRequestsOnly() {
        creator.onKanbanItemTransitioned(event("REVIEW", "BACKLOG"));

        // A pending ACP permission ask and a clarification are owned elsewhere and
        // must never be swept by a card transition.
        verify(approvalRepository).expirePendingAsksByKanbanItemId(
                eq("c1"), eq(Approval.AskType.REVIEW_REQUEST), any(), any());
        verify(approvalRepository, never()).save(any());
    }

    @Test
    void otherTransitionsAreIgnored() {
        creator.onKanbanItemTransitioned(event("TODO", "IN_PROGRESS"));
        creator.onKanbanItemTransitioned(event("REVIEW", "REVIEW"));

        verifyNoInteractions(approvalRepository);
    }

    @Test
    void aFailingSweepNeverBreaksTheTransition() {
        when(approvalRepository.expirePendingAsksByKanbanItemId(any(), any(), any(), any()))
                .thenThrow(new IllegalStateException("db down"));

        assertThatCode(() -> creator.onKanbanItemTransitioned(event("REVIEW", "DONE")))
                .doesNotThrowAnyException();
    }
}
