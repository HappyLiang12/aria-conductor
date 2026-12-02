package io.aria.conductor.agent.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.agent.dto.CreateWorkflowRequest;
import io.aria.conductor.agent.dto.RunResponse;
import io.aria.conductor.agent.dto.WorkflowResponse;
import io.aria.conductor.agent.repository.WorkflowChainRepository;
import io.aria.conductor.common.model.WorkflowChain;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationEventPublisher;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.atLeast;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class WorkflowServiceTest {

    @Mock
    WorkflowChainRepository workflowChainRepository;

    @Mock
    RunService runService;

    @Mock
    ApplicationEventPublisher eventPublisher;

    private final ObjectMapper objectMapper = new ObjectMapper();

    private WorkflowService workflowService;

    @BeforeEach
    void setUp() {
        workflowService = new WorkflowService(
                workflowChainRepository, runService, objectMapper, eventPublisher);
    }

    @Test
    void createAndStart_sanitizesNonAsciiName() {
        UUID agentId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();

        CreateWorkflowRequest request = CreateWorkflowRequest.builder()
                .name("QA\u2192Dev")
                .steps(List.of(
                        CreateWorkflowRequest.StepDef.builder()
                                .agentId(agentId)
                                .promptTemplate("Do something")
                                .maxIterations(3)
                                .build()
                ))
                .build();

        when(workflowChainRepository.save(any())).thenAnswer(inv -> {
            WorkflowChain chain = inv.getArgument(0);
            if (chain.getId() == null) chain.setId(UUID.randomUUID());
            if (chain.getCreatedAt() == null) chain.setCreatedAt(Instant.now());
            return chain;
        });
        when(runService.createRun(any())).thenReturn(RunResponse.builder()
                .id(runId).agentId(agentId).build());

        WorkflowResponse response = workflowService.createAndStart(request);

        assertThat(response.getName()).isEqualTo("QA-Dev");
        assertThat(response.getName()).matches("[\\x20-\\x7E]*");

        ArgumentCaptor<WorkflowChain> captor = ArgumentCaptor.forClass(WorkflowChain.class);
        verify(workflowChainRepository, atLeast(1)).save(captor.capture());
        assertThat(captor.getAllValues().get(0).getName()).isEqualTo("QA-Dev");
    }

    /** A chain created without opting in carries no post-run human gate. */
    @Test
    void createAndStart_defaultsFinalReviewOff() {
        WorkflowChain saved = createAndCaptureChain(false);

        assertThat(saved.isFinalReview()).isFalse();
    }

    /** Opt-in: the flag the caller set is what the chain persists and reports back. */
    @Test
    void createAndStart_persistsOptInFinalReview() {
        WorkflowChain saved = createAndCaptureChain(true);

        assertThat(saved.isFinalReview()).isTrue();
    }

    private WorkflowChain createAndCaptureChain(boolean finalReview) {
        UUID agentId = UUID.randomUUID();
        CreateWorkflowRequest request = CreateWorkflowRequest.builder()
                .name("final-review-chain")
                .finalReview(finalReview)
                .steps(List.of(CreateWorkflowRequest.StepDef.builder()
                        .agentId(agentId)
                        .promptTemplate("Do something")
                        .maxIterations(3)
                        .build()))
                .allowSddSteps(true)
                .build();

        when(workflowChainRepository.save(any())).thenAnswer(inv -> {
            WorkflowChain chain = inv.getArgument(0);
            if (chain.getId() == null) chain.setId(UUID.randomUUID());
            if (chain.getCreatedAt() == null) chain.setCreatedAt(Instant.now());
            return chain;
        });
        when(runService.createRun(any())).thenReturn(RunResponse.builder()
                .id(UUID.randomUUID()).agentId(agentId).build());

        WorkflowResponse response = workflowService.createAndStart(request);
        assertThat(response.isFinalReview()).isEqualTo(finalReview);

        ArgumentCaptor<WorkflowChain> captor = ArgumentCaptor.forClass(WorkflowChain.class);
        verify(workflowChainRepository, atLeast(1)).save(captor.capture());
        return captor.getAllValues().get(0);
    }
}
