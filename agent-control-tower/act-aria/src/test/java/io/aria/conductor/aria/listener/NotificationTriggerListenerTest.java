package io.aria.conductor.aria.listener;

import io.aria.conductor.aria.service.NotificationService;
import io.aria.conductor.common.event.*;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.RiskTier;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.execution.approval.RunApprovalModeReader;
import io.aria.conductor.execution.approval.RunApprovalPolicy;
import io.aria.conductor.execution.pipeline.ToolRiskResolver;
import io.aria.conductor.execution.repository.ApprovalRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.Optional;
import java.util.UUID;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class NotificationTriggerListenerTest {

    @Mock NotificationService notificationService;
    @Mock ApprovalRepository approvals;
    @Mock RunApprovalModeReader modes;
    @Mock ToolRiskResolver risks;
    NotificationTriggerListener listener;

    @BeforeEach
    void setUp() {
        listener = new NotificationTriggerListener(notificationService, approvals,
                new RunApprovalPolicy(modes, risks));
    }

    @Test
    void onRunCompleted_withCompletedStatus() {
        UUID runId = UUID.randomUUID();
        listener.onRunCompleted(new RunCompletedEvent(this, runId, UUID.randomUUID(), RunStatus.COMPLETED));
        verify(notificationService).create("run.completed", "Run completed successfully",
                "Run " + runId + " finished with status COMPLETED.", "RUN", runId.toString());
    }

    @Test
    void onRunCompleted_withFailedStatus() {
        UUID runId = UUID.randomUUID();
        listener.onRunCompleted(new RunCompletedEvent(this, runId, UUID.randomUUID(), RunStatus.FAILED));
        verify(notificationService).create("run.failed", "Run failed",
                "Run " + runId + " finished with status FAILED.", "RUN", runId.toString());
    }

    @Test
    void onRunCompleted_withFailedStatusCarriesTheFailureReason() {
        UUID runId = UUID.randomUUID();
        listener.onRunCompleted(new RunCompletedEvent(this, runId, UUID.randomUUID(), RunStatus.FAILED, null,
                "Qoder runtime credential is not configured (qoder:operator). Save one in Configure."));
        verify(notificationService).create("run.failed", "Run failed",
                "Run " + runId + " finished with status FAILED."
                        + " Reason: Qoder runtime credential is not configured (qoder:operator)."
                        + " Save one in Configure.",
                "RUN", runId.toString());
    }

    @Test
    void onRunCompleted_withCompletedStatusAndNonFatalErrorsKeepsTheSuccessBodyClean() {
        UUID runId = UUID.randomUUID();
        listener.onRunCompleted(new RunCompletedEvent(this, runId, UUID.randomUUID(), RunStatus.COMPLETED, null,
                "Action run_agent failed: transient tool timeout"));
        verify(notificationService).create("run.completed", "Run completed successfully",
                "Run " + runId + " finished with status COMPLETED.", "RUN", runId.toString());
    }

    @Test
    void onApprovalRequested_unknownRowStillNotifies() {
        // No readable row (a legacy publisher, a row outside this store): silence would be
        // worse than an extra bell entry, so the notification still opens.
        UUID approvalId = UUID.randomUUID();
        listener.onApprovalRequested(new ApprovalRequestedEvent(this, approvalId, UUID.randomUUID(), UUID.randomUUID()));
        verify(notificationService).create("approval.requested", "Approval requested",
                "Approval " + approvalId + " is waiting for your decision.", "APPROVAL", approvalId.toString());
    }

    // I1: when the run's recorded mode settles the ask policy-side, the ask is never a
    // decision waiting for the operator — so no unread notification row is opened for it.

    @Test
    void onApprovalRequested_autoWriteAskCreatesNoNotification() {
        UUID approvalId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        when(approvals.findById(approvalId))
                .thenReturn(Optional.of(toolAsk(approvalId, runId, "write_file")));
        when(modes.modeOf(runId)).thenReturn(ApprovalMode.AUTO);
        when(risks.knows("write_file")).thenReturn(true);
        when(risks.resolve("write_file")).thenReturn(RiskTier.WRITE_LOCAL);

        listener.onApprovalRequested(new ApprovalRequestedEvent(this, approvalId, runId, null));

        verify(notificationService, never()).create(anyString(), anyString(), anyString(),
                anyString(), anyString());
    }

    @Test
    void onApprovalRequested_fullDestructiveAskCreatesNoNotification() {
        UUID approvalId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        when(approvals.findById(approvalId))
                .thenReturn(Optional.of(toolAsk(approvalId, runId, "bash")));
        when(modes.modeOf(runId)).thenReturn(ApprovalMode.FULL);
        when(risks.knows("bash")).thenReturn(true);
        when(risks.resolve("bash")).thenReturn(RiskTier.DESTRUCTIVE);

        listener.onApprovalRequested(new ApprovalRequestedEvent(this, approvalId, runId, null));

        verify(notificationService, never()).create(anyString(), anyString(), anyString(),
                anyString(), anyString());
    }

    @Test
    void onApprovalRequested_askModeStillNotifies() {
        // Positive control for the suppression: ASK is the fail-closed mode.
        UUID approvalId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        when(approvals.findById(approvalId))
                .thenReturn(Optional.of(toolAsk(approvalId, runId, "write_file")));
        when(modes.modeOf(runId)).thenReturn(ApprovalMode.ASK);

        listener.onApprovalRequested(new ApprovalRequestedEvent(this, approvalId, runId, null));

        verify(notificationService).create("approval.requested", "Approval requested",
                "Approval " + approvalId + " is waiting for your decision.", "APPROVAL",
                approvalId.toString());
    }

    @Test
    void onApprovalRequested_autoDestructiveAskStillNotifies() {
        // AUTO never settles a destructive tier, so the operator must see the ask.
        UUID approvalId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        when(approvals.findById(approvalId))
                .thenReturn(Optional.of(toolAsk(approvalId, runId, "bash")));
        when(modes.modeOf(runId)).thenReturn(ApprovalMode.AUTO);
        when(risks.knows("bash")).thenReturn(true);
        when(risks.resolve("bash")).thenReturn(RiskTier.DESTRUCTIVE);

        listener.onApprovalRequested(new ApprovalRequestedEvent(this, approvalId, runId, null));

        verify(notificationService).create("approval.requested", "Approval requested",
                "Approval " + approvalId + " is waiting for your decision.", "APPROVAL",
                approvalId.toString());
    }

    @Test
    void onApprovalRequested_failedPolicyReadStillNotifies() {
        UUID approvalId = UUID.randomUUID();
        when(approvals.findById(any(UUID.class))).thenThrow(new IllegalStateException("db is gone"));

        listener.onApprovalRequested(new ApprovalRequestedEvent(this, approvalId, UUID.randomUUID(), null));

        verify(notificationService).create("approval.requested", "Approval requested",
                "Approval " + approvalId + " is waiting for your decision.", "APPROVAL",
                approvalId.toString());
    }

    // UX-6: an expired approval must persist an unread notification (resource APPROVAL) so
    // the bell and the persisted feed behave like approval.requested instead of staying silent.
    @Test
    void onApprovalExpired() {
        UUID approvalId = UUID.randomUUID();
        listener.onApprovalExpired(new ApprovalExpiredEvent(this, approvalId, UUID.randomUUID(),
                "expired before decision"));
        verify(notificationService).create("approval.expired", "Approval expired",
                "Approval " + approvalId + " expired without a decision (expired before decision).",
                "APPROVAL", approvalId.toString());
    }

    @Test
    void onKnowledgeSubmitted() {
        UUID itemId = UUID.randomUUID();
        listener.onKnowledgeSubmitted(new KnowledgeSubmittedEvent(this, itemId, "SKILL", "TestSkill"));
        verify(notificationService).create("knowledge.submitted", "Knowledge submitted: TestSkill",
                "Knowledge item 'TestSkill' of type SKILL has been submitted.", "KNOWLEDGE", itemId.toString());
    }

    @Test
    void onReportGenerated() {
        listener.onReportGenerated(new ReportGeneratedEvent(this, "rpt-1", "Q2 Report", "user1"));
        verify(notificationService).create("report.generated", "Report generated: Q2 Report",
                "Report 'Q2 Report' has been generated.", "REPORT", "rpt-1");
    }

    /** A human tool-permission ask: the row shape the run-mode policy reads. */
    private static Approval toolAsk(UUID id, UUID runId, String tool) {
        return Approval.builder()
                .id(id).runId(runId).status(ApprovalStatus.PENDING)
                .approvalType(Approval.ApprovalType.TOOL_CALL).askType(Approval.AskType.APPROVAL)
                .source(ApprovalSource.ACP_PERMISSION)
                .toolName(tool)
                .build();
    }
}
