package io.aria.conductor.execution.workflow.engine;

import io.aria.conductor.common.event.ApprovalDecidedEvent;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.WorkflowNodeRun;
import io.aria.conductor.common.model.WorkflowRun;
import io.aria.conductor.common.repository.WorkflowNodeRunRepository;
import io.aria.conductor.common.repository.WorkflowRunRepository;
import io.aria.conductor.execution.repository.ApprovalRepository;
import org.junit.jupiter.api.Test;

import java.util.Optional;
import java.util.UUID;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class DecisionLearningListenerTest {

    private final ApprovalRepository approvals = mock(ApprovalRepository.class);
    private final WorkflowNodeRunRepository nodeRuns = mock(WorkflowNodeRunRepository.class);
    private final WorkflowRunRepository runs = mock(WorkflowRunRepository.class);
    private final DecisionLessonService lessons = mock(DecisionLessonService.class);
    private final DecisionLearningListener listener =
            new DecisionLearningListener(approvals, nodeRuns, runs, lessons);

    @Test
    void aDeniedGateDecisionRecordsALessonInTheWorkflowDomain() {
        UUID approvalId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        givenDecision(approvalId, ApprovalStatus.DENIED, "Never deploy on Friday");
        givenWorkflow(approvalId, runId, "homelab-uat");

        listener.onApprovalDecided(new ApprovalDecidedEvent(this, approvalId, ApprovalStatus.DENIED));

        verify(lessons).recordFromDecision(approvalId, runId, "homelab-uat", "REJECTED",
                "Never deploy on Friday");
    }

    @Test
    void anApprovedGateWithACommentStillTeaches() {
        UUID approvalId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        givenDecision(approvalId, ApprovalStatus.APPROVED, "Approved, but skip the VLM re-check next time");
        givenWorkflow(approvalId, runId, "factory-3d-print");

        listener.onApprovalDecided(new ApprovalDecidedEvent(this, approvalId, ApprovalStatus.APPROVED));

        verify(lessons).recordFromDecision(approvalId, runId, "factory-3d-print", "APPROVED",
                "Approved, but skip the VLM re-check next time");
    }

    @Test
    void anApprovedDecisionWithoutACommentIsNotALesson() {
        UUID approvalId = UUID.randomUUID();
        givenDecision(approvalId, ApprovalStatus.APPROVED, null);

        listener.onApprovalDecided(new ApprovalDecidedEvent(this, approvalId, ApprovalStatus.APPROVED));

        verify(lessons, never()).recordFromDecision(any(), any(), anyString(), anyString(), any());
    }

    @Test
    void anExpiredGateIsNotALesson() {
        UUID approvalId = UUID.randomUUID();
        givenDecision(approvalId, ApprovalStatus.EXPIRED, "Resumed by operator");

        listener.onApprovalDecided(new ApprovalDecidedEvent(this, approvalId, ApprovalStatus.EXPIRED));

        verify(lessons, never()).recordFromDecision(any(), any(), anyString(), anyString(), any());
    }

    @Test
    void aDecisionOutsideAWorkflowLandsInTheGeneralDomain() {
        UUID approvalId = UUID.randomUUID();
        givenDecision(approvalId, ApprovalStatus.DENIED, "Do not delete production data");
        when(nodeRuns.findFirstByApprovalId(approvalId.toString())).thenReturn(Optional.empty());

        listener.onApprovalDecided(new ApprovalDecidedEvent(this, approvalId, ApprovalStatus.DENIED));

        verify(lessons).recordFromDecision(approvalId, null, DecisionLessonService.DOMAIN_GENERAL,
                "REJECTED", "Do not delete production data");
    }

    @Test
    void aLearningFailureNeverEscapesTheListener() {
        UUID approvalId = UUID.randomUUID();
        givenDecision(approvalId, ApprovalStatus.DENIED, "boom");
        givenWorkflow(approvalId, UUID.randomUUID(), "homelab-uat");
        when(lessons.recordFromDecision(any(), any(), anyString(), anyString(), any()))
                .thenThrow(new IllegalStateException("store down"));

        listener.onApprovalDecided(new ApprovalDecidedEvent(this, approvalId, ApprovalStatus.DENIED));
        // no exception: the decision path must never be poisoned by learning
    }

    @Test
    void anUnknownApprovalIsIgnored() {
        UUID approvalId = UUID.randomUUID();
        when(approvals.findById(approvalId)).thenReturn(Optional.empty());

        listener.onApprovalDecided(new ApprovalDecidedEvent(this, approvalId, ApprovalStatus.DENIED));

        verifyNoInteractions(nodeRuns, runs, lessons);
    }

    private void givenDecision(UUID approvalId, ApprovalStatus status, String reason) {
        when(approvals.findById(approvalId)).thenReturn(Optional.of(Approval.builder()
                .id(approvalId)
                .status(status)
                .reason(reason)
                .build()));
    }

    private void givenWorkflow(UUID approvalId, UUID runId, String slug) {
        when(nodeRuns.findFirstByApprovalId(approvalId.toString())).thenReturn(Optional.of(
                WorkflowNodeRun.builder()
                        .id(UUID.randomUUID().toString())
                        .workflowRunId(runId.toString())
                        .nodeId("qa_verify")
                        .kind("GATE")
                        .build()));
        when(runs.findById(runId.toString())).thenReturn(Optional.of(WorkflowRun.builder()
                .id(runId.toString())
                .definitionId("def-1")
                .definitionSlug(slug)
                .definitionVersion(1)
                .title("run")
                .status("WAITING_DECISION")
                .triggeredBy("USER")
                .build()));
    }
}
