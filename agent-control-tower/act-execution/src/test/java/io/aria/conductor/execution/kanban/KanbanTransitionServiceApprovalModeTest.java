package io.aria.conductor.execution.kanban;

import io.aria.conductor.agent.dto.CreateRunRequest;
import io.aria.conductor.agent.dto.RunResponse;
import io.aria.conductor.agent.eligibility.AgentPickupEligibility;
import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.agent.service.RunService;
import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.execution.repository.ApprovalRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.context.ApplicationEventPublisher;

import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The pickup dispatch must carry the card's recorded approval mode onto the run it
 * creates: the card is the operator's declaration surface, and the run it spawns
 * executes with exactly that authority (never a silent fall back to ask).
 */
class KanbanTransitionServiceApprovalModeTest {

    private static final UUID RUN_ID = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID AGENT_ID = UUID.fromString("22222222-2222-2222-2222-222222222222");

    private KanbanRepository kanbanRepository;
    private KanbanService kanbanService;
    private RunService runService;
    private RunRepository runRepository;
    private KanbanTransitionService service;

    @BeforeEach
    void setUp() {
        kanbanRepository = mock(KanbanRepository.class);
        kanbanService = mock(KanbanService.class);
        runService = mock(RunService.class);
        runRepository = mock(RunRepository.class);
        AgentRepository agentRepository = mock(AgentRepository.class);
        AgentPickerService agentPicker = mock(AgentPickerService.class);
        ApprovalRepository approvalRepository = mock(ApprovalRepository.class);
        ApplicationEventPublisher eventPublisher = mock(ApplicationEventPublisher.class);
        DeferredRunStop deferredRunStop = new DeferredRunStop(runService, runRepository, Runnable::run);
        service = new KanbanTransitionService(kanbanRepository, kanbanService, runService,
                runRepository, agentRepository, agentPicker, new AgentPickupEligibility(),
                approvalRepository, eventPublisher, deferredRunStop);

        when(agentRepository.findById(any(UUID.class)))
                .thenAnswer(inv -> Optional.of(Agent.builder().id(inv.getArgument(0))
                        .name("BA Agent").healthStatus(HealthStatus.HEALTHY)
                        .executionMode(io.aria.conductor.common.runtime.ExecutionMode.SANDBOX)
                        .orcaAgentId("orca-agent").build()));
        when(kanbanRepository.save(any())).thenAnswer(inv -> inv.getArgument(0));
        when(kanbanService.transition(any(), any())).thenAnswer(inv -> {
            KanbanItem item = kanbanRepository.findById(inv.getArgument(0)).orElseThrow();
            item.setStatus(inv.getArgument(1));
            return item;
        });
        when(runService.createRun(any(CreateRunRequest.class)))
                .thenReturn(RunResponse.builder().id(RUN_ID).build());
    }

    private KanbanItem card(ApprovalMode mode) {
        KanbanItem item = KanbanItem.builder().id("c1").title("add CSV export")
                .status(KanbanStatus.TODO).priority(KanbanPriority.MEDIUM)
                .linkedAgentId(AGENT_ID.toString())
                .approvalMode(mode)
                .build();
        when(kanbanRepository.findById("c1")).thenReturn(Optional.of(item));
        return item;
    }

    @Test
    void pickupDispatchesTheCardsApprovalMode() {
        card(ApprovalMode.FULL);

        service.transition("c1", TransitionRequest.builder()
                .status(KanbanStatus.IN_PROGRESS).build());

        ArgumentCaptor<CreateRunRequest> runCaptor = ArgumentCaptor.forClass(CreateRunRequest.class);
        verify(runService).createRun(runCaptor.capture());
        assertThat(runCaptor.getValue().getApprovalMode()).isEqualTo(ApprovalMode.FULL);
    }

    @Test
    void pickupDispatchesAuto() {
        card(ApprovalMode.AUTO);

        service.transition("c1", TransitionRequest.builder()
                .status(KanbanStatus.IN_PROGRESS).build());

        ArgumentCaptor<CreateRunRequest> runCaptor = ArgumentCaptor.forClass(CreateRunRequest.class);
        verify(runService).createRun(runCaptor.capture());
        assertThat(runCaptor.getValue().getApprovalMode()).isEqualTo(ApprovalMode.AUTO);
    }

    @Test
    void pickupOfAModeLessCardDispatchesNoDeclaration() {
        // A legacy/API card stores null; the request must stay null so RunService's
        // ASK default is the one place the absence becomes a mode.
        card(null);

        service.transition("c1", TransitionRequest.builder()
                .status(KanbanStatus.IN_PROGRESS).build());

        ArgumentCaptor<CreateRunRequest> runCaptor = ArgumentCaptor.forClass(CreateRunRequest.class);
        verify(runService).createRun(runCaptor.capture());
        assertThat(runCaptor.getValue().getApprovalMode()).isNull();
    }
}
