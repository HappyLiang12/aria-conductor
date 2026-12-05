package io.aria.conductor.app;

import io.aria.conductor.agent.dto.CreateRunRequest;
import io.aria.conductor.agent.dto.RunResponse;
import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.agent.service.RunService;
import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.model.AgentType;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.execution.kanban.KanbanItem;
import io.aria.conductor.execution.kanban.KanbanPriority;
import io.aria.conductor.execution.kanban.KanbanRepository;
import io.aria.conductor.execution.kanban.KanbanStatus;
import io.aria.conductor.execution.kanban.KanbanTransitionService;
import io.aria.conductor.execution.kanban.TransitionRequest;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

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
 * <p>No core is mocked: the test profile points the sandbox core at a closed
 * port, so each attempt fails fast like every other act-app integration test.
 * The assertions read the authority recorded at creation, which the attempt's
 * outcome cannot change. The policy settle path (needs a real tool call) and
 * the live stack are covered outside this tier and are not claimed here.
 */
class DashboardApprovalModeIntegrationTest extends BaseH2IntegrationTest {

    @Autowired RunService runService;
    @Autowired KanbanTransitionService kanbanTransitionService;
    @Autowired AgentRepository agentRepository;
    @Autowired RunRepository runRepository;
    @Autowired KanbanRepository kanbanRepository;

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
