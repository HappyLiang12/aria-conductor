package io.aria.conductor.dashboard.listener;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.common.event.AgentCreatedEvent;
import io.aria.conductor.common.event.ApprovalDecidedEvent;
import io.aria.conductor.common.event.ApprovalExpiredEvent;
import io.aria.conductor.common.event.ApprovalRequestedEvent;
import io.aria.conductor.common.event.HousekeepingProgressEvent;
import io.aria.conductor.common.event.KanbanItemAssigningEvent;
import io.aria.conductor.common.event.KanbanItemCreatedEvent;
import io.aria.conductor.common.event.KanbanItemTransitionedEvent;
import io.aria.conductor.common.event.KnowledgeApprovedEvent;
import io.aria.conductor.common.event.KnowledgeRetiredEvent;
import io.aria.conductor.common.event.KnowledgeSubmittedEvent;
import io.aria.conductor.common.event.ReportAmendedEvent;
import io.aria.conductor.common.event.ReportGeneratedEvent;
import io.aria.conductor.common.event.RunCompletedEvent;
import io.aria.conductor.common.event.RunIterationEvent;
import io.aria.conductor.common.event.RunProgressEvent;
import io.aria.conductor.common.event.RunStartedEvent;
import io.aria.conductor.common.event.RunWaitingForInputEvent;
import io.aria.conductor.common.event.AuditLogEvent;
import io.aria.conductor.common.event.WorkflowAdvancedEvent;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.RunProgressEventEntity;
import io.aria.conductor.common.repository.RunProgressEventRepository;
import io.aria.conductor.dashboard.dto.WsBroadcastEvent;
import io.aria.conductor.execution.approval.RunApprovalPolicy;
import io.aria.conductor.execution.repository.ApprovalRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.event.EventListener;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

@Slf4j
@Component
public class EventBroadcastListener {

    private final SimpMessagingTemplate messagingTemplate;
    private final RunProgressEventRepository progressRepository;
    private final ObjectMapper objectMapper;
    private final ApprovalRepository approvals;
    private final RunApprovalPolicy approvalPolicy;

    public EventBroadcastListener(SimpMessagingTemplate messagingTemplate,
                                  RunProgressEventRepository progressRepository,
                                  ObjectMapper objectMapper,
                                  ApprovalRepository approvals,
                                  RunApprovalPolicy approvalPolicy) {
        this.messagingTemplate = messagingTemplate;
        this.progressRepository = progressRepository;
        this.objectMapper = objectMapper;
        this.approvals = approvals;
        this.approvalPolicy = approvalPolicy;
    }

    @EventListener
    public void onAgentCreated(AgentCreatedEvent event) {
        broadcast("agent.created", Map.of(
                "agentId", event.getAgentId().toString(),
                "name", event.getName(),
                "type", event.getType()
        ));
    }

    @EventListener
    public void onRunStarted(RunStartedEvent event) {
        broadcast("run.started", Map.of(
                "runId", event.getRunId().toString(),
                "agentId", event.getAgentId().toString()
        ));
    }

    @EventListener
    public void onRunCompleted(RunCompletedEvent event) {
        Map<String, Object> data = new HashMap<>();
        data.put("runId", event.getRunId().toString());
        data.put("agentId", event.getAgentId().toString());
        data.put("status", event.getStatus().name());
        if (event.getFinalOutput() != null) {
            // Truncate to 500 chars for WS broadcast (full result available via API)
            String output = event.getFinalOutput();
            data.put("finalOutput", output.length() > 500 ? output.substring(0, 500) + "..." : output);
        }
        broadcast("run.completed", data);
    }

    /**
     * Waiting-input (2026-10-05): a run parked for operator input reaches the
     * dashboard live, so the Answer &amp; continue panel surfaces without a poll.
     */
    @EventListener
    public void onRunWaitingForInput(RunWaitingForInputEvent event) {
        Map<String, Object> data = new HashMap<>();
        data.put("runId", event.getRunId().toString());
        String question = event.getQuestion();
        data.put("question", question != null && question.length() > 500 ? question.substring(0, 500) + "..." : question);
        broadcast("run.waiting_input", data);
    }

    /**
     * An ask the run's recorded mode settles policy-side is not a decision waiting for the
     * operator, so it opens no {@code approval.requested} frame: that frame drives the
     * "Approval Needed" toast and can render an actionable chat card, which the spec forbids
     * for a policy-settled ask. The same {@link RunApprovalPolicy} verdict the settle decider,
     * the SSE card and the notification listener use gates this broadcast; {@code ASK}, an
     * {@code AUTO} destructive/unknown-tier ask and a human checkpoint (SPEC_REVIEW,
     * clarification, review) still broadcast. An unreadable row still broadcasts: a frame the
     * client can reconcile is better than a silently stuck ask.
     */
    @EventListener
    public void onApprovalRequested(ApprovalRequestedEvent event) {
        if (settledByRunMode(event.getApprovalId())) {
            return;
        }
        Map<String, Object> data = new HashMap<>();
        data.put("approvalId", event.getApprovalId().toString());
        data.put("runId", event.getRunId().toString());
        // SPEC_REVIEW approvals have no tool call; carry the type instead.
        data.put("toolCallId", event.getToolCallId() != null ? event.getToolCallId().toString() : null);
        data.put("approvalType", event.getApprovalType() != null ? event.getApprovalType() : "TOOL_CALL");
        broadcast("approval.requested", data);
    }

    /** True when the recorded run mode answers this ask; a failed read keeps the broadcast. */
    private boolean settledByRunMode(UUID approvalId) {
        try {
            Optional<Approval> row = approvals.findById(approvalId);
            return row.isPresent() && approvalPolicy.settlesPolicySide(row.get());
        } catch (RuntimeException e) {
            log.warn("Approval broadcast policy check failed for {}: {}", approvalId, e.toString());
            return false;
        }
    }

    @EventListener
    public void onApprovalDecided(ApprovalDecidedEvent event) {
        broadcast("approval.decided", Map.of(
                "approvalId", event.getApprovalId().toString(),
                "decision", event.getDecision().name()
        ));
    }

    /**
     * UX-6: an expiry that used to be silent reaches the dashboard over WS, so the operator
     * learns the ask is gone instead of watching it vanish from the queue.
     */
    @EventListener
    public void onApprovalExpired(ApprovalExpiredEvent event) {
        Map<String, Object> data = new HashMap<>();
        data.put("approvalId", event.getApprovalId().toString());
        data.put("runId", event.getRunId().toString());
        data.put("reason", event.getReason() != null ? event.getReason() : "");
        broadcast("approval.expired", data);
    }

    @EventListener
    public void onKnowledgeSubmitted(KnowledgeSubmittedEvent event) {
        broadcast("knowledge.submitted", Map.of(
                "itemId", event.getItemId().toString(),
                "type", event.getType(),
                "name", event.getName()
        ));
    }

    @EventListener
    public void onHousekeepingProgress(HousekeepingProgressEvent event) {
        broadcast("housekeeping.progress", Map.of(
                "category", event.getCategory(),
                "cleared", event.getCleared(),
                "failed", event.getFailed(),
                "seq", event.getSeq()
        ));
    }

    @EventListener
    public void onAuditLog(AuditLogEvent event) {
        broadcast("audit." + event.getEventType(), Map.of(
                "eventType", event.getEventType(),
                "resourceType", event.getResourceType(),
                "resourceId", event.getResourceId(),
                "action", event.getAction(),
                "details", event.getDetails() != null ? event.getDetails() : "",
                "conversationId", event.getConversationId() != null ? event.getConversationId() : ""
        ));
    }

    @EventListener
    public void onReportGenerated(ReportGeneratedEvent event) {
        broadcast("report.generated", Map.of(
                "reportId", event.getReportId(),
                "title", event.getTitle(),
                "owner", event.getOwner() != null ? event.getOwner() : ""
        ));
    }

    @EventListener
    public void onReportAmended(ReportAmendedEvent event) {
        broadcast("report.amended", Map.of(
                "reportId", event.getReportId(),
                "instruction", event.getInstruction()
        ));
    }

    @EventListener
    public void onKnowledgeApproved(KnowledgeApprovedEvent event) {
        broadcast("knowledge.approved", Map.of(
                "knowledgeId", event.getKnowledgeId().toString(),
                "name", event.getName(),
                "type", event.getType()
        ));
    }

    @EventListener
    public void onKnowledgeRetired(KnowledgeRetiredEvent event) {
        broadcast("knowledge.retired", Map.of(
                "knowledgeId", event.getKnowledgeId().toString(),
                "name", event.getName()
        ));
    }

    /**
     * Persists and broadcasts one progress observation. A row is an observation of a
     * part, so the part's stable identity travels with it: the live WS frame and the
     * REST replay both carry {@code partId}, which is the key the drawer merges on when
     * the same part is observed again with more content. The member is omitted when the
     * event has none (a core that reports no part id, or a pre-V74 row), leaving seq --
     * which the pump still guarantees monotonic -- as the consumer's fallback identity,
     * exactly as it omits a null toolName.
     *
     * <p>The persisted observation is the WHOLE observation: it is the record
     * {@code GET /runs/{id}/progress} replays and its column is MEDIUMTEXT (V75, widened
     * from the TEXT of V51 because a large tool result or answer overflowed 65,535
     * bytes), so truncating it before the insert bought no storage and destroyed replay.
     * Only the live WS frame is bounded (below) -- it is a view, not the record.
     */
    @EventListener
    public void onRunProgress(RunProgressEvent event) {
        // Persist first (history replay source), broadcast best-effort (live view).
        try {
            progressRepository.save(RunProgressEventEntity.builder()
                    .id(UUID.randomUUID())
                    .runId(event.getRunId())
                    .agentId(event.getAgentId())
                    .iteration(event.getIteration())
                    .kind(event.getKind().name())
                    .seq(event.getSeq())
                    .content(event.getContent())
                    .toolName(event.getToolName())
                    .partId(event.getPartId())
                    .createdAt(Instant.now())
                    .build());
        } catch (Exception e) {
            log.warn("Failed to persist run progress (run={}): {}", event.getRunId(), e.getMessage());
        }
        Map<String, Object> payload = new java.util.LinkedHashMap<>();
        payload.put("runId", event.getRunId().toString());
        payload.put("agentId", event.getAgentId().toString());
        payload.put("iteration", event.getIteration());
        payload.put("kind", event.getKind().name());
        payload.put("seq", event.getSeq());
        if (event.getToolName() != null) {
            payload.put("toolName", event.getToolName());
        }
        if (event.getPartId() != null) {
            payload.put("partId", event.getPartId());
        }
        payload.put("content", truncate(event.getContent()));
        broadcast("run.progress", payload);
    }

    private static String truncate(String content) {
        if (content == null) return null;
        return content.length() > 500 ? content.substring(0, 500) + "..." : content;
    }

    @EventListener
    public void onRunIteration(RunIterationEvent event) {
        Map<String, Object> payload = new java.util.LinkedHashMap<>();
        payload.put("runId", event.getRunId().toString());
        payload.put("agentId", event.getAgentId().toString());
        payload.put("iteration", event.getIteration());
        payload.put("maxIterations", event.getMaxIterations());
        if (event.getThinking() != null) {
            String truncated = event.getThinking().length() > 500
                    ? event.getThinking().substring(0, 500) + "..." : event.getThinking();
            payload.put("thinking", truncated);
        }
        if (!event.getToolCalls().isEmpty()) {
            payload.put("toolCalls", event.getToolCalls().stream().map(tc -> Map.of(
                    "name", tc.name(),
                    "arguments", tc.arguments() != null && tc.arguments().length() > 500
                            ? tc.arguments().substring(0, 500) + "..."
                            : tc.arguments() != null ? tc.arguments() : "",
                    "result", tc.result() != null && tc.result().length() > 500
                            ? tc.result().substring(0, 500) + "..." : tc.result() != null ? tc.result() : ""
            )).toList());
        }
        if (!event.getSkills().isEmpty()) {
            payload.put("skills", event.getSkills());
        }
        broadcast("run.iteration", payload);
    }

    @EventListener
    public void onKanbanItemCreated(KanbanItemCreatedEvent event) {
        broadcast("kanban.created", Map.of(
                "itemId", event.getItemId(),
                "title", event.getTitle(),
                "priority", event.getPriority()
        ));
    }

    @EventListener
    public void onKanbanItemTransitioned(KanbanItemTransitionedEvent event) {
        broadcast("kanban.transitioned", Map.of(
                "itemId", event.getItemId(),
                "fromStatus", event.getFromStatus(),
                "toStatus", event.getToStatus()
        ));
    }

    @EventListener
    public void onKanbanItemAssigning(KanbanItemAssigningEvent event) {
        broadcast("kanban.assigning", Map.of(
                "itemId", event.getItemId()
        ));
    }

    @EventListener
    public void onWorkflowAdvanced(WorkflowAdvancedEvent event) {
        Map<String, Object> data = new HashMap<>();
        data.put("workflowId", event.getWorkflowId().toString());
        data.put("workflowName", event.getWorkflowName());
        data.put("completedStep", event.getCompletedStep());
        data.put("chainStatus", event.getChainStatus().name());
        if (event.getNextStep() >= 0) {
            data.put("nextStep", event.getNextStep());
        }
        broadcast("workflow.advanced", data);
    }

    private void broadcast(String type, Map<String, Object> data) {
        try {
            WsBroadcastEvent wsEvent = new WsBroadcastEvent(type, data, Instant.now().toString());
            messagingTemplate.convertAndSend("/topic/events", wsEvent);
        } catch (Exception e) {
            log.warn("[WS Broadcast] Failed to send event: {}", e.getMessage());
        }
    }
}