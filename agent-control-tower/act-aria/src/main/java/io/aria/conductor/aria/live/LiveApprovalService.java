package io.aria.conductor.aria.live;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.execution.security.CredentialRedactor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.UUID;

/**
 * The approval row a gated live write waits under (spec X15). The row is the engine's
 * own: {@code TOOL_CALL}/{@code APPROVAL}, PENDING, bound to the turn's lazy live run,
 * carrying the tool name, a redacted bounded argument document and the risk tier. No
 * parallel approval table and no second decision route — the operator answers with the
 * existing {@code POST /approvals/{id}/decide}, and the router sees the same
 * {@code ApprovalDecidedEvent} every other gate is decided by.
 *
 * <p>{@code ApprovalRequestedEvent} is deliberately not published. Its listeners mirror
 * asks onto kanban cards and run SSE streams; a voice ask belongs on the phone, and the
 * live run owns no engine stream. The row alone is what the REST list and the decide
 * route need.
 *
 * <p>Privacy: only the tool name and the row's own size ever reach a log line.
 */
@Slf4j
@Service
public class LiveApprovalService {

    /** The argument document is bounded before it becomes a TEXT column. */
    static final int MAX_ARGUMENTS_CHARS = 4 * 1024;
    /** What a released ask records when its run could not take the park. */
    static final String RELEASED_REASON = "Live run could not wait for an approval";

    private final ApprovalRepository approvals;
    private final ObjectMapper json;

    public LiveApprovalService(ApprovalRepository approvals, ObjectMapper json) {
        this.approvals = approvals;
        this.json = json;
    }

    /**
     * Persists the PENDING ask for one gated call.
     *
     * @param runId     the turn's lazy live run (never null)
     * @param toolName  the gated tool
     * @param arguments the bridge's argument object, or null when it sent none
     * @param riskTier  the reviewed tier the phone renders
     * @return the approval id the decision will arrive under
     */
    public UUID createPending(UUID runId, String toolName, JsonNode arguments, String riskTier) {
        Approval approval = Approval.builder()
                .id(UUID.randomUUID())
                .runId(runId)
                .status(ApprovalStatus.PENDING)
                .approvalType(Approval.ApprovalType.TOOL_CALL)
                .askType(Approval.AskType.APPROVAL)
                .reason("live tool call: " + toolName)
                .toolName(toolName)
                .arguments(boundedArguments(arguments))
                .riskTier(riskTier)
                .requestedAt(Instant.now())
                .build();
        approvals.save(approval);
        log.debug("live approval created: id={} run={} tool={}", approval.getId(), runId, toolName);
        return approval.getId();
    }

    /**
     * Phase 5.1: an auto/full socket settles the gated call policy-side. The row is written
     * APPROVED with a stable reason naming the mode and policy (never an operator decision),
     * so the ask is attributable without a decidedBy column; the caller executes the write
     * exactly once through the approved path.
     */
    public UUID policyApprove(UUID runId, String toolName, JsonNode arguments, String riskTier,
                              ApprovalMode mode, String clientAddress) {
        Instant now = Instant.now();
        Approval approval = Approval.builder()
                .id(UUID.randomUUID())
                .runId(runId)
                .status(ApprovalStatus.APPROVED)
                .approvalType(Approval.ApprovalType.TOOL_CALL)
                .askType(Approval.AskType.APPROVAL)
                .reason("auto-approved by live approvalMode=" + mode.wireName()
                        + " (policy=live.approval-mode)")
                .toolName(toolName)
                .arguments(boundedArguments(arguments))
                .riskTier(riskTier)
                .requestedAt(now)
                .decidedAt(now)
                .build();
        approvals.save(approval);
        log.info("live approval auto-settled: approval={} run={} tool={} mode={} remote={}",
                approval.getId(), runId, toolName, mode.wireName(), clientAddress);
        return approval.getId();
    }

    /**
     * Releases a PENDING ask whose run can no longer take the decision: the park was
     * refused (a cancel or a close won the race), the turn was finalized, the socket
     * closed, or the run ended elsewhere. Without this the row would stay an actionable
     * ask for an operator on a run the phone was already told failed — the live row has
     * no expiry, so no sweep would ever collect it. Idempotent: a decided row is never
     * touched.
     */
    public void release(UUID approvalId) {
        if (approvalId == null) {
            return;
        }
        approvals.findById(approvalId)
                .filter(approval -> approval.getStatus() == ApprovalStatus.PENDING)
                .ifPresent(approval -> {
                    approval.setStatus(ApprovalStatus.EXPIRED);
                    approval.setReason(RELEASED_REASON);
                    approval.setDecidedAt(Instant.now());
                    approvals.save(approval);
                    log.debug("live approval released: id={}", approvalId);
                });
    }

    /** A redacted, bounded argument document; null when the bridge sent none. */
    private String boundedArguments(JsonNode arguments) {
        if (arguments == null || arguments.isNull()) {
            return null;
        }
        String raw;
        try {
            raw = json.writeValueAsString(arguments);
        } catch (JsonProcessingException e) {
            return null;
        }
        String redacted = CredentialRedactor.redact(raw);
        if (redacted == null || redacted.length() <= MAX_ARGUMENTS_CHARS) {
            return redacted;
        }
        return redacted.substring(0, MAX_ARGUMENTS_CHARS) + " [truncated]";
    }
}
