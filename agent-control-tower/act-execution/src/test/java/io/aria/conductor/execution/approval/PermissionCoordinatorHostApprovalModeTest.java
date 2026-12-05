package io.aria.conductor.execution.approval;

import io.aria.conductor.common.event.ApprovalRequestedEvent;
import io.aria.conductor.common.model.AcpPermissionRequest;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.repository.AcpPermissionRequestRepository;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.execution.mcp.McpProperties;
import io.aria.conductor.execution.mcp.PlatformMcpAutoApproval;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.execution.repository.ToolCallRepository;
import io.aria.conductor.execution.runtime.HostFileAccess;
import io.aria.conductor.execution.runtime.HostFileAccessProperties;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.when;

/**
 * Design §5.4: a HOST native permission ask under {@code aria.host.files=READ_ONLY} keeps its
 * unattended auto-deny for an ASK/AUTO run, but a run recorded {@code FULL} must not be denied by
 * the global host-file policy — its ask surfaces and is settled by the run-mode policy instead.
 * The bypass is scoped to the run whose row says FULL; it never lifts another run's denial.
 */
@ExtendWith(MockitoExtension.class)
class PermissionCoordinatorHostApprovalModeTest {

    private static final Instant T0 = Instant.parse("2026-12-05T12:00:00Z");
    private static final Instant EXPIRES_AT = Instant.parse("2026-12-05T12:05:00Z");
    private static final String SESSION_ID = "ses_host_mode";
    private static final String TOOL = "write_file";
    private static final List<PermissionOption> OFFERED = List.of(
            new PermissionOption("cancel", PermissionChoice.DENY),
            new PermissionOption("proceed_once", PermissionChoice.ALLOW_ONCE));

    @Mock private ApprovalRepository approvalRepository;
    @Mock private ApprovalDecisionLockRepository decisionLocks;
    @Mock private ToolCallRepository toolCallRepository;
    @Mock private AcpPermissionRequestRepository permissionRepository;
    @Mock private ApplicationEventPublisher eventPublisher;

    private final Map<UUID, Approval> approvalStore = new ConcurrentHashMap<>();
    private final Map<UUID, AcpPermissionRequest> permissionStore = new ConcurrentHashMap<>();
    private final Map<UUID, ApprovalMode> runModes = new HashMap<>();
    private final List<ApprovalRequestedEvent> requestedEvents = new ArrayList<>();
    private final List<PermissionReply> delivered = new ArrayList<>();

    private ApprovalGate gate;
    private PermissionCoordinator coordinator;

    @BeforeEach
    void setUp() {
        lenient().when(approvalRepository.save(any(Approval.class))).thenAnswer(inv -> {
            Approval approval = inv.getArgument(0);
            if (approval.getId() == null) {
                approval.setId(UUID.randomUUID());
            }
            approvalStore.put(approval.getId(), approval);
            return approval;
        });
        lenient().when(approvalRepository.findById(any(UUID.class)))
                .thenAnswer(inv -> Optional.ofNullable(approvalStore.get(inv.<UUID>getArgument(0))));
        lenient().when(decisionLocks.findByIdForDecision(any(UUID.class)))
                .thenAnswer(inv -> Optional.ofNullable(approvalStore.get(inv.<UUID>getArgument(0))));
        lenient().when(toolCallRepository.save(any())).thenAnswer(inv -> inv.getArgument(0));
        lenient().when(toolCallRepository.findById(any(UUID.class))).thenReturn(Optional.empty());

        lenient().when(permissionRepository.save(any(AcpPermissionRequest.class))).thenAnswer(inv -> {
            AcpPermissionRequest row = inv.getArgument(0);
            if (row.getId() == null) {
                row.setId(UUID.randomUUID());
            }
            permissionStore.put(row.getId(), row);
            return row;
        });
        lenient().when(permissionRepository.findByApprovalId(any(UUID.class))).thenAnswer(inv -> {
            UUID approvalId = inv.getArgument(0);
            return permissionStore.values().stream()
                    .filter(row -> approvalId.equals(row.getApprovalId()))
                    .findFirst();
        });
        lenient().when(permissionRepository.findByRunIdAndSessionIdAndRequestId(
                        any(UUID.class), any(String.class), any(String.class)))
                .thenAnswer(inv -> {
                    UUID runId = inv.getArgument(0);
                    String sessionId = inv.getArgument(1);
                    String requestId = inv.getArgument(2);
                    return permissionStore.values().stream()
                            .filter(row -> runId.equals(row.getRunId()))
                            .filter(row -> sessionId.equals(row.getSessionId()))
                            .filter(row -> requestId.equals(row.getRequestId()))
                            .findFirst();
                });
        lenient().when(permissionRepository.findByRunId(any(UUID.class))).thenAnswer(inv -> {
            UUID runId = inv.getArgument(0);
            return permissionStore.values().stream()
                    .filter(row -> runId.equals(row.getRunId()))
                    .toList();
        });
        lenient().doAnswer(inv -> {
            requestedEvents.add(inv.getArgument(0));
            return null;
        }).when(eventPublisher).publishEvent(any(ApprovalRequestedEvent.class));
    }

    /** A coordinator under {@code aria.host.files=READ_ONLY} reading each run's recorded mode. */
    private PermissionCoordinator coordinator() {
        MutableClock clock = new MutableClock(T0);
        this.gate = new ApprovalGate(approvalRepository, toolCallRepository, eventPublisher);
        WriteGrantService writeGrants = new WriteGrantService(permissionRepository, clock);
        HostFileAccessProperties hostFiles = new HostFileAccessProperties();
        hostFiles.setFiles(HostFileAccess.READ_ONLY);
        return new PermissionCoordinator(gate, approvalRepository, decisionLocks, permissionRepository,
                writeGrants, new PlatformMcpAutoApproval(new McpProperties()), eventPublisher, hostFiles,
                () -> delivered::add,
                (RunApprovalModeReader) runId -> runModes.getOrDefault(runId, ApprovalMode.ASK), clock);
    }

    @Test
    void hostReadOnlyAndFullRunSurfacesTheAskThenSettlesByPolicy() {
        UUID run = UUID.fromString("00000000-0000-0000-0000-000000000501");
        runModes.put(run, ApprovalMode.FULL);
        coordinator = coordinator();

        UUID approvalId = coordinator.register(permission(run, "0"), ExecutionMode.HOST);

        Approval approval = approvalStore.get(approvalId);
        assertThat(approval.getStatus()).isEqualTo(ApprovalStatus.PENDING);
        assertThat(approval.getReason()).isNotEqualTo(PermissionCoordinator.HOST_READ_ONLY_DENY_REASON);
        assertThat(requestedEvents).extracting(ApprovalRequestedEvent::getApprovalId).containsExactly(approvalId);
        assertThat(delivered).isEmpty();

        // The surfaced ask can be settled through the same policy authority the run-mode
        // decider uses (decideAsPolicy), delivering the single allow-once reply.
        String marker = "auto-approved by approvalMode=FULL (policy=dashboard.approval-mode) tool=" + TOOL;
        coordinator.decideAsPolicy(approvalId, PermissionChoice.ALLOW_ONCE, marker);

        assertThat(approvalStore.get(approvalId).getStatus()).isEqualTo(ApprovalStatus.APPROVED);
        assertThat(approvalStore.get(approvalId).getReason()).isEqualTo(marker);
        assertThat(delivered).containsExactly(new PermissionReply(run, SESSION_ID, "0", "proceed_once"));
    }

    @Test
    void hostReadOnlyKeepsTheAutoDenyForAutoAndAskRuns() {
        coordinator = coordinator();

        for (ApprovalMode mode : List.of(ApprovalMode.AUTO, ApprovalMode.ASK)) {
            UUID run = UUID.randomUUID();
            runModes.put(run, mode);

            UUID approvalId = coordinator.register(permission(run, mode.name()), ExecutionMode.HOST);

            Approval approval = approvalStore.get(approvalId);
            assertThat(approval.getStatus()).as("mode %s", mode).isEqualTo(ApprovalStatus.DENIED);
            assertThat(approval.getReason()).isEqualTo(PermissionCoordinator.HOST_READ_ONLY_DENY_REASON);
            AcpPermissionRequest row = permissionRow(approvalId);
            assertThat(row.getSelectedOptionId()).isEqualTo("cancel");
            assertThat(row.getDeliveryState()).isEqualTo(PermissionDeliveryState.DELIVERED.name());
            assertThat(delivered).contains(new PermissionReply(run, SESSION_ID, mode.name(), "cancel"));
        }
        assertThat(requestedEvents).isEmpty();
    }

    @Test
    void fullOnOneRunDoesNotLiftAnotherRunsHostDenial() {
        UUID fullRun = UUID.fromString("00000000-0000-0000-0000-000000000511");
        UUID otherRun = UUID.fromString("00000000-0000-0000-0000-000000000512");
        runModes.put(fullRun, ApprovalMode.FULL);
        // otherRun defaults to ASK.
        coordinator = coordinator();

        UUID denied = coordinator.register(permission(otherRun, "other"), ExecutionMode.HOST);
        UUID surfaced = coordinator.register(permission(fullRun, "full"), ExecutionMode.HOST);

        assertThat(approvalStore.get(denied).getStatus()).isEqualTo(ApprovalStatus.DENIED);
        assertThat(approvalStore.get(denied).getReason())
                .isEqualTo(PermissionCoordinator.HOST_READ_ONLY_DENY_REASON);
        assertThat(approvalStore.get(surfaced).getStatus()).isEqualTo(ApprovalStatus.PENDING);
        assertThat(requestedEvents).extracting(ApprovalRequestedEvent::getApprovalId).containsExactly(surfaced);
    }

    private static NativePermission permission(UUID run, String requestId) {
        return new NativePermission(run, SESSION_ID, requestId, TOOL, PermissionTarget.NATIVE_TOOL,
                "{\"path\":\"notes.txt\",\"content\":\"hello\"}", OFFERED, EXPIRES_AT);
    }

    private AcpPermissionRequest permissionRow(UUID approvalId) {
        return permissionStore.values().stream()
                .filter(row -> approvalId.equals(row.getApprovalId()))
                .findFirst()
                .orElseThrow();
    }

    private static final class MutableClock extends Clock {
        private Instant now;

        private MutableClock(Instant now) {
            this.now = now;
        }

        @Override
        public ZoneOffset getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
