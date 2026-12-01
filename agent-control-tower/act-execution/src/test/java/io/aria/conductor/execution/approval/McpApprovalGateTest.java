package io.aria.conductor.execution.approval;

import io.aria.conductor.common.model.AcpPermissionRequest;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.repository.AcpPermissionRequestRepository;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.common.security.ActorPrincipal;
import io.aria.conductor.execution.repository.ApprovalRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.transaction.annotation.Transactional;

import java.lang.reflect.Method;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * The platform MCP approval gate (R3 Task 3). A direct MCP caller that is not the
 * operator must wait for the operator's per-call decision, and only an
 * {@code APPROVED} + {@code DELIVERED} ask may consume the one-use grant the
 * coordinator issued for exactly this argument document. Denial, expiry, a gate
 * deadline, a missing delivery and a refused consume all fail closed before any
 * upstream call, and the wait never runs inside a transaction.
 *
 * <p>The payload is a synthetic redacted argument document — the gate never sees
 * a raw question, and nothing here logs one.
 */
@ExtendWith(MockitoExtension.class)
class McpApprovalGateTest {

    private static final Instant NOW = Instant.parse("2026-11-25T10:00:00Z");
    private static final Duration POLL = Duration.ofSeconds(1);
    private static final String TOOL = "ask_knowledge";
    /** Pre-redacted argument document: a question digest and length, never the question. */
    private static final String PAYLOAD = "{\"questionSha256\":\"abc\",\"questionLength\":42}";

    @Mock private PermissionCoordinator coordinator;
    @Mock private ApprovalRepository approvals;
    @Mock private AcpPermissionRequestRepository permissions;
    @Mock private WriteGrantService grants;

    private final MutableClock clock = new MutableClock(NOW);

    private McpApprovalGate gate() {
        return gate(noWait());
    }

    private McpApprovalGate gate(McpApprovalGate.ApprovalWait wait) {
        return new McpApprovalGate(coordinator, approvals, permissions, grants, clock, POLL, wait);
    }

    /** The wait that never blocks: every test's stub is already settled or expires by the clock. */
    private McpApprovalGate.ApprovalWait noWait() {
        return duration -> clock.advance(duration);
    }

    @Test
    void theGateConsumesOnlyAfterAnApprovedDeliveryAndNeverHoldsATransaction() {
        UUID runId = UUID.randomUUID();
        UUID approvalId = UUID.randomUUID();
        Instant deadline = NOW.plusSeconds(60);
        when(coordinator.register(any(NativePermission.class), eq(ExecutionMode.HOST))).thenReturn(approvalId);
        when(approvals.findById(approvalId))
                .thenReturn(Optional.of(approval(approvalId, runId, ApprovalStatus.APPROVED)));
        when(permissions.findByApprovalId(approvalId))
                .thenReturn(Optional.of(deliveredRow(approvalId, PermissionDeliveryState.DELIVERED)));
        when(grants.consume(eq(runId), eq(TOOL), anyString())).thenReturn(true);

        McpApprovalGate.ApprovalTicket ticket = gate().request(
                ActorPrincipal.worker(runId, deadline), TOOL, PAYLOAD, deadline);

        assertThat(ticket.approvalId()).isEqualTo(approvalId);
        assertThat(ticket.runId()).isEqualTo(runId);
        assertThat(ticket.digest()).isEqualTo(WriteGrantService.digestOf(PAYLOAD));
        verify(grants, times(1)).consume(runId, TOOL, WriteGrantService.digestOf(PAYLOAD));
    }

    @Test
    void aPendingApprovalIsPolledUntilTheDeliveredDecisionArrives() {
        UUID runId = UUID.randomUUID();
        UUID approvalId = UUID.randomUUID();
        Instant deadline = NOW.plusSeconds(60);
        when(coordinator.register(any(NativePermission.class), eq(ExecutionMode.HOST))).thenReturn(approvalId);
        when(approvals.findById(approvalId))
                .thenReturn(Optional.of(approval(approvalId, runId, ApprovalStatus.PENDING)))
                .thenReturn(Optional.of(approval(approvalId, runId, ApprovalStatus.APPROVED)));
        when(permissions.findByApprovalId(approvalId))
                .thenReturn(Optional.of(deliveredRow(approvalId, PermissionDeliveryState.AWAITING_DECISION)))
                .thenReturn(Optional.of(deliveredRow(approvalId, PermissionDeliveryState.DELIVERED)));
        when(grants.consume(eq(runId), eq(TOOL), anyString())).thenReturn(true);

        McpApprovalGate.ApprovalTicket ticket = gate().request(
                ActorPrincipal.worker(runId, deadline), TOOL, PAYLOAD, deadline);

        assertThat(ticket.approvalId()).isEqualTo(approvalId);
        // Poll 1: still PENDING. Poll 2: APPROVED but not yet delivered. Poll 3: delivered.
        verify(approvals, times(3)).findById(approvalId);
        verify(grants, times(1)).consume(eq(runId), eq(TOOL), anyString());
    }

    @Test
    void aDeniedApprovalRefusesBeforeAnyConsume() {
        UUID runId = UUID.randomUUID();
        UUID approvalId = UUID.randomUUID();
        Instant deadline = NOW.plusSeconds(60);
        when(coordinator.register(any(NativePermission.class), eq(ExecutionMode.HOST))).thenReturn(approvalId);
        when(approvals.findById(approvalId))
                .thenReturn(Optional.of(approval(approvalId, runId, ApprovalStatus.DENIED)));

        assertThatThrownBy(() -> gate().request(
                ActorPrincipal.worker(runId, deadline), TOOL, PAYLOAD, deadline))
                .isInstanceOf(SecurityException.class)
                .hasMessage("The operator denied the 'ask_knowledge' approval; the call is refused");

        verify(grants, never()).consume(any(), anyString(), anyString());
    }

    @Test
    void anExpiredApprovalRefusesBeforeAnyConsume() {
        UUID runId = UUID.randomUUID();
        UUID approvalId = UUID.randomUUID();
        Instant deadline = NOW.plusSeconds(60);
        when(coordinator.register(any(NativePermission.class), eq(ExecutionMode.HOST))).thenReturn(approvalId);
        when(approvals.findById(approvalId))
                .thenReturn(Optional.of(approval(approvalId, runId, ApprovalStatus.EXPIRED)));

        assertThatThrownBy(() -> gate().request(
                ActorPrincipal.worker(runId, deadline), TOOL, PAYLOAD, deadline))
                .isInstanceOf(SecurityException.class)
                .hasMessage("The 'ask_knowledge' approval expired before it could be delivered; the call is refused");

        verify(grants, never()).consume(any(), anyString(), anyString());
    }

    /**
     * An approved ask whose delivery is still held (a manually paused run) is never
     * treated as delivered, and an approved ask with no delivery at all is not
     * either: the gate waits until its own deadline and then refuses.
     */
    @Test
    void anApprovedButUndeliveredApprovalTimesOutWithoutConsuming() {
        UUID runId = UUID.randomUUID();
        UUID approvalId = UUID.randomUUID();
        Instant deadline = NOW.plusSeconds(10);
        when(coordinator.register(any(NativePermission.class), eq(ExecutionMode.HOST))).thenReturn(approvalId);
        when(approvals.findById(approvalId))
                .thenReturn(Optional.of(approval(approvalId, runId, ApprovalStatus.APPROVED)));
        when(permissions.findByApprovalId(approvalId))
                .thenReturn(Optional.of(deliveredRow(approvalId, PermissionDeliveryState.HELD_MANUAL_PAUSE)));

        assertThatThrownBy(() -> gate().request(
                ActorPrincipal.worker(runId, deadline), TOOL, PAYLOAD, deadline))
                .isInstanceOf(SecurityException.class)
                .hasMessage("No delivered 'ask_knowledge' approval before the gate deadline "
                        + deadline + "; the call is refused");

        verify(grants, never()).consume(any(), anyString(), anyString());
    }

    @Test
    void aMissingApprovalOrPermissionRowTimesOutWithoutConsuming() {
        UUID runId = UUID.randomUUID();
        UUID approvalId = UUID.randomUUID();
        Instant deadline = NOW.plusSeconds(5);
        when(coordinator.register(any(NativePermission.class), eq(ExecutionMode.HOST))).thenReturn(approvalId);
        when(approvals.findById(approvalId)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> gate().request(
                ActorPrincipal.worker(runId, deadline), TOOL, PAYLOAD, deadline))
                .isInstanceOf(SecurityException.class)
                .hasMessageStartingWith("No delivered 'ask_knowledge' approval before the gate deadline");

        verify(grants, never()).consume(any(), anyString(), anyString());
    }

    /**
     * F1: the configured read-only auto-approval list must never settle a governed ask.
     * A row the coordinator auto-approved for {@code ask_knowledge} is {@code APPROVED}
     * and delivered, but no operator decided it: the gate refuses it, consumes nothing
     * and makes no upstream call.
     */
    @Test
    void anAutoApprovedApprovalIsRefusedBeforeAnyConsume() {
        UUID runId = UUID.randomUUID();
        UUID approvalId = UUID.randomUUID();
        Instant deadline = NOW.plusSeconds(60);
        when(coordinator.register(any(NativePermission.class), eq(ExecutionMode.HOST))).thenReturn(approvalId);
        when(approvals.findById(approvalId))
                .thenReturn(Optional.of(Approval.builder().id(approvalId).runId(runId)
                        .status(ApprovalStatus.APPROVED)
                        .reason(PermissionCoordinator.AUTO_APPROVE_REASON)
                        .build()));
        when(permissions.findByApprovalId(approvalId))
                .thenReturn(Optional.of(deliveredRow(approvalId, PermissionDeliveryState.DELIVERED)));

        assertThat(McpApprovalGate.isAutoApproved(
                Approval.builder().reason(PermissionCoordinator.AUTO_APPROVE_REASON).build()))
                .as("the coordinator's policy reason is the auto-approval marker")
                .isTrue();
        assertThat(McpApprovalGate.isAutoApproved(
                Approval.builder().reason("Operator allowed one use of ask_knowledge").build()))
                .as("an operator decision is never treated as auto-approved")
                .isFalse();

        assertThatThrownBy(() -> gate().request(
                ActorPrincipal.worker(runId, deadline), TOOL, PAYLOAD, deadline))
                .isInstanceOf(SecurityException.class)
                .hasMessageContaining("auto-approved by the read-only policy")
                .hasMessageContaining("an ask requires an operator decision");

        verify(grants, never()).consume(any(), anyString(), anyString());
    }

    /** A delivered approval whose grant is spent, expired or bound elsewhere is a refusal. */
    @Test
    void aRefusedConsumeIsASecurityRefusal() {
        UUID runId = UUID.randomUUID();
        UUID approvalId = UUID.randomUUID();
        Instant deadline = NOW.plusSeconds(60);
        when(coordinator.register(any(NativePermission.class), eq(ExecutionMode.HOST))).thenReturn(approvalId);
        when(approvals.findById(approvalId))
                .thenReturn(Optional.of(approval(approvalId, runId, ApprovalStatus.APPROVED)));
        when(permissions.findByApprovalId(approvalId))
                .thenReturn(Optional.of(deliveredRow(approvalId, PermissionDeliveryState.DELIVERED)));
        when(grants.consume(eq(runId), eq(TOOL), anyString())).thenReturn(false);

        assertThatThrownBy(() -> gate().request(
                ActorPrincipal.worker(runId, deadline), TOOL, PAYLOAD, deadline))
                .isInstanceOf(SecurityException.class)
                .hasMessage("The one-use grant for 'ask_knowledge' (approval " + approvalId
                        + ") could not be consumed; the call is refused");
    }

    @Test
    void anInterruptedWaitRefusesAndRestoresTheInterruptFlag() {
        UUID runId = UUID.randomUUID();
        UUID approvalId = UUID.randomUUID();
        Instant deadline = NOW.plusSeconds(60);
        when(coordinator.register(any(NativePermission.class), eq(ExecutionMode.HOST))).thenReturn(approvalId);
        when(approvals.findById(approvalId))
                .thenReturn(Optional.of(approval(approvalId, runId, ApprovalStatus.PENDING)));

        McpApprovalGate.ApprovalWait interrupted = duration -> {
            throw new InterruptedException("stop");
        };

        try {
            assertThatThrownBy(() -> gate(interrupted).request(
                    ActorPrincipal.worker(runId, deadline), TOOL, PAYLOAD, deadline))
                    .isInstanceOf(SecurityException.class)
                    .hasMessage("Interrupted while waiting for the 'ask_knowledge' approval; the call is refused");
            assertThat(Thread.currentThread().isInterrupted())
                    .as("the interrupt is restored, never swallowed")
                    .isTrue();
        } finally {
            Thread.interrupted();
        }
        verify(grants, never()).consume(any(), anyString(), anyString());
    }

    /**
     * An operator-direct MCP call has no run, and {@code approvals.run_id} is a
     * NOT NULL foreign key to {@code runs(id)}: registering such an ask would fail
     * inside the coordinator with a persistence error instead of a refusal, and no
     * card would ever reach the operator. The gate therefore refuses it up front
     * with a stable {@link SecurityException}, before any registration.
     */
    @Test
    void anOperatorDirectCallIsRefusedBeforeAnyRegistration() {
        Instant deadline = NOW.plusSeconds(60);

        assertThatThrownBy(() -> gate().request(
                ActorPrincipal.operator(deadline), TOOL, PAYLOAD, deadline))
                .isInstanceOf(SecurityException.class)
                .hasMessage("The 'ask_knowledge' approval requires a run-scoped caller; "
                        + "an operator-direct MCP call is refused before any approval is registered");

        verifyNoInteractions(coordinator, approvals, permissions, grants);
    }

    /**
     * A worker carries its real run, so the gate registers the ask exactly as the
     * coordinator expects (PLATFORM_MCP, allow-once + deny, one per-call request
     * id) and binds the ticket and the one-use grant to that run.
     */
    @Test
    void aWorkerRunRegistersThePlatformAskBoundToItsRun() {
        UUID runId = UUID.randomUUID();
        UUID approvalId = UUID.randomUUID();
        Instant deadline = NOW.plusSeconds(60);
        when(coordinator.register(any(NativePermission.class), eq(ExecutionMode.HOST))).thenReturn(approvalId);
        when(approvals.findById(approvalId))
                .thenReturn(Optional.of(approval(approvalId, runId, ApprovalStatus.APPROVED)));
        when(permissions.findByApprovalId(approvalId))
                .thenReturn(Optional.of(deliveredRow(approvalId, PermissionDeliveryState.DELIVERED)));
        when(grants.consume(any(UUID.class), eq(TOOL), anyString())).thenReturn(true);

        McpApprovalGate.ApprovalTicket ticket = gate().request(
                ActorPrincipal.worker(runId, deadline), TOOL, PAYLOAD, deadline);

        ArgumentCaptor<NativePermission> captor = ArgumentCaptor.forClass(NativePermission.class);
        verify(coordinator).register(captor.capture(), eq(ExecutionMode.HOST));
        NativePermission permission = captor.getValue();

        assertThat(permission.runId()).as("the worker's own run is used").isEqualTo(runId);
        assertThat(ticket.runId()).isEqualTo(permission.runId());
        assertThat(permission.sessionId()).isEqualTo(McpApprovalGate.SESSION_ID).isEqualTo("mcp-ask");
        assertThat(permission.requestId()).isNotBlank();
        assertThat(permission.toolName()).isEqualTo(TOOL);
        assertThat(permission.target()).isEqualTo(PermissionTarget.PLATFORM_MCP);
        assertThat(permission.argumentsJson()).isEqualTo(PAYLOAD);
        assertThat(permission.expiresAt()).isEqualTo(deadline);
        assertThat(permission.options()).extracting(PermissionOption::optionId)
                .containsExactly("allow_once", "deny");
        assertThat(permission.options()).extracting(PermissionOption::choice)
                .containsExactly(PermissionChoice.ALLOW_ONCE, PermissionChoice.DENY);
        verify(grants, times(1)).consume(permission.runId(), TOOL, WriteGrantService.digestOf(PAYLOAD));
    }

    @Test
    void anExpiredActorCredentialIsRefusedBeforeAnyRegistration() {
        Instant deadline = NOW.plusSeconds(60);

        assertThatThrownBy(() -> gate().request(
                ActorPrincipal.worker(UUID.randomUUID(), NOW.minusSeconds(1)), TOOL, PAYLOAD, deadline))
                .isInstanceOf(SecurityException.class)
                .hasMessage("Actor credential expired");

        verifyNoInteractions(coordinator, approvals, permissions, grants);
    }

    @Test
    void aGateDeadlineThatHasAlreadyPassedIsRefusedBeforeAnyRegistration() {
        assertThatThrownBy(() -> gate().request(
                ActorPrincipal.worker(UUID.randomUUID(), NOW.plusSeconds(60)), TOOL, PAYLOAD, NOW))
                .isInstanceOf(SecurityException.class)
                .hasMessage("The 'ask_knowledge' approval gate deadline " + NOW
                        + " has already passed; no call is made");

        verifyNoInteractions(coordinator, approvals, permissions, grants);
    }

    /**
     * The wait must never hold a transaction: the coordinator's registration and
     * the repositories' own reads each own their transaction, and a caller blocked
     * inside one would pin a connection for as long as the operator takes.
     */
    @Test
    void theGateHoldsNoTransactionOnAnyMethod() {
        assertThat(McpApprovalGate.class.isAnnotationPresent(Transactional.class)).isFalse();
        for (Method method : McpApprovalGate.class.getDeclaredMethods()) {
            assertThat(method.getAnnotation(Transactional.class))
                    .as("McpApprovalGate.%s must not be @Transactional", method.getName())
                    .isNull();
        }
    }

    private static Approval approval(UUID approvalId, UUID runId, ApprovalStatus status) {
        return Approval.builder().id(approvalId).runId(runId).status(status).build();
    }

    private static AcpPermissionRequest deliveredRow(UUID approvalId, PermissionDeliveryState state) {
        return AcpPermissionRequest.builder()
                .approvalId(approvalId)
                .deliveryState(state.name())
                .build();
    }

    /** A clock the injected wait advances, so the poll loop is deterministic and never sleeps. */
    private static final class MutableClock extends Clock {

        private Instant now;

        private MutableClock(Instant start) {
            this.now = start;
        }

        private void advance(Duration duration) {
            now = now.plus(duration);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
