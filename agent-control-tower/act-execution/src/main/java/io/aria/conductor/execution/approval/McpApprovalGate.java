package io.aria.conductor.execution.approval;

import io.aria.conductor.common.model.AcpPermissionRequest;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.repository.AcpPermissionRequestRepository;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.common.security.ActorPrincipal;
import io.aria.conductor.execution.repository.ApprovalRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;

/**
 * The platform-side approval gate for an MCP tool whose reviewed policy is
 * {@code APPROVAL_REQUIRED} (R3, spec §6.3): every call must be approved by the
 * operator before it leaves the platform.
 *
 * <p>The gate is the missing adapter between a direct MCP caller and the
 * existing permission machinery. It registers one {@link NativePermission} with
 * {@link PermissionCoordinator#register(NativePermission, ExecutionMode)} —
 * target {@code PLATFORM_MCP}, so an allow-once decision issues exactly one
 * {@link WriteGrantService} authorization bound to the digest of this payload —
 * waits for that decision, and only for an {@code APPROVED} *and delivered*
 * ask consumes the grant once. Denial, expiry, a gate deadline, a delivery that
 * never arrives and a refused consume all fail closed with a
 * {@link SecurityException} before any upstream call, so an unanswered ask can
 * never be mistaken for an approval.
 *
 * <p>Two properties are load-bearing:
 * <ul>
 *   <li><b>No transaction while waiting.</b> The class is deliberately not
 *       {@code @Transactional}: registration owns its own transaction (the
 *       coordinator is transactional), each poll reads through a repository
 *       transaction of its own, and the caller's thread may then block for as
 *       long as the operator takes. A transaction spanning the wait would pin a
 *       connection for the whole decision.</li>
 *   <li><b>No payload in anything the gate writes down.</b> The caller supplies
 *       an already-redacted argument document (a question digest and length, not
 *       the question); the gate persists nothing itself and logs only the tool
 *       name, the approval id and the reason.</li>
 * </ul>
 *
 * <p>Only a run-scoped caller can be gated: the approval row's {@code run_id} is
 * a non-null foreign key to {@code runs(id)}, so an operator-direct MCP call
 * ({@code ActorPrincipal.runId()} is null) is refused with a
 * {@link SecurityException} before anything is registered. A worker's real run
 * ids the permission row, the grant and the returned ticket.
 *
 * <p>An approval settled by the read-only auto-approval policy
 * ({@code aria.mcp.auto-approve-read-tools}) is <em>not</em> an operator
 * decision, and an ask's per-call approval is not optional: even when such a row
 * reaches {@code APPROVED} and {@code DELIVERED}, the gate refuses it, does not
 * consume the grant and makes no upstream call. This is the fail-closed guard
 * that keeps the configured read-only list from being able to bypass the gate by
 * naming a governed ask tool.
 */
@Slf4j
@Component
public class McpApprovalGate {

    /** Session marker of an ask the gate raised; never a core session id. */
    public static final String SESSION_ID = "mcp-ask";

    /** The offered allow-once option id; the coordinator selects by kind, not by id. */
    static final String ALLOW_ONCE_OPTION_ID = "allow_once";

    /** The offered deny option id. */
    static final String DENY_OPTION_ID = "deny";

    private static final Duration DEFAULT_POLL_INTERVAL = Duration.ofMillis(200);

    /**
     * What the gate authorized: the approval the operator decided, the run the
     * one-use grant is bound to (the worker's own run) and the argument digest the
     * grant was bound to.
     */
    public record ApprovalTicket(UUID approvalId, UUID runId, String digest) {
    }

    /** How the wait between polls passes time; the default sleeps the calling thread. */
    @FunctionalInterface
    interface ApprovalWait {
        void await(Duration duration) throws InterruptedException;
    }

    private final PermissionCoordinator coordinator;
    private final ApprovalRepository approvals;
    private final AcpPermissionRequestRepository permissions;
    private final WriteGrantService grants;
    private final Clock clock;
    private final Duration pollInterval;
    private final ApprovalWait wait;

    @Autowired
    public McpApprovalGate(PermissionCoordinator coordinator, ApprovalRepository approvals,
                           AcpPermissionRequestRepository permissions, WriteGrantService grants) {
        this(coordinator, approvals, permissions, grants, Clock.systemUTC(), DEFAULT_POLL_INTERVAL,
                duration -> Thread.sleep(Math.max(1L, duration.toMillis())));
    }

    /** Test seam: every expiry/deadline read uses {@code clock}, and the wait is injected. */
    McpApprovalGate(PermissionCoordinator coordinator, ApprovalRepository approvals,
                    AcpPermissionRequestRepository permissions, WriteGrantService grants,
                    Clock clock, Duration pollInterval, ApprovalWait wait) {
        this.coordinator = Objects.requireNonNull(coordinator, "coordinator");
        this.approvals = Objects.requireNonNull(approvals, "approvals");
        this.permissions = Objects.requireNonNull(permissions, "permissions");
        this.grants = Objects.requireNonNull(grants, "grants");
        this.clock = Objects.requireNonNull(clock, "clock");
        this.pollInterval = Objects.requireNonNull(pollInterval, "pollInterval");
        this.wait = Objects.requireNonNull(wait, "wait");
    }

    /**
     * Registers the ask, waits for the operator's delivered decision and consumes
     * the one-use grant for exactly this argument document.
     *
     * @param actor            the transport-resolved caller; must be run-scoped and
     *                         still active
     * @param toolName         the reviewed tool name, e.g. {@code ask_knowledge}
     * @param redactedPayload  the already-redacted argument document; the grant is
     *                         bound to its digest, so it can authorize this call only
     * @param expiresAt        the gate deadline; no decision after it is awaited
     * @return the approval, the correlated run and the authorized digest
     * @throws SecurityException for an expired actor, a caller without a run, a
     *                           deadline already passed, a denied or expired
     *                           approval, an approval auto-approved by the
     *                           read-only policy instead of the operator, a
     *                           delivery that never arrives, an interrupted wait
     *                           and a refused consume
     */
    public ApprovalTicket request(ActorPrincipal actor, String toolName, String redactedPayload,
                                  Instant expiresAt) {
        Objects.requireNonNull(actor, "actor");
        Objects.requireNonNull(toolName, "toolName");
        Objects.requireNonNull(redactedPayload, "redactedPayload");
        Instant deadline = Objects.requireNonNull(expiresAt, "expiresAt");
        Instant now = clock.instant();
        actor.requireActive(now);
        if (!deadline.isAfter(now)) {
            throw new SecurityException("The '" + toolName + "' approval gate deadline " + deadline
                    + " has already passed; no call is made");
        }

        // An operator-direct MCP call has no run, and the approval row's run_id is a
        // non-null foreign key to runs(id): registering it would fail inside the
        // coordinator with a persistence error instead of a stable refusal, and no
        // card would ever reach the operator. Refuse before anything is registered.
        UUID runId = actor.runId();
        if (runId == null) {
            log.warn("MCP approval refused: tool={} reason=operator-direct call has no run", toolName);
            throw new SecurityException("The '" + toolName + "' approval requires a run-scoped caller; "
                    + "an operator-direct MCP call is refused before any approval is registered");
        }
        NativePermission permission = new NativePermission(runId, SESSION_ID, UUID.randomUUID().toString(),
                toolName, PermissionTarget.PLATFORM_MCP, redactedPayload,
                // allow-once + deny only: an allow-always offer is never a substitute
                // for the per-call decision, and the coordinator selects by kind.
                List.of(new PermissionOption(ALLOW_ONCE_OPTION_ID, PermissionChoice.ALLOW_ONCE),
                        new PermissionOption(DENY_OPTION_ID, PermissionChoice.DENY)),
                deadline);
        UUID approvalId = coordinator.register(permission, ExecutionMode.HOST);

        awaitDelivered(approvalId, toolName, deadline);

        String digest = WriteGrantService.digestOf(redactedPayload);
        if (!grants.consume(runId, toolName, digest)) {
            log.warn("MCP approval refused: tool={} approval={} reason=grant not consumable",
                    toolName, approvalId);
            throw new SecurityException("The one-use grant for '" + toolName + "' (approval "
                    + approvalId + ") could not be consumed; the call is refused");
        }
        log.info("MCP approval delivered: tool={} approval={} run={}", toolName, approvalId, runId);
        return new ApprovalTicket(approvalId, runId, digest);
    }

    /**
     * Polls the approval and its delivery state until the decision is delivered,
     * refused or out of time. Every read is its own repository transaction; the
     * caller's thread blocks between them.
     */
    private void awaitDelivered(UUID approvalId, String toolName, Instant deadline) {
        while (true) {
            Approval approval = approvals.findById(approvalId).orElse(null);
            if (approval != null) {
                ApprovalStatus status = approval.getStatus();
                if (status == ApprovalStatus.DENIED) {
                    log.warn("MCP approval refused: tool={} approval={} reason=denied", toolName, approvalId);
                    throw new SecurityException("The operator denied the '" + toolName
                            + "' approval; the call is refused");
                }
                if (status == ApprovalStatus.EXPIRED) {
                    log.warn("MCP approval refused: tool={} approval={} reason=expired", toolName, approvalId);
                    throw new SecurityException("The '" + toolName
                            + "' approval expired before it could be delivered; the call is refused");
                }
                // Approved is not delivered: a held decision (manually paused run) and a
                // decision whose grant was never issued must not authorize the call.
                if (status == ApprovalStatus.APPROVED && isDelivered(approvalId)) {
                    // A policy-settled row is never an operator decision. Fail closed here,
                    // before the grant is consumed, so the read-only auto-approval list can
                    // not authorize a governed ask.
                    if (isAutoApproved(approval)) {
                        log.warn("MCP approval refused: tool={} approval={} reason=auto-approved by "
                                + "the read-only policy, no operator decision", toolName, approvalId);
                        throw new SecurityException("The '" + toolName + "' approval (approval " + approvalId
                                + ") was auto-approved by the read-only policy "
                                + "(" + PermissionCoordinator.AUTO_APPROVE_REASON + "); an ask requires an "
                                + "operator decision, so the call is refused");
                    }
                    return;
                }
            }
            Instant now = clock.instant();
            if (!now.isBefore(deadline)) {
                log.warn("MCP approval refused: tool={} approval={} reason=gate deadline reached",
                        toolName, approvalId);
                throw new SecurityException("No delivered '" + toolName + "' approval before the gate deadline "
                        + deadline + "; the call is refused");
            }
            try {
                wait.await(pollInterval);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                log.warn("MCP approval refused: tool={} approval={} reason=interrupted", toolName, approvalId);
                throw new SecurityException("Interrupted while waiting for the '" + toolName
                        + "' approval; the call is refused");
            }
        }
    }

    /**
     * True when the approval was settled by the read-only auto-approval policy
     * rather than by the operator. The reason is the coordinator's own stable
     * constant, so a policy-settled row stays attributable without an operator
     * acting — and this gate can refuse exactly that case.
     */
    public static boolean isAutoApproved(Approval approval) {
        return approval != null
                && (PermissionCoordinator.AUTO_APPROVE_REASON.equals(approval.getReason())
                    || PermissionCoordinator.READ_ONLY_AUTO_REASON.equals(approval.getReason()));
    }

    private boolean isDelivered(UUID approvalId) {
        Optional<AcpPermissionRequest> row = permissions.findByApprovalId(approvalId);
        return row.map(request -> PermissionDeliveryState.DELIVERED.name()
                        .equals(request.getDeliveryState()))
                .orElse(false);
    }
}
