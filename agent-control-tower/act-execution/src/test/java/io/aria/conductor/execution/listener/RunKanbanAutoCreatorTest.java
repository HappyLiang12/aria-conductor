package io.aria.conductor.execution.listener;

import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.event.RunCompletedEvent;
import io.aria.conductor.common.event.RunIterationEvent;
import io.aria.conductor.common.event.RunStartedEvent;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.execution.kanban.CreateKanbanItemRequest;
import io.aria.conductor.execution.kanban.KanbanItem;
import io.aria.conductor.execution.kanban.KanbanPriority;
import io.aria.conductor.execution.kanban.KanbanRepository;
import io.aria.conductor.execution.kanban.KanbanService;
import io.aria.conductor.execution.kanban.KanbanStatus;
import io.aria.conductor.test.TestDataBuilder;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.InOrder;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.verifyNoMoreInteractions;
import static org.mockito.Mockito.when;

/**
 * State-transition tests for {@link RunKanbanAutoCreator}: run lifecycle events
 * must create/move linked Kanban items with the exact field values expected by
 * the board (title derivation from the prompt seed, MEDIUM default priority,
 * TODO birth (moved IN_PROGRESS by the admission start signal), settlement to
 * REVIEW/CANCELLED — including a card that never left TODO — and terminal items
 * untouched).
 */
@ExtendWith(MockitoExtension.class)
class RunKanbanAutoCreatorTest {

    @Mock private KanbanService kanbanService;
    @Mock private KanbanRepository kanbanRepository;
    @Mock private RunRepository runRepository;

    private RunKanbanAutoCreator creator;

    private final UUID runId = UUID.randomUUID();
    private final UUID agentId = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        // Lenient stub: onRunStarted_suppressAutoCard_skipsCardCreation deliberately
        // short-circuits before a transaction is ever opened, so the stub is
        // unused in that one test.
        PlatformTransactionManager transactionManager = mock(PlatformTransactionManager.class);
        lenient().when(transactionManager.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
        creator = new RunKanbanAutoCreator(
                kanbanService, kanbanRepository, runRepository, transactionManager, Runnable::run);
    }

    // ---- onRunStarted ----

    @Test
    void onRunStarted_createsTodoItemTitledWithPromptSeed() {
        Run run = TestDataBuilder.aRun()
                .withId(runId).withAgentId(agentId)
                .withPromptSeed("Fix the flaky nightly build")
                .build();
        when(runRepository.findById(runId)).thenReturn(Optional.of(run));

        creator.onRunStarted(new RunStartedEvent(this, runId, agentId));

        ArgumentCaptor<CreateKanbanItemRequest> captor =
                ArgumentCaptor.forClass(CreateKanbanItemRequest.class);
        verify(kanbanService).create(captor.capture());
        CreateKanbanItemRequest request = captor.getValue();
        assertThat(request.getTitle()).isEqualTo("Fix the flaky nightly build");
        // The card is born TODO; the admission start signal (onRunIteration)
        // moves it to IN_PROGRESS — a queued run stays TODO until its slot frees.
        assertThat(request.getStatus()).isEqualTo(KanbanStatus.TODO);
        assertThat(request.getPriority()).isEqualTo(KanbanPriority.MEDIUM);
        assertThat(request.getLinkedRunId()).isEqualTo(runId.toString());
        assertThat(request.getLinkedAgentId()).isEqualTo(agentId.toString());
    }

    @Test
    void onRunStarted_copiesTheRunsRecordedApprovalModeOntoTheCard() {
        // I3: the mirror card shows the authority the run was dispatched with, so
        // the card face does not claim a board default the run never had.
        Run run = TestDataBuilder.aRun()
                .withId(runId).withAgentId(agentId)
                .withPromptSeed("Fix the flaky nightly build")
                .withApprovalMode(ApprovalMode.FULL)
                .build();
        when(runRepository.findById(runId)).thenReturn(Optional.of(run));

        creator.onRunStarted(new RunStartedEvent(this, runId, agentId));

        ArgumentCaptor<CreateKanbanItemRequest> captor =
                ArgumentCaptor.forClass(CreateKanbanItemRequest.class);
        verify(kanbanService).create(captor.capture());
        assertThat(captor.getValue().getApprovalMode()).isEqualTo(ApprovalMode.FULL);
    }

    @Test
    void onRunStarted_legacyRunWithoutAModeCopiesNullWhichReadsAsAsk() {
        Run run = TestDataBuilder.aRun()
                .withId(runId).withAgentId(agentId).withApprovalMode(null).build();
        when(runRepository.findById(runId)).thenReturn(Optional.of(run));

        creator.onRunStarted(new RunStartedEvent(this, runId, agentId));

        ArgumentCaptor<CreateKanbanItemRequest> captor =
                ArgumentCaptor.forClass(CreateKanbanItemRequest.class);
        verify(kanbanService).create(captor.capture());
        assertThat(captor.getValue().getApprovalMode()).isNull();
    }

    @Test
    void onRunStarted_truncatesLongPromptSeedToSixtyChars() {
        String longSeed = "a".repeat(80);
        Run run = TestDataBuilder.aRun()
                .withId(runId).withAgentId(agentId).withPromptSeed(longSeed).build();
        when(runRepository.findById(runId)).thenReturn(Optional.of(run));

        creator.onRunStarted(new RunStartedEvent(this, runId, agentId));

        ArgumentCaptor<CreateKanbanItemRequest> captor =
                ArgumentCaptor.forClass(CreateKanbanItemRequest.class);
        verify(kanbanService).create(captor.capture());
        assertThat(captor.getValue().getTitle())
                .isEqualTo("a".repeat(57) + "...")
                .hasSize(60);
    }

    @ParameterizedTest(name = "blank seed [{0}] falls back to run-id title")
    @NullAndEmptySource
    @ValueSource(strings = {"   "})
    void onRunStarted_blankPromptSeed_fallsBackToRunIdTitle(String seed) {
        Run run = TestDataBuilder.aRun()
                .withId(runId).withAgentId(agentId).withPromptSeed(seed).build();
        when(runRepository.findById(runId)).thenReturn(Optional.of(run));

        creator.onRunStarted(new RunStartedEvent(this, runId, agentId));

        ArgumentCaptor<CreateKanbanItemRequest> captor =
                ArgumentCaptor.forClass(CreateKanbanItemRequest.class);
        verify(kanbanService).create(captor.capture());
        assertThat(captor.getValue().getTitle())
                .isEqualTo("Run: " + runId.toString().substring(0, 8));
    }

    @Test
    void onRunStarted_runNotFound_stillCreatesItemWithFallbackTitle() {
        when(runRepository.findById(runId)).thenReturn(Optional.empty());

        creator.onRunStarted(new RunStartedEvent(this, runId, agentId));

        ArgumentCaptor<CreateKanbanItemRequest> captor =
                ArgumentCaptor.forClass(CreateKanbanItemRequest.class);
        verify(kanbanService).create(captor.capture());
        assertThat(captor.getValue().getTitle())
                .isEqualTo("Run: " + runId.toString().substring(0, 8));
        assertThat(captor.getValue().getLinkedRunId()).isEqualTo(runId.toString());
    }

    @Test
    void onRunStarted_createFailure_isSwallowedAfterAttemptingCreation() {
        when(runRepository.findById(runId)).thenReturn(Optional.empty());
        when(kanbanService.create(any())).thenThrow(new IllegalStateException("board offline"));

        assertThatCode(() -> creator.onRunStarted(new RunStartedEvent(this, runId, agentId)))
                .doesNotThrowAnyException();

        // The creation was genuinely attempted with a well-formed request.
        ArgumentCaptor<CreateKanbanItemRequest> captor =
                ArgumentCaptor.forClass(CreateKanbanItemRequest.class);
        verify(kanbanService).create(captor.capture());
        assertThat(captor.getValue().getLinkedRunId()).isEqualTo(runId.toString());
    }

    @Test
    void onRunStarted_suppressAutoCard_skipsCardCreation() {
        // Kanban pickup owns card linkage for orchestrator-created runs.
        creator.onRunStarted(new RunStartedEvent(this, runId, agentId, true));

        verifyNoInteractions(runRepository, kanbanService);
    }

    @Test
    void onRunStarted_runAlreadyHasACard_createsNoSecondOne() {
        // A redelivered RunStartedEvent — or a card the review mirror already
        // created for the run — must not stack a second mirror card (M4).
        KanbanItem existing = kanbanItem("item-existing", KanbanStatus.IN_PROGRESS);
        when(kanbanRepository.findByLinkedRunId(runId.toString())).thenReturn(List.of(existing));

        creator.onRunStarted(new RunStartedEvent(this, runId, agentId));

        verify(kanbanService, never()).create(any());
        verifyNoInteractions(runRepository);
    }

    // ---- onRunIteration ----

    @Test
    void onRunIteration_movesOnlyTodoItemsToInProgress() {
        // The admission start signal: mirror cards are born TODO, and the engine
        // publishes RunIterationEvent at admission, so this transition is what
        // moves a queued card's TODO birth to the live column. Only cards still
        // in TODO move — one already IN_PROGRESS stays put.
        KanbanItem todoItem = kanbanItem("item-todo", KanbanStatus.TODO);
        KanbanItem inProgressItem = kanbanItem("item-wip", KanbanStatus.IN_PROGRESS);
        when(kanbanRepository.findByLinkedRunId(runId.toString()))
                .thenReturn(List.of(todoItem, inProgressItem));

        creator.onRunIteration(new RunIterationEvent(this, runId, agentId, 1, 50));

        ArgumentCaptor<String> idCaptor = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<KanbanStatus> statusCaptor = ArgumentCaptor.forClass(KanbanStatus.class);
        verify(kanbanService).transition(idCaptor.capture(), statusCaptor.capture());
        assertThat(idCaptor.getValue()).isEqualTo("item-todo");
        assertThat(statusCaptor.getValue()).isEqualTo(KanbanStatus.IN_PROGRESS);
    }

    @Test
    void onRunIteration_noLinkedItems_performsNoTransition() {
        when(kanbanRepository.findByLinkedRunId(anyString())).thenReturn(List.of());

        creator.onRunIteration(new RunIterationEvent(this, runId, agentId, 1, 50));

        // Lookup used the run id as the linkage key; nothing was moved.
        ArgumentCaptor<String> lookupCaptor = ArgumentCaptor.forClass(String.class);
        verify(kanbanRepository).findByLinkedRunId(lookupCaptor.capture());
        assertThat(lookupCaptor.getValue()).isEqualTo(runId.toString());
        verify(kanbanService, never()).transition(anyString(), any());
    }

    // ---- onRunCompleted ----

    @ParameterizedTest(name = "run {0} → kanban {1}")
    @CsvSource({
            // Defect D8: completed work goes to REVIEW for human sign-off, not
            // straight to DONE — otherwise the review/approval loop is bypassed
            // and the operator only ever sees finished cards.
            "COMPLETED, REVIEW",
            "ABORTED,   CANCELLED",
            "CANCELLED, CANCELLED",
            // F5: failed work must stay visible in the attention column
            // instead of silently vanishing into CANCELLED/Archived.
            // BLOCKED is retired (V52); failed work surfaces in REVIEW for the operator.
            "FAILED,    REVIEW",
            "PAUSED,    REVIEW"        // default branch of the status switch
    })
    void onRunCompleted_transitionsActiveItemToMappedStatus(RunStatus runStatus, KanbanStatus expected) {
        KanbanItem activeItem = kanbanItem("item-active", KanbanStatus.IN_PROGRESS);
        when(kanbanRepository.findByLinkedRunId(runId.toString())).thenReturn(List.of(activeItem));

        creator.onRunCompleted(new RunCompletedEvent(this, runId, agentId, runStatus));

        ArgumentCaptor<KanbanStatus> statusCaptor = ArgumentCaptor.forClass(KanbanStatus.class);
        verify(kanbanService).transition(org.mockito.ArgumentMatchers.eq("item-active"),
                statusCaptor.capture());
        assertThat(statusCaptor.getValue()).isEqualTo(expected);
    }

    @Test
    void onRunCompleted_settlesTodoCardThroughInProgressToReview() {
        // The live regression: a mirror card that never left TODO (run-owned
        // runs never publish RunIterationEvent) made the settlement fail on the
        // illegal TODO -> REVIEW move and the card stayed in TODO forever.
        // The settlement now steps it through IN_PROGRESS first.
        KanbanItem todoItem = kanbanItem("item-todo", KanbanStatus.TODO);
        when(kanbanRepository.findByLinkedRunId(runId.toString())).thenReturn(List.of(todoItem));

        creator.onRunCompleted(new RunCompletedEvent(this, runId, agentId, RunStatus.COMPLETED));

        InOrder ordered = inOrder(kanbanService);
        ordered.verify(kanbanService).transition("item-todo", KanbanStatus.IN_PROGRESS);
        ordered.verify(kanbanService).transition("item-todo", KanbanStatus.REVIEW);
        verifyNoMoreInteractions(kanbanService);
    }

    @Test
    void onRunCompleted_settlesTodoCardThroughInProgressToCancelled() {
        KanbanItem todoItem = kanbanItem("item-todo", KanbanStatus.TODO);
        when(kanbanRepository.findByLinkedRunId(runId.toString())).thenReturn(List.of(todoItem));

        creator.onRunCompleted(new RunCompletedEvent(this, runId, agentId, RunStatus.ABORTED));

        InOrder ordered = inOrder(kanbanService);
        ordered.verify(kanbanService).transition("item-todo", KanbanStatus.IN_PROGRESS);
        ordered.verify(kanbanService).transition("item-todo", KanbanStatus.CANCELLED);
        verifyNoMoreInteractions(kanbanService);
    }

    @Test
    void onRunCompleted_leavesTerminalItemsUntouched() {
        KanbanItem doneItem = kanbanItem("item-done", KanbanStatus.DONE);
        KanbanItem cancelledItem = kanbanItem("item-cancelled", KanbanStatus.CANCELLED);
        when(kanbanRepository.findByLinkedRunId(runId.toString()))
                .thenReturn(List.of(doneItem, cancelledItem));

        creator.onRunCompleted(new RunCompletedEvent(this, runId, agentId, RunStatus.COMPLETED));

        verify(kanbanService, never()).transition(anyString(), any());
        assertThat(doneItem.getStatus()).isEqualTo(KanbanStatus.DONE);
        assertThat(cancelledItem.getStatus()).isEqualTo(KanbanStatus.CANCELLED);
    }

    @Test
    void onRunCompleted_failedRunCopiesRedactedErrorOntoReviewCard() {
        KanbanItem activeItem = kanbanItem("item-active", KanbanStatus.IN_PROGRESS);
        when(kanbanRepository.findByLinkedRunId(runId.toString())).thenReturn(List.of(activeItem));

        creator.onRunCompleted(new RunCompletedEvent(this, runId, agentId, RunStatus.FAILED, null,
                "core failed with key sk-supersecret-1234567890"));

        assertThat(activeItem.getLastError())
                .isNotBlank()
                .doesNotContain("sk-supersecret-1234567890")
                .contains("[REDACTED]");
        verify(kanbanService).transition("item-active", KanbanStatus.REVIEW);
    }

    @Test
    void onRunCompleted_failedRunSummarizesApiErrorJsonForCard() {
        KanbanItem activeItem = kanbanItem("item-active", KanbanStatus.IN_PROGRESS);
        when(kanbanRepository.findByLinkedRunId(runId.toString())).thenReturn(List.of(activeItem));

        String error = "Run " + runId + " failed: {\"name\":\"APIError\",\"data\":{\"message\":"
                + "\"Country, region, or territory not supported\",\"statusCode\":403,"
                + "\"responseHeaders\":{\"set-cookie\":\"__cf_bm=secret\"}}}";
        creator.onRunCompleted(new RunCompletedEvent(this, runId, agentId, RunStatus.FAILED, null, error));

        assertThat(activeItem.getLastError())
                .isEqualTo("The AI service rejected the API key (403). Check Configure → LLM Providers.")
                .doesNotContain("{")
                .doesNotContain("__cf_bm");
        verify(kanbanService).transition("item-active", KanbanStatus.REVIEW);
    }

    @Test
    void onRunCompleted_completedRunClearsLastError() {
        KanbanItem activeItem = kanbanItem("item-active", KanbanStatus.IN_PROGRESS);
        activeItem.setLastError("previous failure");
        when(kanbanRepository.findByLinkedRunId(runId.toString())).thenReturn(List.of(activeItem));

        creator.onRunCompleted(new RunCompletedEvent(this, runId, agentId, RunStatus.COMPLETED));

        assertThat(activeItem.getLastError()).isNull();
        verify(kanbanService).transition("item-active", KanbanStatus.REVIEW);
    }

    @Test
    void onRunCompleted_failedRunTruncatesLongErrorTo500Chars() {
        KanbanItem activeItem = kanbanItem("item-active", KanbanStatus.IN_PROGRESS);
        when(kanbanRepository.findByLinkedRunId(runId.toString())).thenReturn(List.of(activeItem));

        creator.onRunCompleted(new RunCompletedEvent(this, runId, agentId, RunStatus.FAILED,
                null, "x".repeat(800)));

        assertThat(activeItem.getLastError()).hasSize(500);
    }

    @Test
    void onRunCompleted_repositoryFailure_isSwallowed() {
        when(kanbanRepository.findByLinkedRunId(runId.toString()))
                .thenThrow(new IllegalStateException("db down"));

        assertThatCode(() -> creator.onRunCompleted(
                new RunCompletedEvent(this, runId, agentId, RunStatus.COMPLETED)))
                .doesNotThrowAnyException();
        verify(kanbanService, never()).transition(anyString(), any());
    }

    // ---- helpers ----

    private KanbanItem kanbanItem(String id, KanbanStatus status) {
        return KanbanItem.builder()
                .id(id)
                .title("Item " + id)
                .status(status)
                .priority(KanbanPriority.MEDIUM)
                .linkedRunId(runId.toString())
                .build();
    }
}
