package io.aria.conductor.execution.kanban;

import io.aria.conductor.agent.eligibility.AgentPickupEligibility;
import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.event.KanbanItemCreatedEvent;
import io.aria.conductor.common.event.KanbanItemTransitionedEvent;
import io.aria.conductor.common.exception.PickupRejectedException;
import io.aria.conductor.common.exception.ResourceNotFoundException;
import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.execution.repository.ApprovalRepository;
import lombok.extern.slf4j.Slf4j;
import org.slf4j.MDC;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.EnumMap;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * CRUD + lifecycle service for {@link KanbanItem}.
 *
 * <p>Status transitions are validated via {@link #isValidTransition}; invalid
 * transitions throw {@link IllegalArgumentException} (mapped to HTTP 400 by
 * the global exception handler). {@link #create} validates its birth state and
 * its links the same way. Two move targets reject with a structured 409 instead:
 * DONE while the linked run is still active, and REVIEW while the link cannot be
 * parsed — the review ask is keyed on it. Create answers 409 for an ineligible
 * dispatch target.
 */
@Slf4j
@Service
public class KanbanService {

    private static final Map<KanbanStatus, Set<KanbanStatus>> ALLOWED_TRANSITIONS;

    static {
        EnumMap<KanbanStatus, Set<KanbanStatus>> map = new EnumMap<>(KanbanStatus.class);
        map.put(KanbanStatus.BACKLOG, EnumSet.of(KanbanStatus.TODO, KanbanStatus.CANCELLED));
        map.put(KanbanStatus.TODO, EnumSet.of(KanbanStatus.IN_PROGRESS, KanbanStatus.BACKLOG, KanbanStatus.CANCELLED));
        map.put(KanbanStatus.IN_PROGRESS, EnumSet.of(KanbanStatus.TODO, KanbanStatus.BACKLOG,
                KanbanStatus.REVIEW, KanbanStatus.DONE, KanbanStatus.CANCELLED));
        map.put(KanbanStatus.REVIEW, EnumSet.of(KanbanStatus.IN_PROGRESS, KanbanStatus.TODO,
                KanbanStatus.DONE, KanbanStatus.CANCELLED));
        // DONE is re-doable (operator defect D3): redo re-enters the flow at
        // Backlog or Todo and must be dispatched again explicitly — a finished
        // card never jumps straight back into execution.
        map.put(KanbanStatus.DONE, EnumSet.of(KanbanStatus.BACKLOG, KanbanStatus.TODO));
        map.put(KanbanStatus.CANCELLED, EnumSet.noneOf(KanbanStatus.class));
        // BLOCKED is retired: no outgoing transitions; V52 migrated rows to REVIEW.
        ALLOWED_TRANSITIONS = map;
    }

    /**
     * Statuses a card may be BORN in: exactly the ones the state machine can
     * leave and the board can display. CANCELLED is terminal and DONE is a
     * completion, not an origin; BLOCKED is retired (V52 migrated its rows to
     * REVIEW), has no {@link #ALLOWED_TRANSITIONS} entry and no board column, so
     * a card born there would be invisible and permanently stuck.
     */
    private static final Set<KanbanStatus> CREATABLE_STATUSES = EnumSet.of(
            KanbanStatus.BACKLOG, KanbanStatus.TODO, KanbanStatus.IN_PROGRESS, KanbanStatus.REVIEW);

    private final KanbanRepository repository;
    private final ApplicationEventPublisher eventPublisher;
    private final RunRepository runRepository;
    private final ApprovalRepository approvalRepository;
    private final AgentRepository agentRepository;
    private final AgentPickupEligibility eligibility;

    public KanbanService(KanbanRepository repository,
                         ApplicationEventPublisher eventPublisher,
                         RunRepository runRepository,
                         ApprovalRepository approvalRepository,
                         AgentRepository agentRepository,
                         AgentPickupEligibility eligibility) {
        this.repository = repository;
        this.eventPublisher = eventPublisher;
        this.runRepository = runRepository;
        this.approvalRepository = approvalRepository;
        this.agentRepository = agentRepository;
        this.eligibility = eligibility;
    }

    @Transactional
    public KanbanItem create(CreateKanbanItemRequest request) {
        MDC.put("operation", "kanban.create");
        long start = System.currentTimeMillis();
        try {
            validateCreate(request);
            KanbanItem item = KanbanItem.builder()
                    .title(request.getTitle())
                    .description(request.getDescription())
                    .status(request.getStatus() != null ? request.getStatus() : KanbanStatus.TODO)
                    .priority(request.getPriority() != null ? request.getPriority() : KanbanPriority.MEDIUM)
                    .assignee(request.getAssignee())
                    .labels(request.getLabels())
                    .linkedRunId(request.getLinkedRunId())
                    .linkedAgentId(request.getLinkedAgentId())
                    .agentTemplateId(request.getAgentTemplateId())
                    .approvalMode(request.getApprovalMode())
                    .build();

            KanbanItem saved = repository.save(item);
            MDC.put("entityId", saved.getId());
            log.info("Kanban item created successfully, duration={}ms", System.currentTimeMillis() - start);
            eventPublisher.publishEvent(new KanbanItemCreatedEvent(
                    this, saved.getId(), saved.getTitle(),
                    saved.getPriority() != null ? saved.getPriority().name() : "MEDIUM"));
            return saved;
        } finally {
            MDC.remove("operation");
            MDC.remove("entityId");
        }
    }

    @Transactional
    public KanbanItem update(String id, UpdateKanbanItemRequest request) {
        KanbanItem item = findOrThrow(id);

        // A dispatched card's approval mode is frozen: dispatch copied the
        // recorded value onto the linked run, and a later card edit would make
        // the card claim an authority that run never had (the dashboard's
        // "locked" badge is this invariant's UI mirror). The guard runs before
        // any field is written, so a rejected request stages nothing. Echoing
        // the recorded mode is a no-op, not a change — a full-form PUT must not
        // bounce — and blank links are legitimately "no run". A legacy card
        // with no recorded mode means ASK, so an echoed explicit ASK is a no-op
        // too rather than a 409.
        ApprovalMode existingMode = item.getApprovalMode() == null
                ? ApprovalMode.ASK : item.getApprovalMode();
        if (request.getApprovalMode() != null
                && hasLinkedRun(item)
                && request.getApprovalMode() != existingMode) {
            String linkedRunId = item.getLinkedRunId();
            throw new PickupRejectedException("APPROVAL_MODE_LOCKED",
                    "Cannot change the approval mode after dispatch: card " + id
                            + " is linked to run " + linkedRunId
                            + ". Send the card back to Todo and dispatch again to use "
                            + request.getApprovalMode() + ".",
                    Map.of("linkedRunId", linkedRunId,
                            "approvalMode", existingMode.name()));
        }

        if (request.getTitle() != null) item.setTitle(request.getTitle());
        if (request.getDescription() != null) item.setDescription(request.getDescription());
        if (request.getPriority() != null) item.setPriority(request.getPriority());
        if (request.getAssignee() != null) item.setAssignee(request.getAssignee());
        if (request.getLabels() != null) item.setLabels(request.getLabels());
        if (request.getApprovalMode() != null) item.setApprovalMode(request.getApprovalMode());

        return repository.save(item);
    }

    /** A blank link is legitimately "no run" throughout the card layer. */
    private static boolean hasLinkedRun(KanbanItem item) {
        return item.getLinkedRunId() != null && !item.getLinkedRunId().isBlank();
    }

    /**
     * One card, enriched exactly like the list rows (F24): the decision surfaces
     * derive "needs a human" from {@code pendingAskCount}, so a GET that omitted it
     * made an ask-ful REVIEW card look settled.
     */
    @Transactional(readOnly = true)
    public KanbanItem get(String id) {
        KanbanItem item = findOrThrow(id);
        enrich(List.of(item));
        return item;
    }

    /**
     * @param status optional status filter; {@code null} returns every item
     */
    @Transactional(readOnly = true)
    public List<KanbanItem> list(KanbanStatus status) {
        List<KanbanItem> items = status == null ? repository.findAll() : repository.findByStatus(status);
        enrich(items);
        return items;
    }

    /**
     * Adds the derived, non-persisted fields every card view reads: the open-ask
     * count and the linked run's outcome class. Shared by {@link #get(String)} and
     * {@link #list(KanbanStatus)} so the two wire shapes cannot drift.
     */
    private void enrich(List<KanbanItem> items) {
        if (items.isEmpty()) {
            return;
        }
        List<Object[]> counts = approvalRepository.countPendingByKanbanItemIds(
                items.stream().map(KanbanItem::getId).toList());
        Map<String, Long> byItem = new HashMap<>();
        counts.forEach(row -> byItem.put((String) row[0], (Long) row[1]));
        items.forEach(item -> item.setPendingAskCount(byItem.getOrDefault(item.getId(), 0L).intValue()));

        List<UUID> linkedRunIds = items.stream()
                .map(KanbanItem::getLinkedRunId)
                .filter(linkedRunId -> linkedRunId != null && !linkedRunId.isBlank())
                .map(linkedRunId -> {
                    try {
                        return UUID.fromString(linkedRunId);
                    } catch (IllegalArgumentException e) {
                        return null; // a corrupt link is history, not an outcome
                    }
                })
                .filter(Objects::nonNull)
                .distinct()
                .toList();
        Map<UUID, RunStatus> statuses = linkedRunIds.isEmpty() ? Map.of()
                : runRepository.findAllById(linkedRunIds).stream()
                        .collect(Collectors.toMap(Run::getId, Run::getStatus));
        items.forEach(item -> {
            RunStatus runStatus = item.getLinkedRunId() == null ? null : parseStatusOrNull(statuses, item.getLinkedRunId());
            item.setRunOutcome(runOutcome(runStatus));
        });
    }

    /** The four display classes of a linked run; UNKNOWN when there is no resolvable run. */
    static String runOutcome(RunStatus status) {
        if (status == null) {
            return "UNKNOWN";
        }
        return switch (status) {
            case COMPLETED -> "COMPLETED";
            case FAILED -> "FAILED";
            case CANCELLED, ABORTED -> "CANCELLED";
            case RUNNING, PENDING, INITIALIZING, PAUSED, WAITING_INPUT -> "ACTIVE";
        };
    }

    private static RunStatus parseStatusOrNull(Map<UUID, RunStatus> statuses, String linkedRunId) {
        try {
            return statuses.get(UUID.fromString(linkedRunId));
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    @Transactional
    public KanbanItem transition(String id, KanbanStatus toStatus) {
        MDC.put("operation", "kanban.transition");
        MDC.put("entityId", id);
        long start = System.currentTimeMillis();
        try {
            KanbanItem item = findOrThrow(id);
            KanbanStatus from = item.getStatus();

            if (!isValidTransition(from, toStatus)) {
                throw new IllegalArgumentException(
                        "Invalid kanban transition: " + from + " -> " + toStatus);
            }

            // Both guards run BEFORE the status changes, so a rejection always
            // leaves the card where it was.
            if (toStatus == KanbanStatus.DONE && item.getLinkedRunId() != null
                    && !isSettledNativeAskCard(item.getId())) {
                guardLinkedRunNotActive(item.getLinkedRunId());
            }
            if (toStatus == KanbanStatus.REVIEW) {
                guardReviewLinkParseable(item.getLinkedRunId());
            }

            item.setStatus(toStatus);
            KanbanItem saved = repository.save(item);
            log.info("Kanban item transitioned {} -> {}, duration={}ms",
                    from, toStatus, System.currentTimeMillis() - start);
            eventPublisher.publishEvent(new KanbanItemTransitionedEvent(
                    this, saved.getId(), from.name(), toStatus.name()));
            return saved;
        } finally {
            MDC.remove("operation");
            MDC.remove("entityId");
        }
    }

    /**
     * Ask-only reopen of a card its run cancelled when an ask was denied. The
     * public matrix keeps CANCELLED terminal (an operator's cancel must not be
     * undoable through the normal transition route); the review-card mirror uses
     * this seam when the still-active run asks again, so the deny and the retry
     * stay on one card instead of stacking a DONE twin beside the cancelled one.
     */
    @Transactional
    KanbanItem reopenCancelledForAsk(String id) {
        KanbanItem item = findOrThrow(id);
        if (item.getStatus() != KanbanStatus.CANCELLED) {
            throw new IllegalArgumentException(
                    "Ask reopen requires a CANCELLED card, was " + item.getStatus());
        }
        item.setStatus(KanbanStatus.REVIEW);
        KanbanItem saved = repository.save(item);
        eventPublisher.publishEvent(new KanbanItemTransitionedEvent(
                this, saved.getId(), KanbanStatus.CANCELLED.name(), KanbanStatus.REVIEW.name()));
        log.info("Kanban item reopened for a new ask: id={}", id);
        return saved;
    }

    @Transactional
    public void delete(String id) {
        KanbanItem item = findOrThrow(id);
        repository.delete(item);
        log.info("Kanban item deleted: id={}", id);
    }

    /**
     * Create-path validation. A malformed or non-creatable birth state is a bad
     * request (400); an ineligible dispatch target is a state conflict (409).
     * A rejection stages nothing: no card is saved and no {@code lastError} is
     * written — the 409 body carries the reason for a synchronous caller.
     */
    private void validateCreate(CreateKanbanItemRequest request) {
        KanbanStatus status = request.getStatus();
        if (status != null && !CREATABLE_STATUSES.contains(status)) {
            throw new IllegalArgumentException("INVALID_BIRTH_STATUS: a card cannot be created in " + status);
        }
        if (isDispatchIntent(request)) {
            validateDispatchTarget(request.getLinkedAgentId());
        } else {
            validateRunLink(request.getLinkedRunId());
        }
    }

    /**
     * A dispatch intent is a create that requests work rather than describing an
     * existing run: only a blank linkedRunId qualifies. It matters because
     * {@code RunKanbanAutoCreator.onRunStarted} creates a card for EVERY run,
     * Aria's own included — applying eligibility there would reject Aria's run
     * cards, since Aria is a RESERVED_OPERATOR_AGENT.
     */
    private static boolean isDispatchIntent(CreateKanbanItemRequest request) {
        String runLink = request.getLinkedRunId();
        return runLink == null || runLink.isBlank();
    }

    private void validateRunLink(String runLink) {
        UUID runId;
        try {
            runId = UUID.fromString(runLink);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("INVALID_RUN_LINK: linkedRunId is not a UUID: " + runLink);
        }
        if (runRepository.findById(runId).isEmpty()) {
            throw new IllegalArgumentException("INVALID_RUN_LINK: no run with id " + runId);
        }
    }

    private void validateDispatchTarget(String agentLink) {
        if (agentLink == null || agentLink.isBlank()) {
            return; // Aria auto-assigns at pickup time.
        }
        Agent agent = agentRepository.findById(UUID.fromString(agentLink)).orElse(null);
        if (agent == null) {
            throw new PickupRejectedException("AGENT_NOT_ELIGIBLE",
                    "Agent not found with id: " + agentLink, Map.of("agentId", agentLink));
        }
        AgentPickupEligibility.Evaluation evaluation = eligibility.evaluate(agent);
        if (!evaluation.eligible()) {
            Map<String, Object> details = new LinkedHashMap<>();
            details.put("agentId", agentLink);
            details.put("reasons", evaluation.reasons().stream().map(Enum::name).toList());
            throw new PickupRejectedException("AGENT_NOT_ELIGIBLE",
                    "Agent " + agent.getName() + " cannot receive a card: " + evaluation.reasons(), details);
        }
    }

    /**
     * Refuse DONE while the linked run is still active. Active includes PAUSED:
     * a paused run has not finished, and letting the card reach Done would orphan
     * it (cancel is the only path that terminates a paused run, and Done skips it).
     * It also includes WAITING_INPUT: a run parked for operator input holds its
     * runtime and is still answerable, so Done would orphan it the same way.
     *
     * <p>An unparseable link is history, not an active run — allowing DONE keeps a
     * blemished card closable rather than permanently stuck. A missing run is
     * likewise nothing to guard. A repository failure is NOT swallowed: silently
     * permitting DONE on an unreadable link is how an active run gets orphaned.
     */
    void guardLinkedRunNotActive(String linkedRunId) {
        UUID runId;
        try {
            runId = UUID.fromString(linkedRunId);
        } catch (IllegalArgumentException e) {
            log.warn("Could not verify linked run status: {}", e.getMessage());
            return;
        }
        runRepository.findById(runId).ifPresent(run -> {
            RunStatus status = run.getStatus();
            if (status == RunStatus.PENDING
                    || status == RunStatus.INITIALIZING
                    || status == RunStatus.RUNNING
                    || status == RunStatus.PAUSED
                    || status == RunStatus.WAITING_INPUT) {
                throw new PickupRejectedException("LINKED_RUN_ACTIVE",
                        "Cannot move to Done: linked run " + runId + " is still " + status
                                + ". Complete or cancel the run first.",
                        Map.of("runId", runId.toString(), "runStatus", status.name()));
            }
        });
    }

    /**
     * D7 ruling (R-RFUX3): a card mirroring a settled native ask is exempt from
     * the run-active guard — the ask's decision IS the card's outcome (approved
     * reaches Done), and a tool-call ask is raised while its run is still active,
     * so the guard would otherwise keep its card in Review forever. A PENDING
     * native ask keeps the guard: the decision surface is still live. LEGACY_GATE
     * asks never exempt — their decisions belong to the card layer's own flows —
     * and a card with no linked ask is an ordinary run card, guarded as before.
     */
    private boolean isSettledNativeAskCard(String cardId) {
        boolean settled = false;
        for (Approval approval : approvalRepository.findByKanbanItemId(cardId)) {
            if (approval.getSource() != ApprovalSource.ACP_PERMISSION) {
                continue;
            }
            if (approval.getStatus() == ApprovalStatus.PENDING) {
                return false;
            }
            settled = true;
        }
        return settled;
    }

    /**
     * Refuse REVIEW while the link cannot be parsed: the review ask is keyed on the
     * linked run, so moving a blemished card here would leave its status changed with
     * no decision surface. The link is therefore parsed before the move. A blank link
     * is not guarded — it is legitimately "no run", and no ask is expected for it.
     */
    private void guardReviewLinkParseable(String linkedRunId) {
        if (linkedRunId == null || linkedRunId.isBlank()) {
            return;
        }
        try {
            UUID.fromString(linkedRunId);
        } catch (IllegalArgumentException e) {
            throw new PickupRejectedException("CORRUPT_RUN_LINK",
                    "Cannot move to Review: linked run id " + linkedRunId
                            + " is not a UUID, so no review ask can attach to the card."
                            + " Send the card back to Todo for a fresh run, or close it.",
                    Map.of("linkedRunId", linkedRunId));
        }
    }

    boolean isValidTransition(KanbanStatus from, KanbanStatus to) {
        if (from == null || to == null) return false;
        if (from == to) return false;
        Set<KanbanStatus> allowed = ALLOWED_TRANSITIONS.get(from);
        return allowed != null && allowed.contains(to);
    }

    private KanbanItem findOrThrow(String id) {
        return repository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("KanbanItem", id));
    }
}
