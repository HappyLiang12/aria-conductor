package io.aria.conductor.execution.housekeeping;

import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.agent.service.AgentService;
import io.aria.conductor.agent.service.RunService;
import io.aria.conductor.common.event.AuditLogEvent;
import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.model.AgentOrigin;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.execution.approval.ApprovalGate;
import io.aria.conductor.execution.housekeeping.HousekeepingModel.CategoryItem;
import io.aria.conductor.execution.housekeeping.HousekeepingModel.HousekeepingReceipt;
import io.aria.conductor.execution.housekeeping.HousekeepingModel.HousekeepingRequest;
import io.aria.conductor.execution.housekeeping.HousekeepingModel.Exclusions;
import io.aria.conductor.execution.kanban.KanbanItem;
import io.aria.conductor.execution.kanban.KanbanRepository;
import io.aria.conductor.execution.kanban.KanbanService;
import io.aria.conductor.execution.kanban.KanbanStatus;
import io.aria.conductor.execution.repository.AgentSessionRepository;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.execution.repository.PromptCallRepository;
import io.aria.conductor.execution.repository.SessionTrajectoryRepository;
import io.aria.conductor.execution.repository.ToolCallRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * Scheduled E2E-only sweep (test-data lifecycle, V84): the selectors are tested
 * directly (never by sleeping a scheduler), and the task is tested through its
 * property gate. Only expired E2E agents and PENDING REVIEW_REQUESTs tied to a
 * run of an expired E2E agent are ever touched -- USER data is never a target.
 */
@ExtendWith(MockitoExtension.class)
class TestDataSweepTest {

    @Mock RunRepository runRepository;
    @Mock KanbanRepository kanbanRepository;
    @Mock AgentRepository agentRepository;
    @Mock ApprovalRepository approvalRepository;
    @Mock SessionTrajectoryRepository trajectoryRepository;
    @Mock ToolCallRepository toolCallRepository;
    @Mock PromptCallRepository promptCallRepository;
    @Mock io.aria.conductor.common.repository.AcpPermissionRequestRepository acpPermissionRequestRepository;
    @Mock io.aria.conductor.execution.repository.RunExecutionBindingRepository runExecutionBindingRepository;
    @Mock AgentSessionRepository agentSessionRepository;
    @Mock io.aria.conductor.execution.context.ContextManifestRepository contextManifestRepository;
    @Mock KanbanService kanbanService;
    @Mock AgentService agentService;
    @Mock RunService runService;
    @Mock ApprovalGate approvalGate;
    @Mock ApplicationEventPublisher eventPublisher;
    @Mock TransactionTemplate transactionTemplate;

    HousekeepingService service;

    @BeforeEach
    void setUp() {
        service = new HousekeepingService(runRepository, kanbanRepository, agentRepository,
                approvalRepository, trajectoryRepository, toolCallRepository, promptCallRepository,
                acpPermissionRequestRepository, runExecutionBindingRepository, agentSessionRepository,
                contextManifestRepository,
                kanbanService, agentService, runService, approvalGate, eventPublisher, transactionTemplate);
        lenient().when(runRepository.findByStatusIn(anyList())).thenReturn(List.of());
        lenient().when(runRepository.findByStatus(any())).thenReturn(List.of());
        lenient().when(kanbanRepository.findByStatus(any())).thenReturn(List.of());
        lenient().when(agentRepository.findAll()).thenReturn(List.of());
        lenient().when(agentRepository.findByOrigin(AgentOrigin.E2E)).thenReturn(List.of());
        lenient().when(approvalRepository.findByStatus(any())).thenReturn(List.of());
    }

    private Agent e2eAgent(String name, Instant expiresAt) {
        return Agent.builder().id(UUID.randomUUID()).name(name).role("dev")
                .origin(AgentOrigin.E2E).expiresAt(expiresAt)
                .createdAt(Instant.now().minus(5, ChronoUnit.MINUTES))
                .healthStatus(HealthStatus.HEALTHY).build();
    }

    private Agent userAgent(String name) {
        return Agent.builder().id(UUID.randomUUID()).name(name).role("dev")
                .origin(AgentOrigin.USER)
                .healthStatus(HealthStatus.HEALTHY).build();
    }

    private Approval reviewRequest(Run run) {
        Approval approval = new Approval();
        approval.setId(UUID.randomUUID());
        approval.setRunId(run.getId());
        approval.setStatus(ApprovalStatus.PENDING);
        approval.setAskType(Approval.AskType.REVIEW_REQUEST);
        approval.setRequestedAt(Instant.now().minus(1, ChronoUnit.HOURS));
        return approval;
    }

    private Run runOf(Agent agent) {
        Run run = new Run();
        run.setId(UUID.randomUUID());
        run.setAgentId(agent.getId());
        run.setStatus(RunStatus.COMPLETED);
        run.setCreatedAt(Instant.now().minus(2, ChronoUnit.HOURS));
        return run;
    }

    // ---------------------------------------------------------------- selectors

    @Test
    void sweepTargetsOnlyExpiredE2eAgents() {
        Instant now = Instant.now();
        Agent expired = e2eAgent("e2e-expired", now.minus(1, ChronoUnit.MINUTES));
        Agent fresh = e2eAgent("e2e-fresh", now.plus(20, ChronoUnit.HOURS));
        Agent retired = e2eAgent("e2e-retired", now.minus(1, ChronoUnit.MINUTES));
        retired.setHealthStatus(HealthStatus.RETIRED);
        Agent user = userAgent("operator-agent");
        when(agentRepository.findByOrigin(AgentOrigin.E2E)).thenReturn(List.of(expired, fresh, retired));

        List<CategoryItem> targets = service.sweepAgentTargets(now);

        assertThat(targets).extracting(CategoryItem::id).containsExactly(expired.getId().toString());
        assertThat(targets).extracting(CategoryItem::id).doesNotContain(user.getId().toString());
    }

    @Test
    void sweepTargetsPendingReviewRequestsOfRunsOfExpiredE2eAgents() {
        Instant now = Instant.now();
        Agent expiredE2e = e2eAgent("e2e-expired", now.minus(1, ChronoUnit.MINUTES));
        Agent user = userAgent("operator-agent");
        Run e2eRun = runOf(expiredE2e);
        Run userRun = runOf(user);
        Approval e2eReview = reviewRequest(e2eRun);
        Approval userReview = reviewRequest(userRun);
        Approval e2eApproval = reviewRequest(e2eRun);
        e2eApproval.setAskType(Approval.AskType.APPROVAL); // not a post-run review card
        when(approvalRepository.findByStatus(ApprovalStatus.PENDING))
                .thenReturn(List.of(e2eReview, userReview, e2eApproval));
        when(runRepository.findById(e2eRun.getId())).thenReturn(Optional.of(e2eRun));
        when(runRepository.findById(userRun.getId())).thenReturn(Optional.of(userRun));
        when(agentRepository.findById(expiredE2e.getId())).thenReturn(Optional.of(expiredE2e));
        when(agentRepository.findById(user.getId())).thenReturn(Optional.of(user));

        List<CategoryItem> targets = service.sweepReviewRequestTargets(now);

        assertThat(targets).extracting(CategoryItem::id).containsExactly(e2eReview.getId().toString());
    }

    // ----------------------------------------------------------------- sweep run

    @Test
    void sweepRetiresExpiredE2eAgentsAndExpiresTheirReviewRequests() {
        Instant now = Instant.now();
        Agent expiredE2e = e2eAgent("e2e-expired", now.minus(1, ChronoUnit.MINUTES));
        Run e2eRun = runOf(expiredE2e);
        Approval review = reviewRequest(e2eRun);
        when(agentRepository.findByOrigin(AgentOrigin.E2E)).thenReturn(List.of(expiredE2e));
        when(approvalRepository.findByStatus(ApprovalStatus.PENDING)).thenReturn(List.of(review));
        when(runRepository.findById(e2eRun.getId())).thenReturn(Optional.of(e2eRun));
        when(agentRepository.findById(expiredE2e.getId())).thenReturn(Optional.of(expiredE2e));

        HousekeepingReceipt receipt = service.sweepExpiredTestData();

        assertThat(receipt.categories()).extracting("key")
                .containsExactly("test-agents", "test-approvals");
        assertThat(receipt.categories()).extracting("cleared").containsExactly(1, 1);
        verify(agentService).retireAgent(expiredE2e.getId());
        verify(approvalGate).decideApproval(eq(review.getId()), eq(false), contains("test-data"));
        verify(eventPublisher).publishEvent(argThat(event -> event instanceof AuditLogEvent audit
                && "HOUSEKEEPING_EXECUTED".equals(audit.getEventType())));
    }

    @Test
    void sweepSkipsWhileAnExecuteIsInFlight() throws Exception {
        KanbanItem item = new KanbanItem();
        item.setId("k-slow");
        item.setStatus(KanbanStatus.DONE);
        when(kanbanRepository.findByStatus(KanbanStatus.DONE)).thenReturn(List.of(item));
        CountDownLatch inFlight = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        org.mockito.Mockito.doAnswer(inv -> {
            inFlight.countDown();
            release.await(5, TimeUnit.SECONDS);
            return null;
        }).when(kanbanService).delete("k-slow");

        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            pool.submit(() -> service.execute(
                    new HousekeepingRequest(List.of("kanban"), false, Exclusions.empty(), true)));
            assertThat(inFlight.await(5, TimeUnit.SECONDS)).isTrue();

            assertThat(service.sweepExpiredTestData()).isNull();
            verify(agentService, never()).retireAgent(any());
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
    }

    // -------------------------------------------------------------------- task

    @Test
    void scheduledTaskDoesNothingWhileDisabled_andSweepsWhenEnabled() {
        HousekeepingService housekeeping = mock(HousekeepingService.class);
        TestDataSweepTask task = new TestDataSweepTask(housekeeping);

        ReflectionTestUtils.setField(task, "enabled", Boolean.FALSE);
        task.sweep();
        verifyNoInteractions(housekeeping);

        ReflectionTestUtils.setField(task, "enabled", Boolean.TRUE);
        task.sweep();
        verify(housekeeping).sweepExpiredTestData();
    }
}
