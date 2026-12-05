package io.aria.conductor.aria.controller;

import io.aria.conductor.agent.repository.AuditEventRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.aria.dto.ConversationListItem;
import io.aria.conductor.aria.dto.ConversationSummary;
import io.aria.conductor.aria.dto.TimelineEntry;
import io.aria.conductor.aria.repository.ConversationRunRepository;
import io.aria.conductor.aria.service.AriaService;
import io.aria.conductor.aria.service.RunFailureReason;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.common.model.SessionTrajectory;
import io.aria.conductor.common.model.ToolCall;
import io.aria.conductor.common.model.ToolCallStatus;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.execution.repository.SessionTrajectoryRepository;
import io.aria.conductor.execution.repository.ToolCallRepository;
import io.aria.conductor.execution.security.OperatorAuthorityResolver;
import io.aria.conductor.execution.security.OperatorSessionService;
import io.aria.conductor.execution.telemetry.RunTelemetryService;
import jakarta.servlet.http.HttpServletRequest;
import lombok.extern.slf4j.Slf4j;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

@Slf4j
@RestController
@RequestMapping("/api/v1/aria/conversations")
public class AriaConversationController {

    private final RunRepository runRepository;
    private final ConversationRunRepository conversationRunRepository;
    private final SessionTrajectoryRepository trajectoryRepository;
    private final AuditEventRepository auditEventRepository;
    private final ToolCallRepository toolCallRepository;
    private final AriaService ariaService;
    private final io.aria.conductor.agent.service.RunService runService;
    private final ApprovalRepository approvalRepository;
    /** Issue #166: the live turns that have no run to replay them. */
    private final io.aria.conductor.aria.persistence.AriaLiveTranscriptRepository liveTranscripts;
    private final OperatorAuthorityResolver operatorAuthority;

    public AriaConversationController(RunRepository runRepository,
                                       ConversationRunRepository conversationRunRepository,
                                       SessionTrajectoryRepository trajectoryRepository,
                                       AuditEventRepository auditEventRepository,
                                       ToolCallRepository toolCallRepository,
                                       AriaService ariaService,
                                       io.aria.conductor.agent.service.RunService runService,
                                       ApprovalRepository approvalRepository,
                                       io.aria.conductor.aria.persistence.AriaLiveTranscriptRepository liveTranscripts,
                                       OperatorAuthorityResolver operatorAuthority) {
        this.runRepository = runRepository;
        this.conversationRunRepository = conversationRunRepository;
        this.trajectoryRepository = trajectoryRepository;
        this.auditEventRepository = auditEventRepository;
        this.toolCallRepository = toolCallRepository;
        this.ariaService = ariaService;
        this.runService = runService;
        this.approvalRepository = approvalRepository;
        this.liveTranscripts = liveTranscripts;
        this.operatorAuthority = operatorAuthority;
    }

    /**
     * A decision the conversation's in-flight run is waiting on, shaped for the
     * chat's own cards (H1). The card reads the ask by id for its arguments, so
     * this carries only what the card needs to exist: the tool identity, the
     * tier the chip shows, the offered options and the ask's kind.
     */
    public record ActiveRunApproval(UUID approvalId, String toolName, String riskTier, Instant expiresAt,
                                    String optionsJson, String source, String askType,
                                    String content, String contextMd) {
    }

    /** The run a conversation still has in flight and the decisions parked on it. */
    public record ActiveRun(UUID runId, RunStatus status, List<ActiveRunApproval> approvals) {
    }

    /**
     * The run this conversation still has in flight, with the decisions it waits
     * on — the read a reload used to lack (H1).
     *
     * <p>The timeline endpoint holds settled turns only, so a client that opened
     * a conversation while its run was RUNNING (a pending approval blocks the
     * run, it does not end it) drew no working state, no Stop and no card, while
     * the top bar still counted the run and its decision. This read is the seam
     * that lets the page restore that state without inventing it: the newest
     * non-terminal run of the conversation and its PENDING asks.
     *
     * <p>CLARIFICATION and tool-call APPROVAL asks are both returned (the chat
     * renders them as its question and approval cards); a chain-scoped
     * FINAL_REVIEW and the legacy REVIEW_REQUEST are not run-level cards, so
     * they are not returned here. A settled ask is history, not a decision.
     *
     * <p>204 means "nothing in flight" — the same empty answer the sibling
     * conversation reads use, so an idle conversation is not an error.
     */
    @GetMapping("/{conversationId}/active-run")
    public ResponseEntity<ActiveRun> getActiveRun(@PathVariable String conversationId) {
        Run active = null;
        for (Run run : runRepository.findByConversationIdOrderByCreatedAtAsc(conversationId)) {
            RunStatus status = run.getStatus();
            if (status == RunStatus.PENDING || status == RunStatus.RUNNING
                    || status == RunStatus.WAITING_INPUT) {
                active = run;
            }
        }
        if (active == null) {
            return ResponseEntity.noContent().build();
        }
        List<ActiveRunApproval> approvals = approvalRepository.findByRunId(active.getId()).stream()
                .filter(approval -> approval.getStatus() == ApprovalStatus.PENDING)
                .filter(approval -> approval.getAskType() == Approval.AskType.APPROVAL
                        || approval.getAskType() == Approval.AskType.QUESTION)
                .map(approval -> new ActiveRunApproval(approval.getId(), approval.getToolName(),
                        approval.getRiskTier(), approval.getExpiresAt(), approval.getOptionsJson(),
                        approval.getSource() != null ? approval.getSource().name() : null,
                        approval.getAskType() != null ? approval.getAskType().name() : null,
                        approval.getContent(), approval.getContextMd()))
                .toList();
        return ResponseEntity.ok(new ActiveRun(active.getId(), active.getStatus(), approvals));
    }

    /**
     * The same authority decision the other operator-gated controllers make: 403 for a worker
     * credential (or a forged cookie mutation), 401 with no verifiable identity. Null means the
     * caller is the operator; call this before any side effect.
     */
    private ResponseEntity<Object> rejectNonOperator(HttpServletRequest request, String action,
                                                     String surface) {
        try {
            operatorAuthority.resolveOperator(request, true);
        } catch (OperatorSessionService.ForbiddenMutationException e) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("error", refusal(action, surface)));
        } catch (SecurityException e) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(Map.of("error", refusal(action, surface)));
        }
        return null;
    }

    private static String refusal(String action, String surface) {
        return "Operator authority required: " + action + " is an operator decision. " + surface;
    }

    /** The longest title the switcher shows before clipping; one line, first prompt. */
    private static final int TITLE_MAX_CHARS = 60;

    /**
     * The conversation switcher: one row per conversation, newest activity first.
     * A conversation's title is the first non-blank prompt it was started with;
     * an id whose runs carry no seed reads as "Untitled".
     */
    @GetMapping
    public ResponseEntity<List<ConversationListItem>> listConversations(
            @RequestParam(defaultValue = "50") int limit) {
        int capped = Math.max(1, Math.min(limit, 100));
        List<RunRepository.ConversationAggregate> aggregates =
                runRepository.findConversationAggregates(PageRequest.of(0, capped));
        if (aggregates.isEmpty()) {
            return ResponseEntity.ok(List.of());
        }

        List<String> conversationIds = aggregates.stream()
                .map(RunRepository.ConversationAggregate::getConversationId)
                .toList();
        Map<String, String> firstSeeds = new HashMap<>();
        for (Run run : runRepository.findByConversationIdInOrderByCreatedAtAsc(conversationIds)) {
            String seed = run.getPromptSeed();
            if (seed != null && !seed.isBlank()) {
                firstSeeds.putIfAbsent(run.getConversationId(), seed);
            }
        }

        List<ConversationListItem> items = aggregates.stream()
                .map(aggregate -> ConversationListItem.builder()
                        .conversationId(aggregate.getConversationId())
                        .title(titleOf(firstSeeds.get(aggregate.getConversationId())))
                        .lastMessageAt(aggregate.getLastMessageAt())
                        .runCount(aggregate.getRunCount())
                        .build())
                .toList();
        return ResponseEntity.ok(items);
    }

    static String titleOf(String promptSeed) {
        if (promptSeed == null) {
            return "Untitled";
        }
        String firstLine = promptSeed.strip().split("\\R", 2)[0].strip();
        if (firstLine.isEmpty()) {
            return "Untitled";
        }
        return firstLine.length() > TITLE_MAX_CHARS
                ? firstLine.substring(0, TITLE_MAX_CHARS) + "…"
                : firstLine;
    }

    /**
     * Return the most recent conversation, or 204 if none exist.
     */
    @GetMapping("/latest")
    public ResponseEntity<ConversationSummary> getLatest() {
        List<Run> allRuns = runRepository.findAll();
        // Find the most recent run that has a non-null conversationId
        Run latest = allRuns.stream()
                .filter(r -> r.getConversationId() != null && !r.getConversationId().isBlank())
                .max(Comparator.comparing(Run::getCreatedAt))
                .orElse(null);

        if (latest == null) {
            return ResponseEntity.noContent().build();
        }

        String conversationId = latest.getConversationId();
        List<Run> conversationRuns = runRepository.findByConversationIdOrderByCreatedAtAsc(conversationId);

        ConversationSummary summary = ConversationSummary.builder()
                .conversationId(conversationId)
                .lastMessageAt(latest.getCreatedAt())
                .runCount(conversationRuns.size())
                .build();

        return ResponseEntity.ok(summary);
    }

    /**
     * Return the full timeline of messages for a conversation, aggregated across all its runs.
     */
    @GetMapping("/{conversationId}")
    public ResponseEntity<List<TimelineEntry>> getTimeline(@PathVariable String conversationId) {
        List<Run> runs = runRepository.findByConversationIdOrderByCreatedAtAsc(conversationId);

        List<UUID> runIds = runs.stream().map(Run::getId).toList();
        // A conversation with no runs may still have live transcripts; it asks no run query.
        List<SessionTrajectory> trajectories = runIds.isEmpty()
                ? List.of()
                : trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(runIds);

        // The repository returns trajectories globally ordered by turnNumber; grouping
        // preserves that within-run order for each run.
        Map<UUID, List<SessionTrajectory>> trajectoriesByRun = trajectories.stream()
                .collect(Collectors.groupingBy(SessionTrajectory::getRunId));

        // Assemble per run, in runs order (createdAt asc): a FAILED run's synthetic
        // error entry lands directly after that run's messages, never after a later run's.
        // Each entry carries its run's createdAt as the merge key (issue #166): live turns
        // with no run are interleaved by their own timestamp, and a stable sort keeps every
        // run's entries together in the order they were assembled.
        List<TimelineEntry> timeline = new ArrayList<>();
        List<Instant> timelineAt = new ArrayList<>();
        for (Run run : runs) {
            // One read per run: the tool status of a restored tool row lives on its
            // tool_calls row, keyed by the deterministic id derived from the raw id.
            Map<UUID, ToolCallStatus> statusByRowId = new HashMap<>();
            List<ToolCall> calls = toolCallRepository.findByRunId(run.getId());
            for (ToolCall call : calls) {
                statusByRowId.put(call.getId(), call.getStatus());
            }
            Set<UUID> trajectoryCallRows = new HashSet<>();
            Set<UUID> trajectoryResultRows = new HashSet<>();
            for (SessionTrajectory t : trajectoriesByRun.getOrDefault(run.getId(), List.of())) {
                String rawToolCallId = t.getToolCallId() != null && !t.getToolCallId().isBlank()
                        ? t.getToolCallId()
                        : null;
                // Only a present tool_calls row yields a status. A row with no matching
                // call leaves both fields absent rather than guessing a success. The row id
                // is the producer's own derivation, shared rather than re-stated.
                ToolCallStatus status = rawToolCallId != null
                        ? statusByRowId.get(RunTelemetryService.toolCallRowId(run.getId(), rawToolCallId))
                        : null;
                if (rawToolCallId != null) {
                    UUID rowId = RunTelemetryService.toolCallRowId(run.getId(), rawToolCallId);
                    if (t.getContent() != null && t.getContent().startsWith("tool_call:")) {
                        trajectoryCallRows.add(rowId);
                    } else {
                        trajectoryResultRows.add(rowId);
                    }
                }
                timeline.add(TimelineEntry.builder()
                        .role(t.getRole())
                        .content(t.getContent())
                        .timestamp(t.getCreatedAt())
                        .runId(t.getRunId().toString())
                        .toolCallId(rawToolCallId)
                        .toolStatus(status != null ? status.name() : null)
                        .build());
                timelineAt.add(run.getCreatedAt());
            }
            // A recorded tool call without a trajectory row must not vanish on reload.
            // The live path records the tool_calls row even when it cannot write the
            // trajectory pair, so replay the pair from that audit row.
            for (ToolCall call : calls) {
                String toolName = call.getToolName() != null && !call.getToolName().isBlank()
                        ? call.getToolName()
                        : "tool";
                String arguments = call.getArguments();
                String toolCallId = call.getId().toString();
                String status = call.getStatus() != null ? call.getStatus().name() : null;
                if (!trajectoryCallRows.contains(call.getId())) {
                    addTimeline(timeline, timelineAt, run.getCreatedAt(), TimelineEntry.builder()
                            .role("tool")
                            .content("tool_call: " + toolName
                                    + (arguments == null || arguments.isBlank() ? "" : " " + arguments))
                            .timestamp(call.getCreatedAt())
                            .runId(run.getId().toString())
                            .toolCallId(toolCallId)
                            .toolStatus(status)
                            .build());
                }
                boolean terminal = call.getStatus() != null
                        && call.getStatus() != ToolCallStatus.EXECUTING
                        && call.getStatus() != ToolCallStatus.PENDING;
                String result = call.getResult();
                if (terminal && result != null && !result.isBlank()
                        && !trajectoryResultRows.contains(call.getId())) {
                    addTimeline(timeline, timelineAt, run.getCreatedAt(), TimelineEntry.builder()
                            .role("tool")
                            .content(result)
                            .timestamp(call.getCreatedAt() != null
                                    ? call.getCreatedAt().plusMillis(1) : null)
                            .runId(run.getId().toString())
                            .toolCallId(toolCallId)
                            .toolStatus(status)
                            .build());
                }
            }
            // A failed run that died before producing any trajectory would otherwise be
            // invisible in the timeline; add one synthetic error entry per FAILED run.
            if (run.getStatus() == RunStatus.FAILED) {
                timeline.add(TimelineEntry.builder()
                        .role("assistant")
                        .content("回合執行失敗：" + RunFailureReason.clip(run.getErrorMessage()))
                        .timestamp(run.getCompletedAt() != null ? run.getCompletedAt() : run.getUpdatedAt())
                        .runId(run.getId().toString())
                        .error(true)
                        .retryPrompt(run.getPromptSeed())
                        .build());
                timelineAt.add(run.getCreatedAt());
            }
        }

        // Issue #166: a live turn the first loop answered without dispatching has no run;
        // its stored transcript is the only replay of it.
        for (io.aria.conductor.aria.persistence.AriaLiveTranscriptEntity live :
                liveTranscripts.findByConversationIdOrderByCreatedAtAsc(conversationId)) {
            timeline.add(TimelineEntry.builder()
                    .role(live.getRole())
                    .content(live.getContent())
                    .timestamp(live.getCreatedAt())
                    .build());
            timelineAt.add(live.getCreatedAt());
        }
        List<Integer> order = new ArrayList<>();
        for (int i = 0; i < timeline.size(); i++) {
            order.add(i);
        }
        order.sort((a, b) -> {
            Instant atA = timelineAt.get(a);
            Instant atB = timelineAt.get(b);
            int byTime = (atA == null ? Instant.EPOCH : atA)
                    .compareTo(atB == null ? Instant.EPOCH : atB);
            return byTime != 0 ? byTime : Integer.compare(a, b);
        });
        List<TimelineEntry> merged = new ArrayList<>(timeline.size());
        for (int index : order) {
            merged.add(timeline.get(index));
        }

        return ResponseEntity.ok(merged);
    }

    /**
     * Clear a conversation: cancel the runs that are running, pending or parked on input,
     * purge its transcript (trajectories, tool calls, audit log entries), then detach every
     * run that still carries the conversation id ({@code conversation_id = null}). Returns
     * 404 if no runs found for the conversationId.
     * <p>
     * The cancel set is exactly RUNNING / PENDING / WAITING_INPUT, which is what the loop
     * below does: a PAUSED run is not cancelled (a pre-existing gap, recorded as a follow-up
     * rather than widened here) and a terminal run is not relabelled.
     * <p>
     * The detach is what makes "Clear" true on every read surface: {@code /latest} picks
     * the newest run that still carries a conversation id, and the timeline resolves runs
     * by that id, so a conversation whose runs kept the id came back as the latest one --
     * a reload adopted it and drew an empty transcript under the old id. The run rows are
     * deliberately kept: they are the execution record the runs surface, usage totals and
     * reports read, and deleting them would have to purge eleven run-keyed tables (four
     * with a foreign key to {@code runs}) to avoid orphans. Only the conversation link,
     * which is what a conversation is, is forgotten.
     * <p>
     * The detach is keyed to the conversation, not to the run ids read above: the verified
     * stops can take seconds, and a run created for this conversation in that window is not
     * in the read list. A detach keyed to the stale list left the late run's link alive and
     * {@code /latest} answered the cleared conversation again. The statement below therefore
     * also detaches a run this request never read. That run is never cancelled here, and the
     * trajectory and tool-call purges are keyed to the ids read before the cancels, so it keeps
     * its record, its trajectories and its tool calls. Its audit log entries do not survive:
     * the audit purge is keyed to the conversation ({@code deleteByConversationId}), so the
     * conversation-scoped audit rows go with the conversation, a late run's included.
     * <p>
     * T42 Item 4: this route purges history and cancels runs, and it resolved no authority at all,
     * so a run-scoped worker bearer was ignored and an anonymous remote caller was not refused
     * either. It is reachable from a sandbox because {@code RunMcpWiring} gives the core the same
     * host and port the REST API is served on. The same {@code resolveOperator} mechanism every
     * other destructive route uses now gates it, before the first read and before any side effect.
     * A worker bearer is refused 403 with the action named, so the operator never sees the surface
     * as "uniformly closed" while a worker can wipe a conversation.
     */
    @DeleteMapping("/{conversationId}")
    @Transactional
    public ResponseEntity<Object> deleteConversation(@PathVariable String conversationId,
                                                     HttpServletRequest request) {
        ResponseEntity<Object> refusal = rejectNonOperator(request,
                "deleting a conversation",
                "Deleting a conversation cancels its runs and destroys its history; do it from the "
                        + "dashboard as the local operator.");
        if (refusal != null) {
            return refusal;
        }
        List<Run> runs = runRepository.findByConversationIdOrderByCreatedAtAsc(conversationId);
        if (runs.isEmpty()) {
            return ResponseEntity.notFound().build();
        }

        List<UUID> runIds = runs.stream().map(Run::getId).toList();

        // Cancel active runs through the verified cancel path first; nothing below may
        // run for a conversation whose stop was refused (the 409 propagates before any
        // purge). A terminal run is not relabelled here.
        for (Run run : runs) {
            RunStatus status = run.getStatus();
            if (status == RunStatus.RUNNING || status == RunStatus.PENDING
                    || status == RunStatus.WAITING_INPUT) {
                // #111: a live run may still be owned by this process's core, so the delete
                // must go through runService.cancelRun -- the only path that requests and
                // verifies the core stop before recording CANCELLED. A refused stop aborts
                // the delete with the mapped 409 before any child data is purged, instead of
                // relabelling a core that is still alive. A parked WAITING_INPUT run also
                // must be WOKEN, not just relabelled: the loop thread sits on the
                // coordinator future, so cancelRun publishes the RunCompletedEvent
                // (CANCELLED) that completes it.
                runService.cancelRun(run.getId());
            }
        }

        // Delete child data
        toolCallRepository.deleteByRunIdIn(runIds);
        trajectoryRepository.deleteByRunIdIn(runIds);
        auditEventRepository.deleteByConversationId(conversationId);
        liveTranscripts.deleteByConversationId(conversationId);

        // The conversation itself: a set-based UPDATE (never a load-and-save, which
        // would flush a status read before the verified cancels committed). Keyed to
        // the conversation so a run created while the cancels above were running is
        // detached too; the purge stays keyed to the ids read before the cancels.
        int detached = conversationRunRepository.detachByConversationId(conversationId);

        log.info("Conversation {} cleared: {} runs considered, {} runIds detached by conversation",
                conversationId, runs.size(), detached);

        return ResponseEntity.noContent().build();
    }

    /**
     * Compose (but never run) the one-click synthesis prompt for a completed dispatch
     * batch (Feature B4). With no body — or no {@code dispatchedByRunId} in it — the
     * conversation's latest dispatch group is used; an explicit id selects that group
     * directly. Returns 404 when nothing resolves (unknown conversation, or a group id
     * without children), 400 for a malformed UUID. The client sends the returned prompt
     * through the normal chat path.
     */
    @PostMapping("/{conversationId}/synthesize")
    public ResponseEntity<Map<String, String>> synthesize(
            @PathVariable String conversationId,
            @RequestBody(required = false) Map<String, String> body) {
        String rawDispatchedByRunId = body != null ? body.get("dispatchedByRunId") : null;
        UUID dispatchedByRunId = null;
        if (rawDispatchedByRunId != null && !rawDispatchedByRunId.isBlank()) {
            try {
                dispatchedByRunId = UUID.fromString(rawDispatchedByRunId.trim());
            } catch (IllegalArgumentException e) {
                return ResponseEntity.badRequest().build();
            }
        }
        return ariaService.composeSynthesisPrompt(conversationId, dispatchedByRunId)
                .map(prompt -> ResponseEntity.ok(Map.of("prompt", prompt)))
                .orElse(ResponseEntity.notFound().build());
    }

    /** Keeps the merge key list in lockstep with the timeline entries it sorts (issue #166). */
    private static void addTimeline(List<TimelineEntry> timeline, List<Instant> timelineAt,
                                    Instant at, TimelineEntry entry) {
        timeline.add(entry);
        timelineAt.add(at);
    }
}
