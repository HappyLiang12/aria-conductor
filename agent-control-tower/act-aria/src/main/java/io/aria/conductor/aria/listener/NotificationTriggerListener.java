package io.aria.conductor.aria.listener;

import io.aria.conductor.aria.service.NotificationService;
import io.aria.conductor.common.event.*;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.execution.approval.RunApprovalPolicy;
import io.aria.conductor.execution.repository.ApprovalRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

import java.util.Optional;
import java.util.UUID;

@Slf4j
@Component
public class NotificationTriggerListener {

    private final NotificationService notificationService;
    private final ApprovalRepository approvals;
    private final RunApprovalPolicy approvalPolicy;

    public NotificationTriggerListener(NotificationService notificationService,
                                       ApprovalRepository approvals,
                                       RunApprovalPolicy approvalPolicy) {
        this.notificationService = notificationService;
        this.approvals = approvals;
        this.approvalPolicy = approvalPolicy;
    }

    @EventListener
    public void onRunCompleted(RunCompletedEvent event) {
        String title = switch (event.getStatus()) {
            case COMPLETED -> "Run completed successfully";
            case FAILED -> "Run failed";
            default -> "Run finished with status: " + event.getStatus();
        };
        String body = "Run " + event.getRunId() + " finished with status " + event.getStatus() + ".";
        // A COMPLETED run can carry non-fatal tool errors in its persisted record;
        // announcing them as a "Reason" would contradict the success title.
        if (event.getStatus() != RunStatus.COMPLETED
                && event.getErrorMessage() != null && !event.getErrorMessage().isBlank()) {
            body += " Reason: " + event.getErrorMessage();
        }
        notificationService.create("run." + event.getStatus().name().toLowerCase().replace("_", "."),
                title,
                body,
                "RUN", event.getRunId().toString());
    }

    /**
     * An ask the run's recorded mode settles policy-side is not a decision waiting for the
     * operator, so it opens no unread "approval requested" entry: the same
     * {@link RunApprovalPolicy} verdict the settle decider acts on gates this notification.
     * {@code ASK}, an {@code AUTO} destructive/unknown-tier ask and a human checkpoint still
     * notify. A row this listener cannot read (a legacy publisher, a transient read failure)
     * notifies: silence would be worse than an extra bell entry.
     */
    @EventListener
    public void onApprovalRequested(ApprovalRequestedEvent event) {
        if (settledByRunMode(event.getApprovalId())) {
            return;
        }
        notificationService.create("approval.requested",
                "Approval requested",
                "Approval " + event.getApprovalId() + " is waiting for your decision.",
                "APPROVAL", event.getApprovalId().toString());
    }

    /** True when the recorded run mode answers this ask; a failed read keeps the notification. */
    private boolean settledByRunMode(UUID approvalId) {
        try {
            Optional<Approval> row = approvals.findById(approvalId);
            return row.isPresent() && approvalPolicy.settlesPolicySide(row.get());
        } catch (RuntimeException e) {
            log.warn("Approval notification policy check failed for {}: {}", approvalId, e.toString());
            return false;
        }
    }

    /**
     * D6: any decision settles the ask, so its "waiting for your decision"
     * notification stops being unread.
     */
    @EventListener
    public void onApprovalDecided(ApprovalDecidedEvent event) {
        notificationService.markRequestedReadForApproval(event.getApprovalId().toString());
    }

    /**
     * UX-6/D6: an expired approval persists an unread notification with resource APPROVAL, so the
     * bell and the notification feed close the loop the "approval requested" entry opened
     * instead of staying silent while the ask vanishes from the queue — and flips that
     * requested entry read, since the ask is gone either way. The skipped tool is named
     * when the publishing path knew it.
     */
    @EventListener
    public void onApprovalExpired(ApprovalExpiredEvent event) {
        notificationService.markRequestedReadForApproval(event.getApprovalId().toString());
        notificationService.create("approval.expired",
                "Approval expired",
                "Approval " + event.getApprovalId() + " expired without a decision ("
                        + (event.getReason() != null ? event.getReason() : "no reason recorded") + ")."
                        + (event.getToolName() != null ? " Tool call skipped: " + event.getToolName() + "." : ""),
                "APPROVAL", event.getApprovalId().toString());
    }

    @EventListener
    public void onKnowledgeSubmitted(KnowledgeSubmittedEvent event) {
        notificationService.create("knowledge.submitted",
                "Knowledge submitted: " + event.getName(),
                "Knowledge item '" + event.getName() + "' of type " + event.getType() + " has been submitted.",
                "KNOWLEDGE", event.getItemId().toString());
    }

    @EventListener
    public void onReportGenerated(ReportGeneratedEvent event) {
        notificationService.create("report.generated",
                "Report generated: " + event.getTitle(),
                "Report '" + event.getTitle() + "' has been generated.",
                "REPORT", event.getReportId());
    }
}
