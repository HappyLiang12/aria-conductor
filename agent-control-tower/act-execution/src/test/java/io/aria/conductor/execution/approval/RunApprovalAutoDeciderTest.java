package io.aria.conductor.execution.approval;

import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.event.ApprovalDecidedEvent;
import io.aria.conductor.common.event.ApprovalRequestedEvent;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.RiskTier;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.execution.pipeline.ToolRiskResolver;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.execution.repository.ToolCallRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The dashboard run-mode policy matrix (design §5.3): one {@code ApprovalRequestedEvent}
 * listener settles a tool permission ask when the run's recorded mode is AUTO (non-destructive,
 * known risk) or FULL (everything), and leaves ASK, destructive/unknown AUTO, human questions
 * and already-settled rows untouched. The settle reason carries the policy marker so a policy
 * decision is never mistaken for an operator decision.
 */
@ExtendWith(MockitoExtension.class)
class RunApprovalAutoDeciderTest {

    private static final UUID RUN_ID = UUID.fromString("00000000-0000-0000-0000-000000000401");
    private static final UUID APPROVAL_ID = UUID.fromString("00000000-0000-0000-0000-0000000004a1");
    private static final String TOOL = "write_file";
    private static final String AUTO_MARKER =
            "auto-approved by approvalMode=AUTO (policy=dashboard.approval-mode) tool=" + TOOL;
    private static final String FULL_MARKER =
            "auto-approved by approvalMode=FULL (policy=dashboard.approval-mode) tool=" + TOOL;

    @Mock private ApprovalRepository approvals;
    @Mock private RunRepository runs;
    @Mock private ToolRiskResolver risks;
    @Mock private PermissionCoordinator permissions;

    private final Map<UUID, Approval> approvalStore = new ConcurrentHashMap<>();
    private final List<Object> published = new CopyOnWriteArrayList<>();
    private final Set<UUID> unreadNotifications = ConcurrentHashMap.newKeySet();

    /**
     * The exact contract of the real {@code NotificationTriggerListener} (act-aria, not on this
     * module's classpath): the request opens an unread "approval requested" entry and a decision
     * marks it read. The settle path must therefore publish {@link ApprovalDecidedEvent}; it may
     * never leave the request notification unread.
     */
    private final ApplicationEventPublisher publisher = event -> {
        published.add(event);
        if (event instanceof ApprovalRequestedEvent requested) {
            unreadNotifications.add(requested.getApprovalId());
        }
        if (event instanceof ApprovalDecidedEvent decided) {
            unreadNotifications.remove(decided.getApprovalId());
        }
    };

    private FakeApprovalGate approvalGate;
    private RunApprovalModeReaderImpl modes;
    private RunApprovalAutoDecider decider;

    @BeforeEach
    void setUp() {
        lenient().when(approvals.save(any(Approval.class))).thenAnswer(inv -> {
            Approval approval = inv.getArgument(0);
            approvalStore.put(approval.getId(), approval);
            return approval;
        });
        lenient().when(approvals.findById(any(UUID.class)))
                .thenAnswer(inv -> Optional.ofNullable(approvalStore.get(inv.<UUID>getArgument(0))));
        lenient().when(approvals.countPendingDecisions()).thenAnswer(inv -> approvalStore.values().stream()
                .filter(a -> a.getStatus() == ApprovalStatus.PENDING)
                .count());

        approvalGate = new FakeApprovalGate(approvals, org.mockito.Mockito.mock(ToolCallRepository.class),
                publisher);
        modes = new RunApprovalModeReaderImpl(runs);
        decider = new RunApprovalAutoDecider(approvals, new RunApprovalPolicy(modes, risks),
                permissions, approvalGate, Runnable::run);
    }

    // ------------------------------------------------------------------
    // matrix
    // ------------------------------------------------------------------

    @Test
    void askDoesNothing() {
        Approval approval = pending(ApprovalSource.ACP_PERMISSION);
        when(approvals.findById(APPROVAL_ID)).thenReturn(Optional.of(approval));
        when(runs.findById(RUN_ID)).thenReturn(Optional.of(run(ApprovalMode.ASK)));

        decider.onRequested(event());

        verify(permissions, never()).decideAsPolicy(any(), any(), any());
        assertThat(approval.getStatus()).isEqualTo(ApprovalStatus.PENDING);
    }

    @Test
    void autoSettlesWriteLocal() {
        Approval approval = pending(ApprovalSource.ACP_PERMISSION);
        when(approvals.findById(APPROVAL_ID)).thenReturn(Optional.of(approval));
        when(runs.findById(RUN_ID)).thenReturn(Optional.of(run(ApprovalMode.AUTO)));
        when(risks.knows(TOOL)).thenReturn(true);
        when(risks.resolve(TOOL)).thenReturn(RiskTier.WRITE_LOCAL);

        decider.onRequested(event());

        verify(permissions).decideAsPolicy(eq(APPROVAL_ID), eq(PermissionChoice.ALLOW_ONCE), eq(AUTO_MARKER));
    }

    @Test
    void autoLeavesDestructivePending() {
        Approval approval = pending(ApprovalSource.ACP_PERMISSION);
        when(approvals.findById(APPROVAL_ID)).thenReturn(Optional.of(approval));
        when(runs.findById(RUN_ID)).thenReturn(Optional.of(run(ApprovalMode.AUTO)));
        when(risks.knows(TOOL)).thenReturn(true);
        when(risks.resolve(TOOL)).thenReturn(RiskTier.DESTRUCTIVE);

        decider.onRequested(event());

        verify(permissions, never()).decideAsPolicy(any(), any(), any());
        assertThat(approval.getStatus()).isEqualTo(ApprovalStatus.PENDING);
    }

    @Test
    void autoLeavesUnknownRiskPending() {
        Approval approval = pending(ApprovalSource.ACP_PERMISSION);
        when(approvals.findById(APPROVAL_ID)).thenReturn(Optional.of(approval));
        when(runs.findById(RUN_ID)).thenReturn(Optional.of(run(ApprovalMode.AUTO)));
        when(risks.knows(TOOL)).thenReturn(false);

        decider.onRequested(event());

        verify(permissions, never()).decideAsPolicy(any(), any(), any());
        assertThat(approval.getStatus()).isEqualTo(ApprovalStatus.PENDING);
    }

    @Test
    void fullSettlesDestructiveAndOperatorOnly() {
        Approval destructive = pending(ApprovalSource.ACP_PERMISSION);
        when(approvals.findById(APPROVAL_ID)).thenReturn(Optional.of(destructive));
        when(runs.findById(RUN_ID)).thenReturn(Optional.of(run(ApprovalMode.FULL)));
        when(risks.knows(TOOL)).thenReturn(true);
        when(risks.resolve(TOOL)).thenReturn(RiskTier.DESTRUCTIVE);

        decider.onRequested(event());

        // OPERATOR_ONLY identities resolve to PUSH; FULL approves those too.
        when(risks.resolve(TOOL)).thenReturn(RiskTier.PUSH);
        decider.onRequested(event());

        // An unknown tier is still a tool operation FULL may approve.
        when(risks.knows(TOOL)).thenReturn(false);
        decider.onRequested(event());

        verify(permissions, org.mockito.Mockito.times(3))
                .decideAsPolicy(eq(APPROVAL_ID), eq(PermissionChoice.ALLOW_ONCE), eq(FULL_MARKER));
    }

    @Test
    void clarificationIsNeverAutoAnswered() {
        Approval clarification = Approval.builder()
                .id(APPROVAL_ID)
                .runId(RUN_ID)
                .status(ApprovalStatus.PENDING)
                .source(ApprovalSource.CLARIFICATION)
                .askType(Approval.AskType.APPROVAL)
                .toolName(TOOL)
                .build();
        approvalStore.put(APPROVAL_ID, clarification);

        decider.onRequested(event());

        verify(permissions, never()).decideAsPolicy(any(), any(), any());
        assertThat(approvalGate.settledReasons).isEmpty();
        assertThat(clarification.getStatus()).isEqualTo(ApprovalStatus.PENDING);
    }

    /**
     * I1: the policy owns tool-call permissions only. A {@code SPEC_REVIEW} approval has
     * {@code askType=APPROVAL} and {@code source=LEGACY_GATE} by default, so without an explicit
     * {@code approvalType == TOOL_CALL} guard a FULL run would silently approve a human spec
     * review. The other human checkpoints ({@code QUESTION}, {@code REVIEW_REQUEST},
     * {@code FINAL_REVIEW}) must never be auto-answered either.
     */
    @Test
    void humanCheckpointKindsAreNeverAutoAnswered() {
        // If the guard were missing, FULL would settle every fixture below.
        lenient().when(runs.findById(RUN_ID)).thenReturn(Optional.of(run(ApprovalMode.FULL)));
        lenient().when(risks.knows(TOOL)).thenReturn(true);
        lenient().when(risks.resolve(TOOL)).thenReturn(RiskTier.DESTRUCTIVE);

        assertNeverAutoAnswered(Approval.builder()
                .id(APPROVAL_ID).runId(RUN_ID).status(ApprovalStatus.PENDING)
                .approvalType(Approval.ApprovalType.SPEC_REVIEW)
                .source(ApprovalSource.LEGACY_GATE)
                .askType(Approval.AskType.APPROVAL)
                .toolName(TOOL).build());
        assertNeverAutoAnswered(Approval.builder()
                .id(APPROVAL_ID).runId(RUN_ID).status(ApprovalStatus.PENDING)
                .approvalType(Approval.ApprovalType.TOOL_CALL)
                .source(ApprovalSource.LEGACY_GATE)
                .askType(Approval.AskType.QUESTION)
                .toolName(TOOL).build());
        assertNeverAutoAnswered(Approval.builder()
                .id(APPROVAL_ID).runId(RUN_ID).status(ApprovalStatus.PENDING)
                .approvalType(Approval.ApprovalType.TOOL_CALL)
                .source(ApprovalSource.LEGACY_GATE)
                .askType(Approval.AskType.REVIEW_REQUEST)
                .toolName(TOOL).build());
        assertNeverAutoAnswered(Approval.builder()
                .id(APPROVAL_ID).runId(RUN_ID).status(ApprovalStatus.PENDING)
                .approvalType(Approval.ApprovalType.TOOL_CALL)
                .source(ApprovalSource.LEGACY_GATE)
                .askType(Approval.AskType.FINAL_REVIEW)
                .toolName(TOOL).build());

        verify(permissions, never()).decideAsPolicy(any(), any(), any());
        assertThat(approvalGate.settledReasons).isEmpty();
    }

    @Test
    void alreadySettledIsNoOp() {
        Approval settled = Approval.builder()
                .id(APPROVAL_ID)
                .runId(RUN_ID)
                .status(ApprovalStatus.APPROVED)
                .source(ApprovalSource.ACP_PERMISSION)
                .askType(Approval.AskType.APPROVAL)
                .toolName(TOOL)
                .build();
        approvalStore.put(APPROVAL_ID, settled);

        decider.onRequested(event());

        verify(permissions, never()).decideAsPolicy(any(), any(), any());
    }

    @Test
    void settleFailureLeavesPending() {
        Approval approval = pending(ApprovalSource.ACP_PERMISSION);
        when(approvals.findById(APPROVAL_ID)).thenReturn(Optional.of(approval));
        when(runs.findById(RUN_ID)).thenReturn(Optional.of(run(ApprovalMode.AUTO)));
        when(risks.knows(TOOL)).thenReturn(true);
        when(risks.resolve(TOOL)).thenReturn(RiskTier.WRITE_LOCAL);
        when(permissions.decideAsPolicy(any(), any(), any()))
                .thenThrow(new IllegalStateException("settle failed"));

        assertThatCode(() -> decider.onRequested(event())).doesNotThrowAnyException();
        assertThat(approval.getStatus()).isEqualTo(ApprovalStatus.PENDING);
    }

    @Test
    void settleFailureOnTheLegacyPathLeavesPending() {
        Approval approval = pending(ApprovalSource.LEGACY_GATE);
        when(approvals.findById(APPROVAL_ID)).thenReturn(Optional.of(approval));
        when(runs.findById(RUN_ID)).thenReturn(Optional.of(run(ApprovalMode.FULL)));
        when(risks.knows(TOOL)).thenReturn(true);
        when(risks.resolve(TOOL)).thenReturn(RiskTier.DESTRUCTIVE);
        approvalGate.fail = true;

        assertThatCode(() -> decider.onRequested(event())).doesNotThrowAnyException();
        assertThat(approval.getStatus()).isEqualTo(ApprovalStatus.PENDING);
    }

    @Test
    void reasonCarriesPolicyMarker() {
        Approval approval = pending(ApprovalSource.ACP_PERMISSION);
        when(approvals.findById(APPROVAL_ID)).thenReturn(Optional.of(approval));
        when(runs.findById(RUN_ID)).thenReturn(Optional.of(run(ApprovalMode.AUTO)));
        when(risks.knows(TOOL)).thenReturn(true);
        when(risks.resolve(TOOL)).thenReturn(RiskTier.READ);

        decider.onRequested(event());

        ArgumentCaptor<String> reason = ArgumentCaptor.forClass(String.class);
        verify(permissions).decideAsPolicy(eq(APPROVAL_ID), eq(PermissionChoice.ALLOW_ONCE), reason.capture());
        assertThat(reason.getValue()).isEqualTo(AUTO_MARKER);
    }

    @Test
    void legacyGatedAskSettlesThroughTheGate() {
        Approval approval = pending(ApprovalSource.LEGACY_GATE);
        when(approvals.findById(APPROVAL_ID)).thenReturn(Optional.of(approval));
        when(runs.findById(RUN_ID)).thenReturn(Optional.of(run(ApprovalMode.FULL)));
        when(risks.knows(TOOL)).thenReturn(true);
        when(risks.resolve(TOOL)).thenReturn(RiskTier.DESTRUCTIVE);

        decider.onRequested(event());

        verify(permissions, never()).decideAsPolicy(any(), any(), any());
        assertThat(approvalGate.settledReasons).containsExactly(FULL_MARKER);
        assertThat(approval.getStatus()).isEqualTo(ApprovalStatus.APPROVED);
    }

    @Test
    void policySettlementDoesNotCreateAPendingNotification() {
        Approval approval = pending(ApprovalSource.LEGACY_GATE);
        when(approvals.findById(APPROVAL_ID)).thenReturn(Optional.of(approval));
        when(runs.findById(RUN_ID)).thenReturn(Optional.of(run(ApprovalMode.AUTO)));
        when(risks.knows(TOOL)).thenReturn(true);
        when(risks.resolve(TOOL)).thenReturn(RiskTier.WRITE_LOCAL);

        // The register-time notification listener opened an unread "approval requested" entry.
        publisher.publishEvent(new ApprovalRequestedEvent(this, APPROVAL_ID, RUN_ID, null));
        assertThat(unreadNotifications).containsExactly(APPROVAL_ID);

        decider.onRequested(event());

        // The settle flips the row out of PENDING (so it is absent from countPendingDecisions)
        // and publishes ApprovalDecidedEvent, which the real listener consumes to mark the
        // request read: no pending decision and no unread notification remain.
        assertThat(approval.getStatus()).isEqualTo(ApprovalStatus.APPROVED);
        assertThat(unreadNotifications).isEmpty();
        assertThat(approvals.countPendingDecisions()).isZero();
        assertThat(published).anyMatch(ApprovalDecidedEvent.class::isInstance);
    }

    @Test
    void readerDefaultsToAskForNullAndMissingRun() {
        when(runs.findById(any(UUID.class))).thenReturn(Optional.empty());
        RunApprovalModeReaderImpl reader = new RunApprovalModeReaderImpl(runs);

        assertThat(reader.modeOf(null)).isEqualTo(ApprovalMode.ASK);
        assertThat(reader.modeOf(UUID.randomUUID())).isEqualTo(ApprovalMode.ASK);

        Run legacy = Run.builder().id(RUN_ID).agentId(UUID.randomUUID())
                .status(RunStatus.PENDING).approvalMode(null).build();
        when(runs.findById(RUN_ID)).thenReturn(Optional.of(legacy));
        assertThat(reader.modeOf(RUN_ID)).isEqualTo(ApprovalMode.ASK);
    }

    // ------------------------------------------------------------------
    // fixtures
    // ------------------------------------------------------------------

    private void assertNeverAutoAnswered(Approval approval) {
        approvalStore.put(APPROVAL_ID, approval);
        decider.onRequested(event());
        assertThat(approval.getStatus()).isEqualTo(ApprovalStatus.PENDING);
    }

    private Approval pending(ApprovalSource source) {
        Approval approval = Approval.builder()
                .id(APPROVAL_ID)
                .runId(RUN_ID)
                .status(ApprovalStatus.PENDING)
                .source(source)
                .askType(Approval.AskType.APPROVAL)
                .toolName(TOOL)
                .build();
        approvalStore.put(APPROVAL_ID, approval);
        return approval;
    }

    private static Run run(ApprovalMode mode) {
        return Run.builder()
                .id(RUN_ID)
                .agentId(UUID.randomUUID())
                .status(RunStatus.RUNNING)
                .approvalMode(mode)
                .build();
    }

    private ApprovalRequestedEvent event() {
        return new ApprovalRequestedEvent(this, APPROVAL_ID, RUN_ID, null);
    }

    /** The real gate's settle path, with a switch that can refuse it (failure-path cover). */
    private static final class FakeApprovalGate extends ApprovalGate {
        private final List<String> settledReasons = new ArrayList<>();
        private boolean fail;

        private FakeApprovalGate(ApprovalRepository approvals, ToolCallRepository toolCalls,
                                 ApplicationEventPublisher events) {
            super(approvals, toolCalls, events);
        }

        @Override
        public boolean decideApprovalAsPolicy(UUID approvalId, boolean approved, String reason) {
            if (fail) {
                throw new IllegalStateException("legacy gate settle failed");
            }
            boolean settled = super.decideApprovalAsPolicy(approvalId, approved, reason);
            if (settled) {
                settledReasons.add(reason);
            }
            return settled;
        }
    }
}
