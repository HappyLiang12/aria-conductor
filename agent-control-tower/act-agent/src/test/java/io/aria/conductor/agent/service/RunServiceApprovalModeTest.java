package io.aria.conductor.agent.service;

import io.aria.conductor.agent.dto.CreateRunRequest;
import io.aria.conductor.agent.dto.RunResponse;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.test.TestDataBuilder;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;

import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The run-level approval mode contract: a run that declares no mode is
 * {@link ApprovalMode#ASK}, a dispatched child inherits its parent's mode instead
 * of choosing its own, and a child whose declaration conflicts with the inherited
 * mode is refused as a bad request (the run is never persisted).
 */
@ExtendWith(MockitoExtension.class)
class RunServiceApprovalModeTest {

    private static final UUID AGENT_ID = UUID.fromString("22222222-2222-2222-2222-222222222222");
    private static final UUID PARENT_ID = UUID.fromString("33333333-3333-3333-3333-333333333333");

    @Mock RunRepository runRepository;
    @Mock AgentService agentService;
    @Mock ApplicationEventPublisher eventPublisher;

    private RunService service;

    @BeforeEach
    void setUp() {
        service = new RunService(runRepository, agentService, eventPublisher);
        Agent agent = TestDataBuilder.anAgent().withId(AGENT_ID)
                .withHealthStatus(HealthStatus.HEALTHY).build();
        when(agentService.findAgentOrThrow(AGENT_ID)).thenReturn(agent);
    }

    private void stubSaveReturnsArgument() {
        when(runRepository.save(any(Run.class))).thenAnswer(inv -> inv.getArgument(0));
    }

    @Test
    void absentModeIsAsk() {
        stubSaveReturnsArgument();

        RunResponse response = service.createRun(CreateRunRequest.builder()
                .agentId(AGENT_ID).promptSeed("p").build());

        assertThat(response.getApprovalMode()).isEqualTo(ApprovalMode.ASK);
        ArgumentCaptor<Run> saved = ArgumentCaptor.forClass(Run.class);
        verify(runRepository).save(saved.capture());
        assertThat(saved.getValue().getApprovalMode()).isEqualTo(ApprovalMode.ASK);
    }

    @Test
    void declaredModeIsStoredAndReported() {
        stubSaveReturnsArgument();

        RunResponse response = service.createRun(CreateRunRequest.builder()
                .agentId(AGENT_ID).promptSeed("p").approvalMode(ApprovalMode.FULL).build());

        assertThat(response.getApprovalMode()).isEqualTo(ApprovalMode.FULL);
        ArgumentCaptor<Run> saved = ArgumentCaptor.forClass(Run.class);
        verify(runRepository).save(saved.capture());
        assertThat(saved.getValue().getApprovalMode()).isEqualTo(ApprovalMode.FULL);
    }

    @Test
    void childInheritsParentMode() {
        stubSaveReturnsArgument();
        Run parent = Run.builder().id(PARENT_ID).agentId(AGENT_ID)
                .status(RunStatus.RUNNING).approvalMode(ApprovalMode.FULL).build();
        when(runRepository.findById(PARENT_ID)).thenReturn(Optional.of(parent));

        RunResponse response = service.createRun(CreateRunRequest.builder()
                .agentId(AGENT_ID).promptSeed("child").dispatchedByRunId(PARENT_ID).build());

        assertThat(response.getApprovalMode()).isEqualTo(ApprovalMode.FULL);
        ArgumentCaptor<Run> saved = ArgumentCaptor.forClass(Run.class);
        verify(runRepository).save(saved.capture());
        assertThat(saved.getValue().getApprovalMode()).isEqualTo(ApprovalMode.FULL);
    }

    @Test
    void childRepeatingTheInheritedModeIsAccepted() {
        stubSaveReturnsArgument();
        Run parent = Run.builder().id(PARENT_ID).agentId(AGENT_ID)
                .status(RunStatus.RUNNING).approvalMode(ApprovalMode.AUTO).build();
        when(runRepository.findById(PARENT_ID)).thenReturn(Optional.of(parent));

        RunResponse response = service.createRun(CreateRunRequest.builder()
                .agentId(AGENT_ID).promptSeed("child").dispatchedByRunId(PARENT_ID)
                .approvalMode(ApprovalMode.AUTO).build());

        assertThat(response.getApprovalMode()).isEqualTo(ApprovalMode.AUTO);
    }

    @Test
    void childOfAModeLessParentIsAsk() {
        stubSaveReturnsArgument();
        Run parent = Run.builder().id(PARENT_ID).agentId(AGENT_ID)
                .status(RunStatus.RUNNING).build();
        when(runRepository.findById(PARENT_ID)).thenReturn(Optional.of(parent));

        RunResponse response = service.createRun(CreateRunRequest.builder()
                .agentId(AGENT_ID).promptSeed("child").dispatchedByRunId(PARENT_ID).build());

        assertThat(response.getApprovalMode()).isEqualTo(ApprovalMode.ASK);
    }

    @Test
    void childOfAMissingParentIsAsk() {
        stubSaveReturnsArgument();
        when(runRepository.findById(PARENT_ID)).thenReturn(Optional.empty());

        RunResponse response = service.createRun(CreateRunRequest.builder()
                .agentId(AGENT_ID).promptSeed("child").dispatchedByRunId(PARENT_ID).build());

        assertThat(response.getApprovalMode()).isEqualTo(ApprovalMode.ASK);
    }

    @Test
    void conflictingChildModeIsRejected() {
        Run parent = Run.builder().id(PARENT_ID).agentId(AGENT_ID)
                .status(RunStatus.RUNNING).approvalMode(ApprovalMode.AUTO).build();
        when(runRepository.findById(PARENT_ID)).thenReturn(Optional.of(parent));

        assertThatThrownBy(() -> service.createRun(CreateRunRequest.builder()
                .agentId(AGENT_ID).promptSeed("child").dispatchedByRunId(PARENT_ID)
                .approvalMode(ApprovalMode.FULL).build()))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("inherits");

        verify(runRepository, never()).save(any(Run.class));
    }
}
