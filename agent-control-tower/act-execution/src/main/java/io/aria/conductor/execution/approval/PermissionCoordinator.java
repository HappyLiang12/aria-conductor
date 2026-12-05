package io.aria.conductor.execution.approval;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.common.event.ApprovalExpiredEvent;
import io.aria.conductor.common.event.ApprovalRequestedEvent;
import io.aria.conductor.common.model.AcpPermissionRequest;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.RiskTier;
import io.aria.conductor.common.repository.AcpPermissionRequestRepository;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.common.security.ActorPrincipal;
import io.aria.conductor.execution.mcp.PlatformMcpAutoApproval;
import io.aria.conductor.execution.pipeline.ToolRiskResolver;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.execution.runtime.HostFileAccessProperties;
import io.aria.conductor.execution.security.CredentialRedactor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import java.util.function.Supplier;

/**
 * Normalized permission correlation, delivery and operator authorization
 * (spec §6.3). A native permission request is persisted — run, session, request
 * id, tool identity, normalized target, offered options and expiry — before it is
 * displayed, and every decision requires the authenticated operator principal
 * the decision surface resolved from its own transport; a run-scoped worker can
 * therefore never approve itself.
 *
 * <p>Delivery is tracked separately from the approval's status: a decision
 * recorded while the run is manually paused is HELD and delivered only by
 * {@link #deliverPending(UUID)}, after the explicit resume, under a fresh
 * validity check. A {@code NATIVE_TOOL} decision produces the reply the owning
 * core session answers with and hands it to the {@link PermissionReplySink}
 * (the run coordinator that owns the session), so recording a decision and
 * delivering it are one act; a {@code PLATFORM_MCP} allow-once decision issues
 * exactly one {@link WriteGrantService} authorization and produces no native
 * reply. Denials produce no grant.
 *
 * <p>An ask whose tool is on the configured read-only allowlist (operator
 * decisions 2026-09-29 and 2026-10-04; {@link PlatformMcpAutoApproval}) and
 * whose shape is answerable settles at registration through that same delivery
 * path — APPROVED with the policy as its reason, no operator ask and no card.
 * The covered shapes are the platform's own {@code PLATFORM_MCP} delivery (one
 * one-use grant, no native reply) and a {@code NATIVE_TOOL} ask offering the
 * single allow-once option its reply will name: the live shape a core reports
 * for a platform MCP call ({@code mcp__aria-conductor__<tool>}) and, since the
 * 2026-10-04 decision, the cores' own listed read-only tools (e.g. the CLI's
 * {@code WebSearch}/{@code WebFetch} — a bare native name is covered only
 * because the operator listed it explicitly). A native ask not on the list
 * never matches. It is a platform-side policy for the Aria assistant's own
 * coordinated runs; the offered options are never changed and no session-wide
 * grant (allow-always) is ever produced.
 *
 * <p>Every governance decision uses the ask's governed tool identity, not
 * necessarily the name the core reported: a core may reach the platform MCP
 * server through one generic dispatcher ({@code mcp_call}) and name the MCP tool
 * only in that call's own input. The wrapper is resolved to the MCP tool for the
 * tier, the policy, the allowlist and the persisted row (H3); a wrapper that
 * names no tool stays unclassified and gated.
 *
 * <p>The sink is resolved lazily because the run coordinator depends on this
 * coordinator to register asks: the lazy lookup is the seam that breaks that
 * construction cycle, and it is only needed at decision time, long after both
 * singletons exist.
 */
@Slf4j
@Service
public class PermissionCoordinator {

    private static final ObjectMapper OPTIONS_MAPPER = new ObjectMapper();

    /**
     * The recorded reason of an ask settled by its own window. The scheduled
     * {@link ApprovalExpiryChecker} sweep records the same text, so an ask
     * expired by the deadline, by a late decision or by the sweep reads
     * identically.
     */
    public static final String EXPIRY_REASON = "Auto-rejected: approval expired";

    /**
     * The recorded reason of a platform MCP ask settled by the configured
     * read-only auto-approval policy (operator decision 2026-09-29). It names
     * the policy, so the decision stays attributable and auditable without an
     * operator acting.
     */
    public static final String AUTO_APPROVE_REASON =
            "auto-approved: read-only platform tool (aria.mcp.auto-approve-read-tools)";

    /**
     * The recorded reason of an ask settled because its tool is read-only. Read
     * tools never surface a decision (single decision model, 2026-12-02): only a
     * destructive or write action needs pre-action permission. An unknown risk
     * is never read-only-by-default and stays gated.
     */
    public static final String READ_ONLY_AUTO_REASON =
            "auto-approved: read-only tool call (a read tool is never a decision)";

    /**
     * The recorded reason of a HOST native ask settled by
     * {@code aria.host.files=FULL}. It names the policy so the decision stays
     * attributable without an operator acting, and so the reason is never
     * mistaken for the read-only allowlist.
     */
    public static final String HOST_FULL_ACCESS_REASON =
            "auto-approved: host full file access (aria.host.files=FULL)";

    /**
     * The recorded reason of a HOST native ask refused by the default
     * {@code aria.host.files=READ_ONLY}. The deny list is enforced here rather
     * than surfaced as a card an operator could approve.
     */
    public static final String HOST_READ_ONLY_DENY_REASON =
            "auto-denied: host read-only placement (aria.host.files=READ_ONLY)";

    private final ApprovalGate approvalGate;
    private final ApprovalRepository approvals;
    private final ApprovalDecisionLockRepository decisionLocks;
    private final AcpPermissionRequestRepository permissions;
    private final WriteGrantService writeGrants;
    private final PlatformMcpAutoApproval platformMcpAutoApproval;
    /** The operator's HOST file-access policy, consulted only for a HOST placement's native ask. */
    private final HostFileAccessProperties hostFiles;
    /**
     * The run's recorded dashboard approval mode. The HOST {@code READ_ONLY} auto-deny is bypassed
     * for a run whose mode is {@code FULL}, so the run-mode decider can settle the ask instead.
     */
    private final RunApprovalModeReader modes;
    private final ApplicationEventPublisher eventPublisher;
    private final Clock clock;
    /** The run coordinator that owns the sessions a decided native reply must reach. */
    private final Supplier<PermissionReplySink> replySinks;
    /** Governance risk tier of an ask's tool, stamped on the approval row (F7). */
    private final Function<String, RiskTier> riskTierResolver;
    /** Runs whose manual pause holds decided-but-undelivered replies (spec §5.4). */
    private final Set<UUID> manuallyPausedRuns = ConcurrentHashMap.newKeySet();
    /** Serializes the deciders of this instance before they read the approval. */
    private final Object decisionMonitor = new Object();

    @Autowired
    public PermissionCoordinator(ApprovalGate approvalGate, ApprovalRepository approvals,
                                 ApprovalDecisionLockRepository decisionLocks,
                                 AcpPermissionRequestRepository permissions, WriteGrantService writeGrants,
                                 PlatformMcpAutoApproval platformMcpAutoApproval,
                                 ApplicationEventPublisher eventPublisher,
                                 ObjectProvider<PermissionReplySink> replySinks,
                                 ToolRiskResolver toolRiskResolver,
                                 HostFileAccessProperties hostFiles,
                                 RunApprovalModeReader modes) {
        this(approvalGate, approvals, decisionLocks, permissions, writeGrants, platformMcpAutoApproval,
                eventPublisher, hostFiles, replySinks::getIfAvailable,
                name -> {
                    // An unknown tool stays unknown (null): the read-only
                    // auto-allow must never treat "we have no classification" as
                    // READ, so it remains gated (single decision model).
                    RiskTier tier = toolRiskResolver.resolve(name);
                    return toolRiskResolver.knows(name) ? tier : null;
                },
                modes, Clock.systemUTC());
    }

    /** Test/override seam: every expiry check uses this clock. No sink is bound. */
    public PermissionCoordinator(ApprovalGate approvalGate, ApprovalRepository approvals,
                                 ApprovalDecisionLockRepository decisionLocks,
                                 AcpPermissionRequestRepository permissions, WriteGrantService writeGrants,
                                 PlatformMcpAutoApproval platformMcpAutoApproval,
                                 ApplicationEventPublisher eventPublisher, Clock clock) {
        this(approvalGate, approvals, decisionLocks, permissions, writeGrants, platformMcpAutoApproval,
                eventPublisher, new HostFileAccessProperties(), () -> null,
                (Function<String, RiskTier>) name -> null, clock);
    }

    /** Test/override seam: the clock and the reply sink are both explicit. */
    public PermissionCoordinator(ApprovalGate approvalGate, ApprovalRepository approvals,
                                 ApprovalDecisionLockRepository decisionLocks,
                                 AcpPermissionRequestRepository permissions, WriteGrantService writeGrants,
                                 PlatformMcpAutoApproval platformMcpAutoApproval,
                                 ApplicationEventPublisher eventPublisher,
                                 Supplier<PermissionReplySink> replySinks, Clock clock) {
        this(approvalGate, approvals, decisionLocks, permissions, writeGrants, platformMcpAutoApproval,
                eventPublisher, new HostFileAccessProperties(), replySinks,
                (Function<String, RiskTier>) name -> null, clock);
    }

    /** Test/override seam: the clock, the reply sink and the risk resolver are explicit. */
    public PermissionCoordinator(ApprovalGate approvalGate, ApprovalRepository approvals,
                                 ApprovalDecisionLockRepository decisionLocks,
                                 AcpPermissionRequestRepository permissions, WriteGrantService writeGrants,
                                 PlatformMcpAutoApproval platformMcpAutoApproval,
                                 ApplicationEventPublisher eventPublisher,
                                 Supplier<PermissionReplySink> replySinks,
                                 Function<String, RiskTier> riskTierResolver, Clock clock) {
        this(approvalGate, approvals, decisionLocks, permissions, writeGrants, platformMcpAutoApproval,
                eventPublisher, new HostFileAccessProperties(), replySinks, riskTierResolver, clock);
    }

    /** Test/override seam: the HOST file-access policy the placement-aware registration consults. */
    public PermissionCoordinator(ApprovalGate approvalGate, ApprovalRepository approvals,
                                 ApprovalDecisionLockRepository decisionLocks,
                                 AcpPermissionRequestRepository permissions, WriteGrantService writeGrants,
                                 PlatformMcpAutoApproval platformMcpAutoApproval,
                                 ApplicationEventPublisher eventPublisher, HostFileAccessProperties hostFiles,
                                 Supplier<PermissionReplySink> replySinks, Clock clock) {
        this(approvalGate, approvals, decisionLocks, permissions, writeGrants, platformMcpAutoApproval,
                eventPublisher, hostFiles, replySinks, (Function<String, RiskTier>) name -> null, clock);
    }

    /** Test/override seam: the HOST file-access policy, the clock and the reply sink are explicit. */
    public PermissionCoordinator(ApprovalGate approvalGate, ApprovalRepository approvals,
                                 ApprovalDecisionLockRepository decisionLocks,
                                 AcpPermissionRequestRepository permissions, WriteGrantService writeGrants,
                                 PlatformMcpAutoApproval platformMcpAutoApproval,
                                 ApplicationEventPublisher eventPublisher, HostFileAccessProperties hostFiles,
                                 Supplier<PermissionReplySink> replySinks,
                                 Function<String, RiskTier> riskTierResolver, Clock clock) {
        // A seam that does not know a run reads ASK: no run-mode bypass applies.
        this(approvalGate, approvals, decisionLocks, permissions, writeGrants, platformMcpAutoApproval,
                eventPublisher, hostFiles, replySinks, riskTierResolver, runId -> ApprovalMode.ASK, clock);
    }

    /**
     * Test/override seam: the HOST file-access policy, the reply sink and the run-mode reader are
     * explicit; no tool is classified (an unknown tool stays gated).
     */
    public PermissionCoordinator(ApprovalGate approvalGate, ApprovalRepository approvals,
                                 ApprovalDecisionLockRepository decisionLocks,
                                 AcpPermissionRequestRepository permissions, WriteGrantService writeGrants,
                                 PlatformMcpAutoApproval platformMcpAutoApproval,
                                 ApplicationEventPublisher eventPublisher, HostFileAccessProperties hostFiles,
                                 Supplier<PermissionReplySink> replySinks,
                                 RunApprovalModeReader modes, Clock clock) {
        this(approvalGate, approvals, decisionLocks, permissions, writeGrants, platformMcpAutoApproval,
                eventPublisher, hostFiles, replySinks, name -> null, modes, clock);
    }

    /** Terminal constructor: the run-mode reader the HOST FULL bypass consults is explicit. */
    public PermissionCoordinator(ApprovalGate approvalGate, ApprovalRepository approvals,
                                 ApprovalDecisionLockRepository decisionLocks,
                                 AcpPermissionRequestRepository permissions, WriteGrantService writeGrants,
                                 PlatformMcpAutoApproval platformMcpAutoApproval,
                                 ApplicationEventPublisher eventPublisher, HostFileAccessProperties hostFiles,
                                 Supplier<PermissionReplySink> replySinks,
                                 Function<String, RiskTier> riskTierResolver,
                                 RunApprovalModeReader modes, Clock clock) {
        this.approvalGate = Objects.requireNonNull(approvalGate, "approvalGate");
        this.approvals = Objects.requireNonNull(approvals, "approvals");
        this.decisionLocks = Objects.requireNonNull(decisionLocks, "decisionLocks");
        this.permissions = Objects.requireNonNull(permissions, "permissions");
        this.writeGrants = Objects.requireNonNull(writeGrants, "writeGrants");
        this.platformMcpAutoApproval = Objects.requireNonNull(platformMcpAutoApproval, "platformMcpAutoApproval");
        this.eventPublisher = Objects.requireNonNull(eventPublisher, "eventPublisher");
        this.hostFiles = Objects.requireNonNull(hostFiles, "hostFiles");
        this.replySinks = Objects.requireNonNull(replySinks, "replySinks");
        this.riskTierResolver = Objects.requireNonNull(riskTierResolver, "riskTierResolver");
        this.modes = Objects.requireNonNull(modes, "modes");
        this.clock = Objects.requireNonNull(clock, "clock");
    }

    // ------------------------------------------------------------------
    // Correlation
    // ------------------------------------------------------------------

    /** Registers an ask whose placement the caller did not declare: no HOST policy applies. */
    public UUID register(NativePermission request) {
        return register(request, null);
    }

    /**
     * Persists the correlation of one native permission request before it is
     * displayed and returns the persisted approval id.
     *
     * <p>A re-registration of the identical correlation is idempotent and
     * returns the existing approval; a changed payload for the same correlation
     * is rejected rather than coerced.
     *
     * <p>An ask whose tool is on the configured read-only allowlist (operator
     * decisions 2026-09-29 and 2026-10-04) and whose shape is answerable
     * settles here: the approval is recorded APPROVED with the policy as its
     * reason and delivered through the same path a manual {@code ALLOW_ONCE}
     * decision uses — a one-use grant for a {@code PLATFORM_MCP} ask, the reply
     * the owning core session answers with for a listed native ask that offers
     * the single allow-once option its reply will name — no operator ask is
     * surfaced and nothing waits. An ask whose own window has already closed is
     * never approved past it (spec §5.3) and keeps the operator-facing flow, as
     * does a covered native ask that offers no single allow-once option to
     * answer with.
     *
     * <p>A read-only tool never becomes a decision (single decision model,
     * 2026-12-02): when its resolved risk tier is {@code READ} and the ask is
     * answerable (a native ask offers the single allow-once option the reply
     * names; a platform ask needs no reply), it settles exactly like the
     * allowlist case with {@link #READ_ONLY_AUTO_REASON}. Writes, pushes,
     * destructive tools and an <em>unknown</em> tool (no resolved tier) keep the
     * per-call operator gate.
     *
     * <p>A HOST placement's {@code NATIVE_TOOL} ask is settled by
     * {@code aria.host.files} instead (operator decision 2026-11-24):
     * {@code FULL} auto-approves it exactly like a manual allow-once decision,
     * {@code READ_ONLY} auto-denies it unless the read-only allowlist already
     * covers it, so the deny list is an enforcement boundary rather than a
     * prompt an operator could wave through, and {@code GATED} keeps the
     * operator-facing gate — the ask is surfaced and stays PENDING. A
     * {@code PLATFORM_MCP} ask is never settled by this policy; platform tool
     * governance keeps its own allowlist.
     */
    @Transactional
    public UUID register(NativePermission request, ExecutionMode placement) {
        Objects.requireNonNull(request, "request");
        requireCorrelation(request);
        AcpPermissionRequest existing = permissions.findByRunIdAndSessionIdAndRequestId(
                request.runId(), request.sessionId(), request.requestId()).orElse(null);
        if (existing != null) {
            if (!samePayload(existing, request)) {
                throw new IllegalStateException("Permission request " + request.requestId()
                        + " already exists for run " + request.runId()
                        + " with a different payload; a changed request is rejected");
            }
            return existing.getApprovalId();
        }

        Instant now = clock.instant();
        boolean windowOpen = request.expiresAt().isAfter(now);
        // The identity every governance decision (risk tier, policy, allowlist,
        // the persisted row and the card) uses. A core may report a generic MCP
        // dispatcher instead of the MCP tool it calls; governing the wrapper
        // would leave every platform read gated as unknown (H3).
        String toolName = governedToolName(request);
        boolean readListed = autoApprovalCovers(request, toolName);
        boolean hostNative = placement == ExecutionMode.HOST
                && request.target() == PermissionTarget.NATIVE_TOOL;
        // Single decision model: a read-only tool never becomes a decision. The
        // tier must be known (an unknown tool is not read-only by default) and
        // the ask answerable: a native reply needs the single allow-once option
        // a manual decision would name, otherwise the approval could not be
        // delivered and the run would wait forever.
        RiskTier risk = riskTierResolver.apply(toolName);
        boolean readDeliverable = request.target() == PermissionTarget.PLATFORM_MCP
                || singleAllowOnceOptionId(request.options()).isPresent();
        boolean readOnlyAuto = windowOpen && risk == RiskTier.READ && readDeliverable;
        boolean fullAllow = windowOpen && hostNative && hostFiles.fullAccess()
                && singleAllowOnceOptionId(request.options()).isPresent();
        boolean autoApproved = readOnlyAuto || (windowOpen && readListed);
        // A run recorded FULL owns this ask beyond the global host-file policy: the READ_ONLY
        // auto-deny is bypassed, the ask surfaces, and the run-mode decider settles it under
        // FULL (design §5.4). ASK/AUTO keep the unattended deny.
        boolean fullRun = hostNative && modes.modeOf(request.runId()) == ApprovalMode.FULL;
        boolean autoDenied = windowOpen && hostNative && !fullRun
                && hostFiles.deniesNativeAsks() && !readListed
                && !readOnlyAuto
                && singleOptionId(request.options(), PermissionChoice.DENY).isPresent();
        String settleReason = autoApproved
                ? (readListed ? AUTO_APPROVE_REASON : READ_ONLY_AUTO_REASON)
                : fullAllow ? HOST_FULL_ACCESS_REASON
                : autoDenied ? HOST_READ_ONLY_DENY_REASON
                : null;
        boolean settled = settleReason != null;
        boolean approved = settled && !autoDenied;
        Approval approval = Approval.builder()
                .runId(request.runId())
                .source(ApprovalSource.ACP_PERMISSION)
                .status(settled
                        ? (approved ? ApprovalStatus.APPROVED : ApprovalStatus.DENIED)
                        : ApprovalStatus.PENDING)
                .reason(settled ? settleReason : registrationReason(request, toolName))
                .decidedAt(settled ? now : null)
                // The offered options belong on the operator-facing row too: the
                // ledger carries them for correlation, and the granted reply must
                // name the option the core actually offered, so the decision UI
                // and the E2E assertions read exactly what the core asked for.
                .optionsJson(optionsJson(request.options()))
                // F7: the ask's tool identity, argument document and risk tier belong
                // on the operator-facing row; a native ask has no ToolCall to enrich
                // from. Credential-shaped argument values are masked before persistence.
                .toolName(toolName)
                .arguments(boundedRedactedArguments(request.argumentsJson()))
                .riskTier(riskTierOf(toolName))
                .expiresAt(request.expiresAt())
                .build();
        if (settled) {
            approvals.save(approval);
        } else if (approvalGate.openRunDecision(approval).isEmpty()) {
            // At most one open decision per run (single decision model). A second
            // permission ask is refused rather than stacked behind the first: the
            // operator answers one decision, not a queue of them. Fail closed —
            // the existing decision still owns the run's slot.
            throw new IllegalStateException("Run " + request.runId()
                    + " already has an open decision; a second one is refused (request "
                    + request.requestId() + ", tool " + request.toolName() + ")");
        }

        AcpPermissionRequest row = AcpPermissionRequest.builder()
                .id(UUID.randomUUID())
                .approvalId(approval.getId())
                .kind(AcpPermissionRequest.Kind.NATIVE_PERMISSION)
                .runId(request.runId())
                .sessionId(request.sessionId())
                .requestId(request.requestId())
                .toolName(toolName)
                .target(request.target().name())
                // The digest stays over the exact payload (a write grant must match
                // the operation verbatim); the persisted document is redacted and
                // bounded because it is attacker-influenced and the column is TEXT.
                .argumentsDigest(WriteGrantService.digestOf(request.argumentsJson()))
                .argumentsJson(boundedRedactedArguments(request.argumentsJson()))
                .optionsJson(optionsJson(request.options()))
                .expiresAt(request.expiresAt())
                .deliveryState(PermissionDeliveryState.AWAITING_DECISION.name())
                .createdAt(now)
                .build();
        permissions.save(row);

        if (approved) {
            // Same delivery path as a manual ALLOW_ONCE decision: a native ask
            // is answered with the reply naming the single allow-once option the
            // core offered, a PLATFORM_MCP delivery issues its one-use grant
            // (and yields no native reply); a manually paused run has the
            // decision held. The policy, named by the reason, decided — no
            // operator ask may surface and nothing may wait.
            row.setSelectedOptionId(request.target() == PermissionTarget.NATIVE_TOOL
                    ? singleAllowOnceOptionId(request.options()).orElse(null)
                    : null);
            row.setDecidedAt(now);
            deliverAndHand(row, PermissionChoice.ALLOW_ONCE, now);
            log.info("Run {}: native ask for tool {} auto-approved by {}",
                    request.runId(), toolName, settleReason);
            return approval.getId();
        }

        if (autoDenied) {
            // The read-only host placement's deny list is enforced, not offered:
            // the core is answered with the single reject option it offered, so
            // the call never reaches the operator's filesystem and no card
            // surfaces for an approval that the policy would refuse anyway.
            row.setSelectedOptionId(singleOptionId(request.options(), PermissionChoice.DENY).orElse(null));
            row.setDecidedAt(now);
            deliverAndHand(row, PermissionChoice.DENY, now);
            log.info("Run {}: native ask for tool {} auto-denied by {}",
                    request.runId(), toolName, settleReason);
            return approval.getId();
        }

        // Only now — the correlation exists — may the ask surface to the operator.
        eventPublisher.publishEvent(new ApprovalRequestedEvent(this, approval.getId(), request.runId(), null));
        return approval.getId();
    }

    /** True when the approval is correlated with a native permission request. */
    @Transactional(readOnly = true)
    public boolean isNativePermissionRequest(UUID approvalId) {
        return permissions.findByApprovalId(Objects.requireNonNull(approvalId, "approvalId")).isPresent();
    }

    /** Where the delivery of this request stands (never its approval status). */
    @Transactional(readOnly = true)
    public PermissionDeliveryState deliveryState(UUID approvalId) {
        return PermissionDeliveryState.valueOf(rowFor(approvalId).getDeliveryState());
    }

    // ------------------------------------------------------------------
    // Decisions
    // ------------------------------------------------------------------

    /**
     * Applies one operator decision. The operator authority is checked first, so
     * a worker call changes nothing; an already-settled or expired request is
     * rejected and never answered.
     *
     * @return the native reply to hand to the owning session, present only when
     *         the decision was valid and delivery is not held
     */
    @Transactional(noRollbackFor = IllegalStateException.class)
    public Optional<PermissionReply> decide(UUID approvalId, PermissionChoice choice, ActorPrincipal actor) {
        Objects.requireNonNull(approvalId, "approvalId");
        Objects.requireNonNull(choice, "choice");
        Objects.requireNonNull(actor, "actor");
        // The single approval authority (spec §6.2): a worker credential, of any run, never decides.
        actor.requireOperator();
        Instant now = clock.instant();
        actor.requireActive(now);

        // Two overlapping operator decisions (double-click, client retry) must not
        // both observe PENDING: the loser would re-enter the gate on the settled
        // row and re-issue — and re-arm — the one-use grant of the identical
        // call. The in-process monitor serializes the deciders before they read
        // the approval and the locked finder holds the row write-lock until the
        // deciding transaction commits, so exactly one decision settles and the
        // loser blocks, observes the settled row and refuses.
        synchronized (decisionMonitor) {
            return decideLocked(approvalId, choice, now);
        }
    }

    /**
     * Phase 5.1: a live socket whose approvalMode is auto/full settles a native ask of a run
     * it owns. The decision is policy, never an operator's: the row's reason carries the mode
     * and policy marker and a metadata line names the owner. Delivery to the owning session is
     * the same as an operator decision.
     *
     * <p>The caller is an {@code AFTER_COMMIT} listener: the ask's own transaction is completed
     * but its synchronization (and bound EntityManager) is still on the thread, so a REQUIRED
     * transaction would silently reuse that dead EntityManager and the locked decision finder
     * would fail with "no transaction in progress". REQUIRES_NEW suspends that leftover state
     * and binds a fresh EntityManager for the decision.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public Optional<PermissionReply> decideAsPolicy(UUID approvalId, PermissionChoice choice,
                                                    String policyMarker) {
        Objects.requireNonNull(approvalId, "approvalId");
        Objects.requireNonNull(choice, "choice");
        Objects.requireNonNull(policyMarker, "policyMarker");
        Instant now = clock.instant();
        Optional<PermissionReply> reply;
        synchronized (decisionMonitor) {
            reply = decideLocked(approvalId, choice, now);
        }
        // Best-effort attribution: the reason is rewritten to the policy marker after the
        // settle (the status/delivery facts are unchanged). PROD-AUDIT's decidedBy column is
        // the durable fix and remains a production gate.
        approvals.findById(approvalId).ifPresent(approval -> {
            approval.setReason(policyMarker);
            approvals.save(approval);
        });
        return reply;
    }

    private Optional<PermissionReply> decideLocked(UUID approvalId, PermissionChoice choice, Instant now) {
        Approval approval = decisionLocks.findByIdForDecision(approvalId)
                .orElseThrow(() -> new IllegalArgumentException("Approval not found: " + approvalId));
        AcpPermissionRequest row = permissions.findByApprovalId(approvalId)
                .orElseThrow(() -> new IllegalArgumentException("Approval " + approvalId
                        + " is not a native permission request; it must be decided through the approval gate"));

        // A settled request is never rewritten — not even when its window has
        // since passed — so the recorded decision (and the delivery it produced)
        // stays the historical fact; only a PENDING row may still expire.
        if (approval.getStatus() != ApprovalStatus.PENDING) {
            if (approval.getStatus() == ApprovalStatus.EXPIRED) {
                markDeliveryExpired(row);
            }
            throw new IllegalStateException("Approval " + approvalId + " is already " + approval.getStatus()
                    + "; a decision on a settled request is refused");
        }
        if (!row.getExpiresAt().isAfter(now)) {
            expire(approval, row, now);
            throw new IllegalStateException("Permission request " + row.getRequestId() + " expired at "
                    + row.getExpiresAt() + "; no decision may be delivered");
        }

        String optionId = selectOption(row, choice);
        boolean approved = choice == PermissionChoice.ALLOW_ONCE;
        // Reuse the gate's decision internals: status, reason, decidedAt, tool-call
        // update, waiter release and ApprovalDecidedEvent stay identical to every
        // other approval decision.
        approvalGate.decideApproval(approvalId, approved, decisionReason(row, choice));

        row.setSelectedOptionId(optionId);
        row.setDecidedAt(now);
        return deliverAndHand(row, choice, now);
    }

    /**
     * Records the decision's delivery — a one-use grant for a {@code PLATFORM_MCP}
     * ask, the native reply for a {@code NATIVE_TOOL} ask (held while the run is
     * manually paused) — and hands a delivered reply to the run's owning core
     * session. Recording the decision is not delivery: the reply is handed to
     * the run coordinator, which pushes it to the run-owned session the ask came
     * from. A run this process does not own has no such session -- the sink
     * ignores it instead of routing the reply anywhere else.
     */
    private Optional<PermissionReply> deliverAndHand(AcpPermissionRequest row, PermissionChoice choice,
                                                     Instant now) {
        Optional<PermissionReply> reply = deliverDecision(row, choice, now);
        reply.ifPresent(this::handToOwningSession);
        return reply;
    }

    /**
     * True when the configured read-only policy settles {@code request}: its
     * tool is on the operator-configured list and its shape is answerable with
     * a single allow-once reply. A {@code PLATFORM_MCP} ask is covered by the
     * list alone (a one-use grant, no native reply); a listed {@code NATIVE_TOOL}
     * ask is covered when it offers the single allow-once option its reply will
     * name — the manual ALLOW_ONCE decision's own fail-closed selection — with
     * the operator's explicit listing as the provenance gate for a bare native
     * name (the CLI's {@code WebSearch}/{@code WebFetch} carries no platform
     * prefix by construction).
     *
     * <p>A native ask NOT on the list is never covered: it keeps the per-call
     * operator approval (spec §6.3), like a listed native ask that offers no
     * single allow-once option to answer with.
     */
    private boolean autoApprovalCovers(NativePermission request, String toolName) {
        if (!platformMcpAutoApproval.allows(toolName)) {
            return false;
        }
        if (request.target() == PermissionTarget.PLATFORM_MCP) {
            return true;
        }
        // A listed NATIVE_TOOL auto-settles only through the single allow-once
        // option its reply will name -- the exact shape the platform-MCP branch
        // already required. The operator's explicit listing is the provenance
        // gate for a bare native name (the CLI's own WebSearch/WebFetch carries
        // no platform prefix by construction).
        return request.target() == PermissionTarget.NATIVE_TOOL
                && singleAllowOnceOptionId(request.options()).isPresent();
    }

    /**
     * The option id a native ask's reply must name when exactly one allow-once
     * option was offered; empty when none or several were offered, because the
     * policy never guesses what the core did not offer (the manual ALLOW_ONCE
     * decision's own fail-closed selection).
     */
    private static Optional<String> singleAllowOnceOptionId(List<PermissionOption> options) {
        return singleOptionId(options, PermissionChoice.ALLOW_ONCE);
    }

    private static Optional<String> singleOptionId(List<PermissionOption> options, PermissionChoice choice) {
        List<PermissionOption> matches = options.stream()
                .filter(option -> option.choice() == choice)
                .toList();
        return matches.size() == 1 ? Optional.of(matches.get(0).optionId()) : Optional.empty();
    }

    /**
     * The delivery step a manual decision and the policy auto-approval share. A
     * decided ask of a manually paused run is HELD (never delivered while the
     * pause holds); otherwise the decision is delivered through {@link #deliver}
     * for this choice.
     */
    private Optional<PermissionReply> deliverDecision(AcpPermissionRequest row, PermissionChoice choice,
                                                      Instant now) {
        if (manuallyPausedRuns.contains(row.getRunId())) {
            // Recorded, held: resume does not approve, it only re-opens delivery.
            row.setDeliveryState(PermissionDeliveryState.HELD_MANUAL_PAUSE.name());
            permissions.save(row);
            return Optional.empty();
        }
        return Optional.ofNullable(deliver(row, choice, now));
    }

    /**
     * Hands one delivered reply to the run's owning session through the bound
     * {@link PermissionReplySink}. The sink is resolved at decision time (the
     * coordinator may not exist yet when this bean is constructed); a refusing
     * or absent sink leaves the decision recorded, which is what the operator
     * already observed, and is reported rather than escalated.
     */
    private void handToOwningSession(PermissionReply delivered) {
        PermissionReplySink sink = replySinks.get();
        if (sink == null) {
            return;
        }
        try {
            sink.deliver(delivered);
        } catch (RuntimeException e) {
            // The decision is recorded; a delivery failure is reported and never
            // turned into a second decision or a rolled-back grant.
            log.warn("The decided reply for request {} was recorded but not delivered to its"
                    + " run-owned session: {}", delivered.requestId(), e.getMessage());
        }
    }

    // ------------------------------------------------------------------
    // Delivery
    // ------------------------------------------------------------------

    /**
     * Expires every still-PENDING native ask of one run at its own recorded
     * window. The run's frozen deadline is also the ask's own expiry
     * ({@link #register} persists {@code expiresAt = runtime.spec().deadline()}),
     * so the run-deadline enforcement settles each ask by its own timeout
     * <em>before</em> it stops the run: the ask is EXPIRED with the expiry
     * adjudication ({@value #EXPIRY_REASON}), never rewritten as a consequence
     * of the stop. Only asks whose recorded window is at or before {@code asOf}
     * are touched — an ask still inside its window and an already-settled ask
     * are both left exactly as they are — and each settled ask's blocked waiter
     * is released exactly like the scheduled sweep does.
     *
     * @param runId the run whose pending asks the deadline reached
     * @param asOf  the instant the run deadline fired (the adjudication instant)
     * @return the number of asks this call settled
     */
    @Transactional
    public int expirePendingForRun(UUID runId, Instant asOf) {
        Objects.requireNonNull(runId, "runId");
        Objects.requireNonNull(asOf, "asOf");
        int settled = 0;
        for (AcpPermissionRequest row : permissions.findByRunId(runId)) {
            Approval approval = approvals.findById(row.getApprovalId()).orElse(null);
            if (approval == null || approval.getStatus() != ApprovalStatus.PENDING) {
                continue; // a settled ask is never rewritten
            }
            if (row.getExpiresAt().isAfter(asOf)) {
                continue; // still inside its own window
            }
            expire(approval, row, asOf);
            settled++;
        }
        return settled;
    }

    /**
     * The scheduled backstop for native asks orphaned past their own window —
     * the crash/restart windows in which no run deadline fired to settle them:
     * every ledger row still {@code AWAITING_DECISION} whose window has closed
     * is adjudicated exactly like the per-run deadline path — EXPIRED with the
     * recorded expiry reason ({@value #EXPIRY_REASON}), the ledger delivery
     * moved to EXPIRED, the blocked waiter released, and
     * {@link ApprovalExpiredEvent} published with the ask's tool name. A row
     * whose approval is missing or no longer PENDING is skipped: a settled ask
     * is never rewritten.
     *
     * @param asOf the sweep instant
     * @return the number of asks this call settled
     */
    @Transactional
    public int expireOverdueNativeAsks(Instant asOf) {
        Objects.requireNonNull(asOf, "asOf");
        int settled = 0;
        for (AcpPermissionRequest row : permissions.findByDeliveryStateAndExpiresAtBefore(
                PermissionDeliveryState.AWAITING_DECISION.name(), asOf)) {
            Approval approval = approvals.findById(row.getApprovalId()).orElse(null);
            if (approval == null || approval.getStatus() != ApprovalStatus.PENDING) {
                continue; // a settled ask is never rewritten
            }
            expireWith(approval, row, asOf, EXPIRY_REASON);
            settled++;
        }
        return settled;
    }

    /**
     * Settles every still-PENDING native ask of a run whose runtime has ended
     * (the run can no longer receive a reply, so the ask is adjudicated, never
     * left behind): EXPIRED with the recorded reason "run ended", the waiter
     * released, and {@link ApprovalExpiredEvent} published. Already-settled
     * asks are never rewritten.
     */
    @Transactional
    public int cancelPendingForRun(UUID runId) {
        Objects.requireNonNull(runId, "runId");
        int settled = 0;
        for (AcpPermissionRequest row : permissions.findByRunId(runId)) {
            Approval approval = approvals.findById(row.getApprovalId()).orElse(null);
            if (approval == null || approval.getStatus() != ApprovalStatus.PENDING) {
                continue;
            }
            expireWith(approval, row, clock.instant(), "run ended");
            settled++;
        }
        return settled;
    }

    /**
     * Delivers a decision that was held by a manual pause. Re-checks the state
     * inside this transaction: still paused, already delivered, not decided, or
     * expired → nothing is delivered, and an expired delivery is never replayed
     * (the recorded decision itself is not rewritten).
     */
    @Transactional
    public Optional<PermissionReply> deliverPending(UUID approvalId) {
        AcpPermissionRequest row = rowFor(approvalId);
        if (!PermissionDeliveryState.HELD_MANUAL_PAUSE.name().equals(row.getDeliveryState())) {
            return Optional.empty();
        }
        Approval approval = approvals.findById(approvalId)
                .orElseThrow(() -> new IllegalArgumentException("Approval not found: " + approvalId));
        Instant now = clock.instant();
        if (manuallyPausedRuns.contains(row.getRunId())) {
            return Optional.empty();
        }
        if (!row.getExpiresAt().isAfter(now)) {
            markDeliveryExpired(row);
            return Optional.empty();
        }
        if (approval.getStatus() != ApprovalStatus.APPROVED && approval.getStatus() != ApprovalStatus.DENIED) {
            return Optional.empty();
        }
        PermissionChoice choice = approval.getStatus() == ApprovalStatus.APPROVED
                ? PermissionChoice.ALLOW_ONCE : PermissionChoice.DENY;
        return Optional.ofNullable(deliver(row, choice, now));
    }

    /**
     * Manual pause of a run (spec §5.4): decided-but-undelivered replies stay
     * held until {@link #manualResume(UUID)}. Permission waiting and the manual
     * pause are separate control reasons; the pause never approves an ask.
     */
    public void manualPause(UUID runId) {
        manuallyPausedRuns.add(Objects.requireNonNull(runId, "runId"));
    }

    /** Clears the delivery hold; held decisions are re-validated by {@link #deliverPending(UUID)}. */
    public void manualResume(UUID runId) {
        manuallyPausedRuns.remove(Objects.requireNonNull(runId, "runId"));
    }

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

    /**
     * Hands the decision to its boundary: a {@code NATIVE_TOOL} decision yields
     * the reply the owning session answers with, a {@code PLATFORM_MCP}
     * allow-once decision issues exactly one one-use grant instead.
     */
    private PermissionReply deliver(AcpPermissionRequest row, PermissionChoice choice, Instant now) {
        PermissionTarget target = PermissionTarget.valueOf(row.getTarget());
        if (target == PermissionTarget.PLATFORM_MCP && choice == PermissionChoice.ALLOW_ONCE) {
            writeGrants.grant(row.getRunId(), row.getToolName(), row.getArgumentsDigest(), row.getExpiresAt());
        }
        row.setDeliveryState(PermissionDeliveryState.DELIVERED.name());
        row.setDeliveredAt(now);
        permissions.save(row);
        if (target == PermissionTarget.PLATFORM_MCP) {
            return null; // authorizing the call is the delivery; no core session is waiting
        }
        return new PermissionReply(row.getRunId(), row.getSessionId(), row.getRequestId(), row.getSelectedOptionId());
    }

    /**
     * Selects the offered option whose normalized kind matches the choice —
     * never an option's position and never an allow-always substitute. Exactly
     * one matching option must have been offered; anything else fails closed.
     */
    private String selectOption(AcpPermissionRequest row, PermissionChoice choice) {
        List<PermissionOption> options = parseOptions(row);
        List<String> offered = options.stream().map(PermissionOption::optionId).toList();
        List<PermissionOption> matches = options.stream().filter(option -> option.choice() == choice).toList();
        if (matches.isEmpty()) {
            throw new IllegalStateException("Permission request " + row.getRequestId() + " offered no " + choice
                    + " option; offered: " + offered);
        }
        if (matches.size() > 1) {
            throw new IllegalStateException("Permission request " + row.getRequestId() + " offered more than one "
                    + choice + " option; offered: " + offered);
        }
        return matches.get(0).optionId();
    }

    /**
     * Expires an ask that is still PENDING (the decide path checks the settled
     * state first, so a recorded decision is never rewritten). The blocked
     * waiter is released exactly like the scheduled sweep does, otherwise a
     * session blocked on the ask would wait for its own timeout.
     */
    private void expire(Approval approval, AcpPermissionRequest row, Instant now) {
        expireWith(approval, row, now, EXPIRY_REASON);
    }

    /**
     * The single native settle-by-timeout path. Publishes {@link ApprovalExpiredEvent}
     * with the ask's tool name so the operator learns what was skipped.
     */
    private void expireWith(Approval approval, AcpPermissionRequest row, Instant now, String reason) {
        approval.setStatus(ApprovalStatus.EXPIRED);
        approval.setReason(reason);
        approval.setDecidedAt(now);
        approvals.save(approval);
        markDeliveryExpired(row);
        eventPublisher.publishEvent(new ApprovalExpiredEvent(this, approval.getId(),
                approval.getRunId(), approval.getReason(), row.getToolName()));
    }

    private void markDeliveryExpired(AcpPermissionRequest row) {
        row.setDeliveryState(PermissionDeliveryState.EXPIRED.name());
        permissions.save(row);
    }

    private AcpPermissionRequest rowFor(UUID approvalId) {
        Objects.requireNonNull(approvalId, "approvalId");
        return permissions.findByApprovalId(approvalId)
                .orElseThrow(() -> new IllegalArgumentException(
                        "No native permission request is correlated with approval " + approvalId));
    }

    private static void requireCorrelation(NativePermission request) {
        requireText(request.runId() == null ? null : request.runId().toString(), "runId");
        requireText(request.sessionId(), "sessionId");
        requireText(request.requestId(), "requestId");
        requireText(request.toolName(), "toolName");
        Objects.requireNonNull(request.target(), "target");
        Objects.requireNonNull(request.expiresAt(), "expiresAt");
        if (request.options().isEmpty()) {
            throw new IllegalArgumentException("A native permission request must offer at least one decision option");
        }
    }

    private static void requireText(String value, String field) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException("A native permission request requires a " + field);
        }
    }

    private static boolean samePayload(AcpPermissionRequest row, NativePermission request) {
        // The row records the governed name; a wrapper ask re-registers under the
        // same identity it was recorded with, so a repeat is idempotent.
        return row.getToolName().equals(governedToolName(request))
                && row.getTarget().equals(request.target().name())
                && row.getArgumentsDigest().equals(WriteGrantService.digestOf(request.argumentsJson()))
                && row.getOptionsJson().equals(optionsJson(request.options()))
                && row.getExpiresAt().equals(request.expiresAt());
    }

    private String riskTierOf(String toolName) {
        RiskTier tier = riskTierResolver.apply(toolName);
        return tier != null ? tier.name() : null;
    }

    /**
     * The one generic MCP dispatcher a core may report instead of the MCP tool
     * it actually calls. Both shapes are recorded: some builds name the MCP tool
     * directly, others wrap it ({@code e2e/qoder/slice-a/03-mcp-auth.md}).
     */
    static final String GENERIC_MCP_DISPATCHER = "mcp_call";

    /** Where the dispatcher's own input names the MCP tool it calls. */
    private static final String MCP_TOOL_NAME_FIELD = "toolName";

    /**
     * The tool identity the platform governs an ask under.
     *
     * <p>A core that reaches the platform MCP server through one generic
     * {@code mcp_call} tool reports that wrapper, and the wrapper's own input
     * names the MCP tool that will run. The risk tier, the read-only policy,
     * the allowlist and the card must use that name: governing the wrapper left
     * every platform read gated as "unknown" while the display called it READ
     * (H3), and a write would have been gated under an opaque name with no
     * reviewed policy to show. An absent or unreadable inner name keeps the
     * wrapper, which no layer classifies and therefore stays gated — the
     * platform never guesses an authority for a call it cannot name.
     */
    private static String governedToolName(NativePermission request) {
        if (!GENERIC_MCP_DISPATCHER.equals(request.toolName())) {
            return request.toolName();
        }
        String inner = innerToolName(request.argumentsJson());
        return inner != null ? inner : request.toolName();
    }

    /** The MCP tool a generic dispatcher ask names, or null when it names none. */
    private static String innerToolName(String argumentsJson) {
        if (argumentsJson == null || argumentsJson.isBlank()) {
            return null;
        }
        try {
            String name = OPTIONS_MAPPER.readTree(argumentsJson).path("input")
                    .path(MCP_TOOL_NAME_FIELD).asText("");
            return name.isBlank() ? null : name;
        } catch (JsonProcessingException e) {
            return null;
        }
    }

    private static String registrationReason(NativePermission request, String toolName) {
        return "Native permission request " + request.requestId() + " from session " + request.sessionId()
                + " for tool " + toolName + " (" + request.target() + ")";
    }

    private static String decisionReason(AcpPermissionRequest row, PermissionChoice choice) {
        String verdict = choice == PermissionChoice.ALLOW_ONCE
                ? "Operator allowed one use of " + row.getToolName()
                : "Operator denied " + row.getToolName();
        return verdict + " (native permission request " + row.getRequestId() + ")";
    }

    /** TEXT column bound: MariaDB TEXT holds 64 KiB of bytes; keep a margin for the row. */
    static final int MAX_ARGUMENTS_BYTES = 60_000;

    /** Appended to a bounded document so a reader can tell it is incomplete. */
    static final String ARGUMENTS_TRUNCATION_SUFFIX = " [truncated]";

    /**
     * F7 bound: the ask's argument document is attacker-influenced (a Write ask
     * carries the file content) and both the approval row and the native-request
     * ledger store it. Redact credential-shaped values, then bound it by UTF-8
     * bytes — a character count would let multi-byte text overflow the TEXT
     * column — and cut on a character boundary.
     */
    static String boundedRedactedArguments(String argumentsJson) {
        String redacted = CredentialRedactor.redact(argumentsJson);
        if (redacted == null) {
            return null;
        }
        byte[] bytes = redacted.getBytes(StandardCharsets.UTF_8);
        if (bytes.length <= MAX_ARGUMENTS_BYTES) {
            return redacted;
        }
        int end = MAX_ARGUMENTS_BYTES - ARGUMENTS_TRUNCATION_SUFFIX.getBytes(StandardCharsets.UTF_8).length;
        while (end > 0 && (bytes[end] & 0xC0) == 0x80) {
            end--; // never split a UTF-8 continuation byte
        }
        return new String(bytes, 0, end, StandardCharsets.UTF_8) + ARGUMENTS_TRUNCATION_SUFFIX;
    }

    private static String optionsJson(List<PermissionOption> options) {
        try {
            return OPTIONS_MAPPER.writeValueAsString(options);
        } catch (Exception e) {
            throw new IllegalStateException("Offered permission options could not be persisted", e);
        }
    }

    private static List<PermissionOption> parseOptions(AcpPermissionRequest row) {
        try {
            return OPTIONS_MAPPER.readValue(row.getOptionsJson(), new TypeReference<>() {
            });
        } catch (Exception e) {
            throw new IllegalStateException("Permission request " + row.getRequestId()
                    + " carries no readable option set; the decision is refused", e);
        }
    }
}
