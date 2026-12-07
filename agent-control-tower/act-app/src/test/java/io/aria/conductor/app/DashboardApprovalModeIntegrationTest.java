package io.aria.conductor.app;

import io.aria.conductor.agent.dto.CreateRunRequest;
import io.aria.conductor.agent.dto.RunResponse;
import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.agent.service.RunService;
import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.model.AgentType;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.execution.approval.ApprovalQueryService;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.execution.adk.opencode.OpenCodeProperties;
import io.aria.conductor.execution.kanban.KanbanItem;
import io.aria.conductor.execution.kanban.KanbanPriority;
import io.aria.conductor.execution.kanban.KanbanRepository;
import io.aria.conductor.execution.kanban.KanbanStatus;
import io.aria.conductor.execution.kanban.KanbanTransitionService;
import io.aria.conductor.execution.kanban.TransitionRequest;
import io.aria.conductor.execution.runtime.CoreResult;
import io.aria.conductor.execution.runtime.CoreRunLauncher;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.TestPropertySource;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;

import static io.aria.conductor.test.TestDataBuilder.anApproval;
import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * End-to-end acceptance of the dashboard approval-mode contract over the real
 * Spring/H2 slice (Flyway schema + production services + repositories):
 * <ul>
 *   <li>an undeclared mode is persisted and reported as {@link ApprovalMode#ASK}
 *       (the pre-UI default, so legacy/API callers keep asking);</li>
 *   <li>a dispatched child inherits the parent run's recorded mode instead of
 *       choosing its own authority;</li>
 *   <li>a Kanban card's mode is the mode of the run its dispatch creates.</li>
 * </ul>
 *
 * <p>Hermetic execution, following {@code KanbanPickupIntegrationTest}: only the
 * production {@link CoreRunLauncher} is mocked, so each run's asynchronous
 * attempt is answered by the stub instead of a real core. Every test awaits its
 * runs reaching a terminal state before returning; the terminal write can only
 * follow the stub's return, so no engine thread outlives the method that created
 * it (Mockito resets the mock between methods), and the stub is verified to have
 * carried each run rather than leaving the dispatch unobserved.
 *
 * <p>The sandbox endpoint is also pinned to {@value #PINNED_SANDBOX_URL} via
 * {@link TestPropertySource}. The shared test profile ships
 * {@code http://localhost:18080}, which is a live backend on a developer host;
 * the pin -- re-asserted in {@link BeforeEach} -- is what keeps this class off
 * that stack even if some future path bypasses the mocked launcher. The
 * assertions read the authority recorded at creation. The policy settle path
 * (needs a real tool call) and the live stack are covered outside this tier and
 * are not claimed here.
 */
@DirtiesContext(classMode = DirtiesContext.ClassMode.AFTER_CLASS)
@TestPropertySource(properties = "opencode.sandbox-server-url=" + DashboardApprovalModeIntegrationTest.PINNED_SANDBOX_URL)
class DashboardApprovalModeIntegrationTest extends BaseH2IntegrationTest {

    /** A port nothing listens on; never the live 18080 the shared test profile names. */
    static final String PINNED_SANDBOX_URL = "http://127.0.0.1:1";

    @Autowired RunService runService;
    @Autowired KanbanTransitionService kanbanTransitionService;
    @Autowired AgentRepository agentRepository;
    @Autowired RunRepository runRepository;
    @Autowired KanbanRepository kanbanRepository;
    @Autowired ApprovalRepository approvalRepository;
    @Autowired ApprovalQueryService approvalQueryService;
    @Autowired OpenCodeProperties openCodeProperties;

    @MockBean CoreRunLauncher coreRunLauncher;

    @BeforeEach
    void isolateCoreExecution() {
        // The pin is part of the hermeticity contract: the shared profile names a
        // live 18080 on a developer host, so this assertion fails the class if the
        // pin is dropped, before any test can inherit the live endpoint.
        assertThat(openCodeProperties.getSandboxServerUrl())
                .as("this class must never reach the live sandbox endpoint from the shared test profile")
                .isEqualTo(PINNED_SANDBOX_URL);
        when(coreRunLauncher.owns(any())).thenReturn(true);
        when(coreRunLauncher.execute(any(), any(), any()))
                .thenAnswer(invocation -> new CoreResult("sess-approval-mode", "done", null, false));
    }

    @Test
    void childRunInheritsTheParentsFullMode() {
        Agent agent = saveHealthyAgent("mode-full-");
        RunResponse parent = runService.createRun(CreateRunRequest.builder()
                .agentId(agent.getId())
                .promptSeed("parent turn")
                .approvalMode(ApprovalMode.FULL)
                .build());
        assertThat(parent.getApprovalMode()).isEqualTo(ApprovalMode.FULL);

        // The child declares no mode: the parent's authority is inherited, not defaulted.
        RunResponse child = runService.createRun(CreateRunRequest.builder()
                .agentId(agent.getId())
                .promptSeed("dispatched child turn")
                .dispatchedByRunId(parent.getId())
                .build());

        assertThat(child.getApprovalMode()).isEqualTo(ApprovalMode.FULL);
        Run childRow = runRepository.findById(child.getId()).orElseThrow();
        assertThat(childRow.getDispatchedByRunId()).isEqualTo(parent.getId());
        assertThat(childRow.getApprovalMode()).isEqualTo(ApprovalMode.FULL);

        awaitStubbedAttemptsFinished(parent.getId(), child.getId());
    }

    @Test
    void directRunWithoutDeclaredModeIsAsk() {
        Agent agent = saveHealthyAgent("mode-ask-");

        RunResponse run = runService.createRun(CreateRunRequest.builder()
                .agentId(agent.getId())
                .promptSeed("api-created turn without a mode")
                .build());

        assertThat(run.getApprovalMode()).isEqualTo(ApprovalMode.ASK);
        assertThat(runRepository.findById(run.getId()).orElseThrow().getApprovalMode())
                .isEqualTo(ApprovalMode.ASK);

        awaitStubbedAttemptsFinished(run.getId());
    }

    @Test
    void kanbanCardAutoModeReachesTheDispatchedRun() {
        Agent agent = saveHealthyAgent("mode-card-");
        KanbanItem card = kanbanRepository.save(KanbanItem.builder()
                .title("auto-mode dispatch")
                .description("a card that grants AUTO to the run it starts")
                .status(KanbanStatus.TODO)
                .priority(KanbanPriority.MEDIUM)
                .linkedAgentId(agent.getId().toString())
                .approvalMode(ApprovalMode.AUTO)
                .build());

        KanbanItem dispatched = kanbanTransitionService.transition(card.getId(),
                TransitionRequest.builder().status(KanbanStatus.IN_PROGRESS).build());

        assertThat(dispatched.getStatus()).isEqualTo(KanbanStatus.IN_PROGRESS);
        assertThat(dispatched.getLinkedRunId()).isNotBlank();
        UUID runId = UUID.fromString(dispatched.getLinkedRunId());
        assertThat(runRepository.findById(runId).orElseThrow().getApprovalMode())
                .isEqualTo(ApprovalMode.AUTO);
        assertThat(runService.getRun(runId).getApprovalMode()).isEqualTo(ApprovalMode.AUTO);

        awaitStubbedAttemptsFinished(runId);
    }

    @Test
    void policySettledApprovalIsReadableByRunWithoutAKanbanLink() {
        Agent agent = saveHealthyAgent("mode-policy-label-");
        RunResponse run = runService.createRun(CreateRunRequest.builder()
                .agentId(agent.getId())
                .promptSeed("policy settle before the review-card mirror")
                .approvalMode(ApprovalMode.FULL)
                .build());
        String marker = "auto-approved by approvalMode=FULL (policy=dashboard.approval-mode) tool=bash";
        Approval settled = anApproval()
                .withRunId(run.getId())
                .withStatus(ApprovalStatus.APPROVED)
                .withReason(marker)
                .build();
        settled.setKanbanItemId(null);
        approvalRepository.save(settled);

        assertThat(approvalQueryService.listByRun(run.getId()))
                .as("the card drawer reads a policy-settled ask by run when the mirror never linked a card")
                .anySatisfy(detail -> {
                    assertThat(detail.id()).isEqualTo(settled.getId());
                    assertThat(detail.kanbanItemId()).isNull();
                    assertThat(detail.reason()).isEqualTo(marker);
                });

        awaitStubbedAttemptsFinished(run.getId());
    }

    /**
     * Waits until every named run reached a terminal state, then pins that the
     * mocked launcher -- not a real core -- carried each run. The terminal write
     * happens after {@code execute} returns, so this also proves the async
     * attempt finished inside the test method, before Mockito resets the mock.
     */
    private void awaitStubbedAttemptsFinished(UUID... runIds) {
        await().atMost(Duration.ofSeconds(20)).untilAsserted(() -> {
            for (UUID runId : runIds) {
                assertThat(runRepository.findById(runId).orElseThrow().getStatus())
                        .as("run %s must finish inside this method", runId)
                        .isIn(RunStatus.COMPLETED, RunStatus.FAILED,
                                RunStatus.CANCELLED, RunStatus.ABORTED);
            }
        });
        for (UUID runId : runIds) {
            verify(coreRunLauncher, atLeastOnce())
                    .execute(argThat(run -> runId.equals(run.getId())), any(), any());
        }
    }

    private Agent saveHealthyAgent(String namePrefix) {
        return agentRepository.save(Agent.builder()
                .id(UUID.randomUUID())
                .name(namePrefix + UUID.randomUUID())
                .description("dashboard approval mode integration test")
                .agentType(AgentType.ADK)
                .role("tester")
                .model("gpt-4o-mini")
                .provider("openai")
                .config("{}")
                .healthStatus(HealthStatus.HEALTHY)
                .createdAt(Instant.now())
                .build());
    }
}
