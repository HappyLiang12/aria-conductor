package io.aria.conductor.execution.listener;

import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.event.RunCompletedEvent;
import io.aria.conductor.common.event.RunIterationEvent;
import io.aria.conductor.common.event.RunStartedEvent;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.execution.kanban.CreateKanbanItemRequest;
import io.aria.conductor.execution.kanban.KanbanItem;
import io.aria.conductor.execution.kanban.KanbanPriority;
import io.aria.conductor.execution.kanban.KanbanRepository;
import io.aria.conductor.execution.kanban.KanbanService;
import io.aria.conductor.execution.kanban.KanbanStatus;
import io.aria.conductor.execution.security.CredentialRedactor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.List;
import java.util.Locale;
import java.util.concurrent.Executor;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Automatically manages Kanban items in response to run lifecycle events:
 * <ul>
 *   <li>{@link RunStartedEvent}     → creates a TODO mirror item. The card waits
 *       there honestly while the run queues for an admission slot, and — still
 *       carrying a linkedRunId — it never auto-dispatches (TODO stays reserved
 *       for real dispatch intents).</li>
 *   <li>{@link RunIterationEvent}   → transitions TODO → IN_PROGRESS: the engine
 *       publishes the admission start signal the moment the run actually
 *       starts, so the queued card flips to the live column with it</li>
 *   <li>{@link RunCompletedEvent}   → settles the card to REVIEW / CANCELLED,
 *       stepping a card that never left TODO through IN_PROGRESS first</li>
 * </ul>
 *
 * <p>Every method runs AFTER the publisher's transaction commits, in its own
 * transaction: a card mirroring a run is only written once the run row is
 * durable, and a kanban failure can no longer reach back into the run's
 * transaction. Publishers with no transaction of their own (the loop engine,
 * the zombie reaper) must still be mirrored, so every method also falls back to
 * running immediately when no transaction is active.
 *
 * <p>The mirroring work sits inside a {@link TransactionTemplate} instead of a
 * {@code @Transactional} method so the catch can sit outside the transaction
 * boundary. A failure caught inside it — say a card the transition matrix
 * refuses to move — leaves that transaction rollback-only, and its commit then
 * throws {@code UnexpectedRollbackException} from the proxy, past the catch and
 * into the event multicaster. The multicaster stops dispatching on a throw, so
 * that would silently skip every listener registered after this one: the
 * dashboard never hears {@code run.completed} and workflow chains never advance.
 * Rolling back inside the template instead rethrows the original failure here.
 *
 * <p>That work then runs on the {@code kanbanMirrorExecutor}, not on the
 * publisher's thread: an after-commit listener still runs before Spring releases
 * the publisher's connection, so mirroring there would ask the pool for a second
 * connection on a thread that already holds one. A burst of concurrent
 * publishers as large as the pool then deadlocks every connection until the
 * connection timeout and the cards are lost. Handing the work over releases the
 * publisher's connection first; the executor's single thread keeps each run's
 * mirror in publication order.
 */
@Slf4j
@Component
public class RunKanbanAutoCreator {

    private static final int MAX_LAST_ERROR_CHARS = 500;
    private static final Pattern API_ERROR_STATUS =
            Pattern.compile("\"statusCode\"\\s*:\\s*(\\d{3})");
    private static final Pattern API_ERROR_MESSAGE =
            Pattern.compile("\"message\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");

    private final KanbanService kanbanService;
    private final KanbanRepository kanbanRepository;
    private final RunRepository runRepository;
    private final TransactionTemplate mirrorTransaction;
    private final Executor mirrorExecutor;

    public RunKanbanAutoCreator(KanbanService kanbanService,
                                KanbanRepository kanbanRepository,
                                RunRepository runRepository,
                                PlatformTransactionManager transactionManager,
                                @Qualifier("kanbanMirrorExecutor") Executor mirrorExecutor) {
        this.kanbanService = kanbanService;
        this.kanbanRepository = kanbanRepository;
        this.runRepository = runRepository;
        this.mirrorTransaction = new TransactionTemplate(transactionManager);
        this.mirrorTransaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.mirrorExecutor = mirrorExecutor;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onRunStarted(RunStartedEvent event) {
        // Kanban pickup owns card linkage for orchestrator-created runs: it sets
        // linkedRunId on the card it just dispatched, so a duplicate auto-card
        // here would race and double-card the board.
        if (event.isSuppressAutoCard()) {
            log.debug("Skipping auto-card for run {} (suppressAutoCard)", event.getRunId());
            return;
        }
        submitMirror(() -> {
            try {
                mirrorTransaction.executeWithoutResult(status -> createCardFor(event));
            } catch (Exception e) {
                log.warn("Failed to auto-create Kanban item for run {}: {}",
                        event.getRunId(), e.getMessage());
            }
        });
    }

    private void createCardFor(RunStartedEvent event) {
        // One card per run: a redelivered RunStartedEvent — or a card the review
        // mirror already created for this run — must not stack a second mirror.
        List<KanbanItem> existing = kanbanRepository.findByLinkedRunId(event.getRunId().toString());
        if (!existing.isEmpty()) {
            log.debug("Run {} already has {} linked card(s) — skipping the auto-card",
                    event.getRunId(), existing.size());
            return;
        }

        // Use the run's promptSeed as a meaningful title (truncated), and record the
        // approval mode the run was dispatched with: the card face shows the mode the
        // work actually runs under, not a board default.
        Run run = runRepository.findById(event.getRunId()).orElse(null);
        String title = run == null ? null : titleOf(run);
        if (title == null) {
            title = "Run: " + event.getRunId().toString().substring(0, 8);
        }

        CreateKanbanItemRequest request = CreateKanbanItemRequest.builder()
                .title(title)
                // The mirror card is born TODO and waits there honestly while the
                // run queues for an admission slot; the engine's admission start
                // signal (RunIterationEvent) moves it to IN_PROGRESS the moment
                // the run actually starts, and the completion settlement below
                // covers every terminal state (including a card that never left
                // TODO). A linkedRunId still never auto-dispatches.
                .status(KanbanStatus.TODO)
                .priority(KanbanPriority.MEDIUM)
                .linkedRunId(event.getRunId().toString())
                .linkedAgentId(event.getAgentId().toString())
                // Copied verbatim: null mirrors a legacy run just as the run row means ASK.
                .approvalMode(run != null ? run.getApprovalMode() : null)
                .build();
        kanbanService.create(request);
        log.info("Auto-created Kanban item for run: runId={}", event.getRunId());
    }

    /** The run's prompt seed, truncated to the card title budget; null when there is none. */
    private static String titleOf(Run run) {
        String seed = run.getPromptSeed();
        if (seed == null || seed.isBlank()) {
            return null;
        }
        return seed.length() > 60 ? seed.substring(0, 57) + "..." : seed;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onRunIteration(RunIterationEvent event) {
        submitMirror(() -> {
            try {
                mirrorTransaction.executeWithoutResult(status -> startLinkedCards(event));
            } catch (Exception e) {
                log.warn("Failed to auto-transition Kanban item on iteration for run {}: {}",
                        event.getRunId(), e.getMessage());
            }
        });
    }

    private void startLinkedCards(RunIterationEvent event) {
        List<KanbanItem> items = kanbanRepository.findByLinkedRunId(event.getRunId().toString());
        for (KanbanItem item : items) {
            if (item.getStatus() == KanbanStatus.TODO) {
                kanbanService.transition(item.getId(), KanbanStatus.IN_PROGRESS);
                log.info("Auto-transitioned Kanban item {} to IN_PROGRESS for run {}",
                        item.getId(), event.getRunId());
            }
        }
    }

    /**
     * F24 ordering: the card move is queued before the workflow chainer's settle
     * job (which runs at order 100), so the settle always sees the card in REVIEW.
     */
    @org.springframework.core.annotation.Order(0)
    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onRunCompleted(RunCompletedEvent event) {
        submitMirror(() -> {
            try {
                mirrorTransaction.executeWithoutResult(status -> settleLinkedCards(event));
            } catch (Exception e) {
                log.warn("Failed to auto-transition Kanban item on completion for run {}: {}",
                        event.getRunId(), e.getMessage());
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

    private void settleLinkedCards(RunCompletedEvent event) {
        KanbanStatus targetStatus = switch (event.getStatus()) {
            // Defect D8: completed work always stops in REVIEW for human
            // sign-off. Auto-DONE bypassed the review/approval loop (no
            // REVIEW_REQUEST ask, no workspace, nothing to inspect).
            case COMPLETED -> KanbanStatus.REVIEW;
            case ABORTED -> KanbanStatus.CANCELLED;
            case CANCELLED -> KanbanStatus.CANCELLED;
            // F5: failed work stays visible in the attention column instead of
            // silently vanishing into CANCELLED (rendered as "Archived").
            // BLOCKED is retired (V52); failed work surfaces in REVIEW for the operator.
            case FAILED -> KanbanStatus.REVIEW;
            default -> KanbanStatus.REVIEW;
        };
        String lastError = event.getStatus() == RunStatus.FAILED
                ? failureMessage(event) : null;
        List<KanbanItem> items = kanbanRepository.findByLinkedRunId(event.getRunId().toString());
        for (KanbanItem item : items) {
            if (item.getStatus() != KanbanStatus.DONE
                    && item.getStatus() != KanbanStatus.CANCELLED) {
                if (event.getStatus() == RunStatus.FAILED) {
                    item.setLastError(lastError);
                } else if (event.getStatus() == RunStatus.COMPLETED) {
                    item.setLastError(null);
                }
                // A card that never left TODO — created before the IN_PROGRESS
                // birth, or by a path that skipped the start signal — must still
                // settle: TODO -> REVIEW is not a legal direct move, so the card
                // passes through IN_PROGRESS, the column it would have shown had
                // the run started it. Any other unexpected state keeps failing
                // loudly in the transition below.
                if (item.getStatus() == KanbanStatus.TODO) {
                    kanbanService.transition(item.getId(), KanbanStatus.IN_PROGRESS);
                }
                kanbanService.transition(item.getId(), targetStatus);
                log.info("Auto-transitioned Kanban item {} to {} for run {}",
                        item.getId(), targetStatus, event.getRunId());
            }
        }
    }

    private String failureMessage(RunCompletedEvent event) {
        String message = event.getErrorMessage();
        if (message == null || message.isBlank()) {
            message = runRepository.findById(event.getRunId())
                    .map(Run::getErrorMessage)
                    .orElse(null);
        }
        if (message == null || message.isBlank()) {
            return null;
        }
        String redacted = CredentialRedactor.redact(message);
        String summarized = summarizeCardError(redacted);
        return summarized.length() > MAX_LAST_ERROR_CHARS
                ? summarized.substring(0, MAX_LAST_ERROR_CHARS) : summarized;
    }

    static String summarizeCardError(String redacted) {
        boolean looksLikeApiError = redacted.contains("\"name\":\"APIError\"")
                || redacted.contains("\"responseHeaders\":")
                || redacted.contains("\"responseBody\":");
        if (!looksLikeApiError) {
            return redacted;
        }
        Integer status = null;
        Matcher statusMatcher = API_ERROR_STATUS.matcher(redacted);
        if (statusMatcher.find()) {
            status = Integer.parseInt(statusMatcher.group(1));
        }
        String extractedMessage = null;
        Matcher messageMatcher = API_ERROR_MESSAGE.matcher(redacted);
        if (messageMatcher.find()) {
            extractedMessage = messageMatcher.group(1)
                    .replace("\\\"", "\"")
                    .replace("\\n", " ");
        }
        String lower = redacted.toLowerCase(Locale.ROOT);
        String result;
        if ((status != null && (status == 401 || status == 403))
                || lower.contains("invalid api key")
                || lower.contains("unauthorized")
                || lower.contains("forbidden")) {
            result = "The AI service rejected the API key ("
                    + (status != null ? status : 401)
                    + "). Check Configure → LLM Providers.";
        } else if (status != null && (status == 408 || status == 504)) {
            result = "The run timed out before it could finish.";
        } else if (status != null && status >= 500 && status <= 599) {
            result = "The AI service is temporarily unavailable ("
                    + status + "). Try again shortly.";
        } else if (extractedMessage != null && !extractedMessage.isBlank()) {
            result = "The AI service returned an error"
                    + (status != null ? " (" + status + ")" : "")
                    + ": " + extractedMessage;
        } else {
            result = "The AI service returned an error. Check Configure → LLM Providers.";
        }
        return result.length() > MAX_LAST_ERROR_CHARS
                ? result.substring(0, MAX_LAST_ERROR_CHARS) : result;
    }
}
