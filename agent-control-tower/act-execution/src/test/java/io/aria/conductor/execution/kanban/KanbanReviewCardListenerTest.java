package io.aria.conductor.execution.kanban;

import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.event.ApprovalRequestedEvent;
import io.aria.conductor.common.model.AcpPermissionRequest;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.common.repository.AcpPermissionRequestRepository;
import io.aria.conductor.execution.repository.ApprovalRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * Unit tests for {@link KanbanReviewCardListener}: every approval must be
 * surfaced as a Review-column card (spec 4.3) — linked to the card already
 * associated with the run, or auto-created for orphan approvals.
 *
 * <p>The mirror owns exactly one column: the link is written through the
 * guarded single-column update ({@code linkKanbanItemIdIfAbsent}) and the
 * loaded entity is never mutated or saved — the snapshot may predate an
 * operator decision, so a full-row write would revert it (fix round 3).
 */
class KanbanReviewCardListenerTest {

    private static final UUID RUN_ID = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID OTHER_RUN_ID = UUID.fromString("22222222-2222-2222-2222-222222222222");
    private static final UUID APPROVAL_ID = UUID.fromString("33333333-3333-3333-3333-333333333333");
    private static final UUID SECOND_APPROVAL_ID = UUID.fromString("44444444-4444-4444-4444-444444444444");

    private ApprovalRepository approvalRepository;
    private AcpPermissionRequestRepository permissions;
    private KanbanRepository kanbanRepository;
    private KanbanService kanbanService;
    private RunRepository runRepository;
    private KanbanReviewCardListener listener;

    @BeforeEach
    void setUp() {
        approvalRepository = mock(ApprovalRepository.class);
        permissions = mock(AcpPermissionRequestRepository.class);
        kanbanRepository = mock(KanbanRepository.class);
        kanbanService = mock(KanbanService.class);
        runRepository = mock(RunRepository.class);
        PlatformTransactionManager transactionManager = mock(PlatformTransactionManager.class);
        when(transactionManager.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
        listener = new KanbanReviewCardListener(approvalRepository, kanbanRepository, kanbanService,
                permissions, runRepository, transactionManager, Runnable::run);
    }

    private Approval approval() {
        return Approval.builder()
                .id(APPROVAL_ID)
                .runId(RUN_ID)
                .status(ApprovalStatus.PENDING)
                .content("Agent wants to delete the branch")
                .build();
    }

    private ApprovalRequestedEvent event() {
        return new ApprovalRequestedEvent(this, APPROVAL_ID, RUN_ID, null, "TOOL_CALL");
    }

    private KanbanItem card(String id, KanbanStatus status) {
        return KanbanItem.builder().id(id).title("Card " + id)
                .status(status).priority(KanbanPriority.MEDIUM)
                .linkedRunId(RUN_ID.toString()).build();
    }

    private KanbanItem card(String id, KanbanStatus status, Instant createdAt) {
        KanbanItem card = card(id, status);
        card.setCreatedAt(createdAt);
        return card;
    }

    private void runIs(RunStatus status) {
        when(runRepository.findById(RUN_ID)).thenReturn(Optional.of(
                Run.builder().id(RUN_ID).agentId(UUID.randomUUID())
                        .promptSeed("seed").status(status).build()));
    }

    // ---- behavior 1: already linked ----

    @Test
    void alreadyLinkedApproval_isNoOp() {
        Approval linked = approval();
        linked.setKanbanItemId("card-1");
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(linked));

        listener.onApprovalRequested(event());

        verifyNoInteractions(kanbanRepository, kanbanService);
        verify(approvalRepository, never()).linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-1");
        verify(approvalRepository, never()).save(any());
    }

    @Test
    void unknownApprovalId_isNoOp() {
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.empty());

        listener.onApprovalRequested(event());

        verifyNoInteractions(kanbanRepository, kanbanService);
        verify(approvalRepository, never()).save(any());
    }

    // ---- behavior 2: card exists for the run ----

    @Test
    void existingCardForRun_linksApprovalWithoutCreating() {
        Approval approval = approval();
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(approval));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString()))
                .thenReturn(List.of(card("card-1", KanbanStatus.IN_PROGRESS)));

        listener.onApprovalRequested(event());

        // The link goes through the guarded single-column write with the exact
        // card id; the loaded entity stays untouched and is never saved.
        assertThat(approval.getKanbanItemId()).isNull();
        verify(approvalRepository).linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-1");
        verify(approvalRepository, never()).save(approval);
        verify(kanbanService, never()).create(any());
    }

    @Test
    void doneCardForRun_isSkipped_todoCardIsLinkedInstead() {
        Approval approval = approval();
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(approval));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString()))
                .thenReturn(List.of(card("done-card", KanbanStatus.DONE), card("todo-card", KanbanStatus.TODO)));

        listener.onApprovalRequested(event());

        // DONE cards are finished work; the ask must land on an active card.
        assertThat(approval.getKanbanItemId()).isNull();
        verify(approvalRepository).linkKanbanItemIdIfAbsent(APPROVAL_ID, "todo-card");
        verify(approvalRepository, never()).save(approval);
        verify(kanbanService, never()).create(any());
    }

    // ---- behavior 2d: one review card per run (M4) ----

    /**
     * The live QA regression: D7 settles an approved ask's card to DONE while the
     * run keeps working, so the next tool call found no open card and stacked a
     * twin — 17 identical "Review: tool call" cards on the Done column. The second
     * ask must rejoin the run's card instead.
     */
    @Test
    void multipleToolCallsInOneRun_keepOneReviewCard() {
        // Ask 1: the run has no card yet, so the mirror creates one.
        Approval first = approval();
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(first));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString())).thenReturn(List.of());
        when(kanbanService.create(any(CreateKanbanItemRequest.class)))
                .thenReturn(card("card-1", KanbanStatus.REVIEW));
        when(approvalRepository.linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-1")).thenReturn(1);
        listener.onApprovalRequested(event());

        // Ask 1 was approved (card -> DONE, D7) and ask 2 arrives on the same run.
        Approval second = approval();
        second.setId(SECOND_APPROVAL_ID);
        when(approvalRepository.findById(SECOND_APPROVAL_ID)).thenReturn(Optional.of(second));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString())).thenReturn(List.of(
                card("card-1", KanbanStatus.DONE, Instant.parse("2026-12-03T03:00:00Z"))));
        runIs(RunStatus.RUNNING);
        when(permissions.findByApprovalId(SECOND_APPROVAL_ID)).thenReturn(Optional.of(
                AcpPermissionRequest.builder().toolName("mcp_call")
                        .argumentsJson("{\"toolName\":\"mcp_aria-conductor_get_dashboard_summary\"}")
                        .build()));
        when(approvalRepository.linkKanbanItemIdIfAbsent(SECOND_APPROVAL_ID, "card-1")).thenReturn(1);

        listener.onApprovalRequested(
                new ApprovalRequestedEvent(this, SECOND_APPROVAL_ID, RUN_ID, null, "TOOL_CALL"));

        // Still exactly one card for the run, refreshed and walked back into Review.
        verify(kanbanService, times(1)).create(any(CreateKanbanItemRequest.class));
        ArgumentCaptor<UpdateKanbanItemRequest> face =
                ArgumentCaptor.forClass(UpdateKanbanItemRequest.class);
        verify(kanbanService).update(eq("card-1"), face.capture());
        assertThat(face.getValue().getTitle()).isEqualTo("Review: tool call - mcp_call");
        // The run id is correlation, not card-face copy; Copy reference owns it.
        assertThat(face.getValue().getTitle()).doesNotContain("11111111");
        assertThat(face.getValue().getTitle()).doesNotContain("run ");
        assertThat(face.getValue().getDescription()).startsWith("{\"toolName\"");
        InOrder ordered = inOrder(kanbanService);
        ordered.verify(kanbanService).transition("card-1", KanbanStatus.TODO);
        ordered.verify(kanbanService).transition("card-1", KanbanStatus.IN_PROGRESS);
        ordered.verify(kanbanService).transition("card-1", KanbanStatus.REVIEW);
        // The per-ask linkage is preserved: this ask has its own backfilled link.
        verify(approvalRepository).linkKanbanItemIdIfAbsent(SECOND_APPROVAL_ID, "card-1");
    }

    @Test
    void differentRuns_getDifferentCards() {
        Approval first = approval();
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(first));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString())).thenReturn(List.of());
        when(kanbanService.create(any(CreateKanbanItemRequest.class)))
                .thenReturn(card("card-a", KanbanStatus.REVIEW));
        listener.onApprovalRequested(event());

        Approval other = approval();
        other.setId(SECOND_APPROVAL_ID);
        other.setRunId(OTHER_RUN_ID);
        when(approvalRepository.findById(SECOND_APPROVAL_ID)).thenReturn(Optional.of(other));
        when(kanbanRepository.findByLinkedRunId(OTHER_RUN_ID.toString())).thenReturn(List.of());
        when(kanbanService.create(any(CreateKanbanItemRequest.class)))
                .thenReturn(card("card-b", KanbanStatus.REVIEW));

        listener.onApprovalRequested(
                new ApprovalRequestedEvent(this, SECOND_APPROVAL_ID, OTHER_RUN_ID, null, "TOOL_CALL"));

        ArgumentCaptor<CreateKanbanItemRequest> captor =
                ArgumentCaptor.forClass(CreateKanbanItemRequest.class);
        verify(kanbanService, times(2)).create(captor.capture());
        assertThat(captor.getAllValues())
                .extracting(CreateKanbanItemRequest::getLinkedRunId)
                .containsExactly(RUN_ID.toString(), OTHER_RUN_ID.toString());
        verify(kanbanService, never()).update(any(), any());
    }

    @Test
    void repeatedDeliveryOfTheSameAskIsIdempotent() {
        Approval pending = approval();
        Approval linked = approval();
        linked.setKanbanItemId("card-1");
        when(approvalRepository.findById(APPROVAL_ID))
                .thenReturn(Optional.of(pending), Optional.of(linked));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString())).thenReturn(List.of());
        when(kanbanService.create(any(CreateKanbanItemRequest.class)))
                .thenReturn(card("card-1", KanbanStatus.REVIEW));
        when(approvalRepository.linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-1")).thenReturn(1);

        listener.onApprovalRequested(event());
        listener.onApprovalRequested(event());

        // The redelivery finds the ask already on its card: nothing is written again.
        verify(kanbanService, times(1)).create(any(CreateKanbanItemRequest.class));
        verify(kanbanService, never()).update(any(), any());
        verify(kanbanService, never()).transition(any(), any());
        verify(approvalRepository, times(1)).linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-1");
    }

    @Test
    void aCardClosedAfterTheRunFinishedIsNotReopened() {
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(approval()));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString())).thenReturn(List.of(
                card("card-1", KanbanStatus.DONE, Instant.parse("2026-12-03T03:00:00Z"))));
        runIs(RunStatus.COMPLETED);
        when(kanbanService.create(any(CreateKanbanItemRequest.class)))
                .thenReturn(card("card-new", KanbanStatus.REVIEW));

        listener.onApprovalRequested(event());

        // A finished run's card is history: the late ask gets its own card instead.
        verify(kanbanService).create(any(CreateKanbanItemRequest.class));
        verify(kanbanService, never()).update(any(), any());
        verify(kanbanService, never()).transition(any(), any());
    }

    @Test
    void aCancelledCardIsReusedWhenTheRunAsksAgain() {
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(approval()));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString())).thenReturn(List.of(
                card("card-1", KanbanStatus.CANCELLED, Instant.parse("2026-12-03T03:00:00Z"))));
        runIs(RunStatus.RUNNING);
        when(approvalRepository.linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-1")).thenReturn(1);

        listener.onApprovalRequested(event());

        // The deny and the retry share one card; no DONE twin is stacked.
        verify(kanbanService, never()).create(any(CreateKanbanItemRequest.class));
        verify(kanbanService).update(eq("card-1"), any(UpdateKanbanItemRequest.class));
        verify(kanbanService).reopenCancelledForAsk("card-1");
        verify(kanbanService, never()).transition(any(), any());
        verify(approvalRepository).linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-1");
    }

    @Test
    void aDeniedAndApprovedPairReusesTheNewestSettledCard() {
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(approval()));
        KanbanItem cancelled = card("card-cancelled", KanbanStatus.CANCELLED,
                Instant.parse("2026-12-05T06:33:55Z"));
        KanbanItem done = card("card-done", KanbanStatus.DONE,
                Instant.parse("2026-12-05T06:35:46Z"));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString())).thenReturn(List.of(cancelled, done));
        runIs(RunStatus.RUNNING);
        when(approvalRepository.linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-done")).thenReturn(1);

        listener.onApprovalRequested(event());

        // The live M4 pair stays as history, but the next ask updates one card
        // instead of creating a third.
        verify(kanbanService, never()).create(any(CreateKanbanItemRequest.class));
        verify(kanbanService).update(eq("card-done"), any(UpdateKanbanItemRequest.class));
        verify(kanbanService).transition("card-done", KanbanStatus.TODO);
        verify(approvalRepository).linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-done");
        assertThat(cancelled.getStatus()).isEqualTo(KanbanStatus.CANCELLED);
    }

    /**
     * Legacy history can already carry several settled cards for one run. The
     * next ask must not add another: the newest is the card the live run can
     * still be using, so it is reused while the older rows stay untouched.
     */
    @Test
    void severalSettledCardsForAnActiveRun_reuseTheNewestOnly() {
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(approval()));
        KanbanItem older = card("card-old-1", KanbanStatus.DONE, Instant.parse("2026-12-01T03:00:00Z"));
        KanbanItem newer = card("card-old-2", KanbanStatus.DONE, Instant.parse("2026-12-02T03:00:00Z"));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString())).thenReturn(List.of(older, newer));
        runIs(RunStatus.RUNNING);
        when(approvalRepository.linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-old-2")).thenReturn(1);

        listener.onApprovalRequested(event());

        verify(kanbanService, never()).create(any(CreateKanbanItemRequest.class));
        verify(kanbanService).update(eq("card-old-2"), any(UpdateKanbanItemRequest.class));
        verify(kanbanService).transition("card-old-2", KanbanStatus.TODO);
        verify(approvalRepository).linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-old-2");
        assertThat(older.getStatus()).isEqualTo(KanbanStatus.DONE);
        assertThat(older.getTitle()).isEqualTo("Card card-old-1");
    }

    // ---- behavior 2b: a settled ask never gains a card ----

    /**
     * The mirror reads the approval while it may still be PENDING and commits
     * after the operator's decision: a settled ask must not have a card created
     * or linked for it afterwards — nothing would ever settle that card
     * (a second decision is refused).
     */
    @Test
    void anAlreadySettledAskGetsNoCard() {
        Approval settled = approval();
        settled.setStatus(ApprovalStatus.APPROVED);
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(settled));

        listener.onApprovalRequested(event());

        verify(kanbanService, never()).create(any(CreateKanbanItemRequest.class));
        verify(approvalRepository, never()).linkKanbanItemIdIfAbsent(any(), any());
    }

    // ---- behavior 2c: the link-settle race is closed by a re-check (I1b) ----

    /**
     * The opposite interleaving of the settled-ask guard: the mirror read
     * PENDING and linked its card while the decision committed; the settle
     * listener had already run (its read saw no link) and left the card alone.
     * The mirror re-reads the approval once its write is done and settles the
     * card it just linked — approved reaches Done, exactly like the settle
     * listener would have.
     */
    @Test
    void anAskSettledWhileItsCardWasBeingLinkedSettlesTheCardImmediately() {
        Approval settledMeanwhile = approval();
        settledMeanwhile.setStatus(ApprovalStatus.APPROVED);
        when(approvalRepository.findById(APPROVAL_ID))
                .thenReturn(Optional.of(approval()), Optional.of(settledMeanwhile));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString()))
                .thenReturn(List.of(card("card-1", KanbanStatus.REVIEW)));
        when(approvalRepository.linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-1")).thenReturn(1);
        when(kanbanRepository.findById("card-1"))
                .thenReturn(Optional.of(card("card-1", KanbanStatus.REVIEW)));

        listener.onApprovalRequested(event());

        verify(kanbanService).transition("card-1", KanbanStatus.DONE);
    }

    @Test
    void anAskSettledWhileItsCardWasBeingCreatedSettlesTheNewCardImmediately() {
        Approval settledMeanwhile = approval();
        settledMeanwhile.setStatus(ApprovalStatus.DENIED);
        when(approvalRepository.findById(APPROVAL_ID))
                .thenReturn(Optional.of(approval()), Optional.of(settledMeanwhile));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString())).thenReturn(List.of());
        when(kanbanService.create(any(CreateKanbanItemRequest.class)))
                .thenReturn(card("card-new", KanbanStatus.REVIEW));
        when(approvalRepository.linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-new")).thenReturn(1);
        when(kanbanRepository.findById("card-new"))
                .thenReturn(Optional.of(card("card-new", KanbanStatus.REVIEW)));

        listener.onApprovalRequested(event());

        verify(kanbanService).transition("card-new", KanbanStatus.CANCELLED);
    }

    @Test
    void anAskStillPendingAfterTheWriteIsLeftToTheSettleListener() {
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(approval()));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString()))
                .thenReturn(List.of(card("card-1", KanbanStatus.REVIEW)));
        when(approvalRepository.linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-1")).thenReturn(1);

        listener.onApprovalRequested(event());

        // Still pending: the settle listener owns the later settle — the mirror
        // must not touch the board beyond its own write.
        verify(kanbanService, never()).transition(any(), any());
    }

    @Test
    void aCardAlreadySettledByTheSettleListenerIsLeftAlone() {
        // The settle listener won the race after the link landed: the re-check
        // sees the card is no longer in Review and never fights the winner.
        Approval settledMeanwhile = approval();
        settledMeanwhile.setStatus(ApprovalStatus.APPROVED);
        when(approvalRepository.findById(APPROVAL_ID))
                .thenReturn(Optional.of(approval()), Optional.of(settledMeanwhile));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString()))
                .thenReturn(List.of(card("card-1", KanbanStatus.REVIEW)));
        when(approvalRepository.linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-1")).thenReturn(1);
        when(kanbanRepository.findById("card-1"))
                .thenReturn(Optional.of(card("card-1", KanbanStatus.DONE)));

        listener.onApprovalRequested(event());

        verify(kanbanService, never()).transition(any(), any());
    }

    // ---- behavior 3: orphan approval ----

    @Test
    void orphanApproval_createsReviewCardAndBackfillsLink() {
        Approval approval = approval();
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(approval));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString())).thenReturn(List.of());
        when(kanbanService.create(any(CreateKanbanItemRequest.class)))
                .thenReturn(card("card-new", KanbanStatus.REVIEW));

        listener.onApprovalRequested(event());

        ArgumentCaptor<CreateKanbanItemRequest> captor =
                ArgumentCaptor.forClass(CreateKanbanItemRequest.class);
        verify(kanbanService).create(captor.capture());
        CreateKanbanItemRequest request = captor.getValue();
        assertThat(request.getTitle()).isEqualTo("Review: tool call");
        assertThat(request.getDescription()).isEqualTo("Agent wants to delete the branch");
        assertThat(request.getStatus()).isEqualTo(KanbanStatus.REVIEW);
        assertThat(request.getLinkedRunId()).isEqualTo(RUN_ID.toString());

        // The auto-created card is backfilled through the same guarded
        // single-column write; the entity stays untouched and is never saved.
        assertThat(approval.getKanbanItemId()).isNull();
        verify(approvalRepository).linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-new");
        verify(approvalRepository, never()).save(approval);
    }

    @Test
    void aToolCallCardCarriesTheToolNameAndAnArgumentExcerpt() {
        // The native ask's ledger row names the tool and carries the argument
        // document: the card face must say what the operator is deciding, not
        // just "tool call" (D7).
        Approval approval = approval();
        approval.setSource(ApprovalSource.ACP_PERMISSION);
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(approval));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString())).thenReturn(List.of());
        when(permissions.findByApprovalId(APPROVAL_ID)).thenReturn(Optional.of(
                AcpPermissionRequest.builder()
                        .toolName("run_agent")
                        .argumentsJson("{\"agentId\":\"9aaa1111-2222-3333-4444-555566667777\","
                                + "\"prompt\":\"research the release\"}")
                        .build()));
        when(kanbanService.create(any(CreateKanbanItemRequest.class)))
                .thenReturn(card("card-new", KanbanStatus.REVIEW));

        listener.onApprovalRequested(event());

        ArgumentCaptor<CreateKanbanItemRequest> captor =
                ArgumentCaptor.forClass(CreateKanbanItemRequest.class);
        verify(kanbanService).create(captor.capture());
        assertThat(captor.getValue().getTitle()).isEqualTo("Review: tool call - run_agent");
        assertThat(captor.getValue().getDescription()).startsWith("{\"agentId\"");
        verify(approvalRepository).linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-new");
    }

    @Test
    void aHugeArgumentDocumentIsStoredWholeForTheReviewer() {
        Approval approval = approval();
        approval.setSource(ApprovalSource.ACP_PERMISSION);
        String arguments = "{\"prompt\":\"" + "x".repeat(400) + "\"}";
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(approval));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString())).thenReturn(List.of());
        when(permissions.findByApprovalId(APPROVAL_ID)).thenReturn(Optional.of(
                AcpPermissionRequest.builder().toolName("run_agent").argumentsJson(arguments).build()));
        when(kanbanService.create(any(CreateKanbanItemRequest.class)))
                .thenReturn(card("card-new", KanbanStatus.REVIEW));

        listener.onApprovalRequested(event());

        ArgumentCaptor<CreateKanbanItemRequest> captor =
                ArgumentCaptor.forClass(CreateKanbanItemRequest.class);
        verify(kanbanService).create(captor.capture());
        assertThat(captor.getValue().getDescription())
                .as("F7: the stored description keeps the whole redacted/bounded document")
                .isEqualTo(arguments);
    }

    @Test
    void orphanApproval_askTypeTitles_useReadableForm() {
        Approval specReview = Approval.builder()
                .id(APPROVAL_ID)
                .runId(RUN_ID)
                .status(ApprovalStatus.PENDING)
                .approvalType(Approval.ApprovalType.SPEC_REVIEW)
                .content("spec ready")
                .build();
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(specReview));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString())).thenReturn(List.of());
        when(kanbanService.create(any(CreateKanbanItemRequest.class)))
                .thenReturn(card("card-new", KanbanStatus.REVIEW));

        listener.onApprovalRequested(event());

        ArgumentCaptor<CreateKanbanItemRequest> captor =
                ArgumentCaptor.forClass(CreateKanbanItemRequest.class);
        verify(kanbanService).create(captor.capture());
        assertThat(captor.getValue().getTitle()).isEqualTo("Review: spec review");
        verify(approvalRepository).linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-new");
    }

    @Test
    void orphanApproval_nullApprovalType_fallsBackToGenericTitle() {
        Approval noType = Approval.builder()
                .id(APPROVAL_ID)
                .runId(RUN_ID)
                .status(ApprovalStatus.PENDING)
                .approvalType(null)
                .content("mystery ask")
                .build();
        when(approvalRepository.findById(APPROVAL_ID)).thenReturn(Optional.of(noType));
        when(kanbanRepository.findByLinkedRunId(RUN_ID.toString())).thenReturn(List.of());
        when(kanbanService.create(any(CreateKanbanItemRequest.class)))
                .thenReturn(card("card-new", KanbanStatus.REVIEW));

        listener.onApprovalRequested(event());

        ArgumentCaptor<CreateKanbanItemRequest> captor =
                ArgumentCaptor.forClass(CreateKanbanItemRequest.class);
        verify(kanbanService).create(captor.capture());
        assertThat(captor.getValue().getTitle()).isEqualTo("Review: approval");
        verify(approvalRepository).linkKanbanItemIdIfAbsent(APPROVAL_ID, "card-new");
    }

    // ---- behavior 4: defensive listener (mirrors RunKanbanAutoCreator) ----

    @Test
    void nullRunId_skipsLinkageWithoutTouchingRepositories() {
        ApprovalRequestedEvent event = new ApprovalRequestedEvent(this, APPROVAL_ID, null, null, "TOOL_CALL");

        listener.onApprovalRequested(event);

        verifyNoInteractions(approvalRepository, kanbanRepository, kanbanService);
    }

    @Test
    void repositoryFailure_isSwallowed() {
        when(approvalRepository.findById(APPROVAL_ID)).thenThrow(new IllegalStateException("db down"));

        listener.onApprovalRequested(event());

        verify(kanbanService, never()).create(any());
        verify(approvalRepository, never()).save(any());
    }

    // ---- behavior 5: decisions never reach the board (R24.7) ----

    /**
     * R24.7: an ACP decision is published as an {@code ApprovalDecidedEvent}, and nothing on the
     * board path may react to it — a decision can never move a card (least of all to DONE). The
     * listener only ever handles {@code ApprovalRequestedEvent}.
     */
    @Test
    void decisionEvents_haveNoHandlerOnTheBoardListener() {
        assertThat(Arrays.stream(KanbanReviewCardListener.class.getDeclaredMethods())
                .flatMap(method -> Arrays.stream(method.getParameterTypes()))
                .map(Class::getSimpleName))
                .doesNotContain("ApprovalDecidedEvent");
    }
}
