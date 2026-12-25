package io.aria.conductor.execution.workflow.engine;

import io.aria.conductor.common.event.ApprovalDecidedEvent;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.WorkflowNodeRun;
import io.aria.conductor.common.model.WorkflowRun;
import io.aria.conductor.common.repository.WorkflowNodeRunRepository;
import io.aria.conductor.common.repository.WorkflowRunRepository;
import io.aria.conductor.execution.repository.ApprovalRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

import java.util.UUID;

/**
 * Turns decided gates into decision lessons.
 *
 * <p>A denial, or any decision that carries an operator comment, teaches a rule:
 * the listener resolves the workflow and its domain, then hands the decision to
 * {@link DecisionLessonService}. It listens after commit so the approval and node
 * rows are visible, and it never lets a learning failure fail the decision path.
 */
@Slf4j
@Component
public class DecisionLearningListener {

    private final ApprovalRepository approvals;
    private final WorkflowNodeRunRepository nodeRuns;
    private final WorkflowRunRepository runs;
    private final DecisionLessonService lessons;

    public DecisionLearningListener(ApprovalRepository approvals,
                                    WorkflowNodeRunRepository nodeRuns,
                                    WorkflowRunRepository runs,
                                    DecisionLessonService lessons) {
        this.approvals = approvals;
        this.nodeRuns = nodeRuns;
        this.runs = runs;
        this.lessons = lessons;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onApprovalDecided(ApprovalDecidedEvent event) {
        try {
            learn(event);
        } catch (RuntimeException e) {
            log.warn("decision {} could not be learned: {}",
                    event == null ? null : event.getApprovalId(), e.getMessage());
        }
    }

    private void learn(ApprovalDecidedEvent event) {
        if (event == null || event.getApprovalId() == null
                || event.getDecision() == null
                || event.getDecision() == ApprovalStatus.EXPIRED) {
            return;
        }
        Approval approval = approvals.findById(event.getApprovalId()).orElse(null);
        if (approval == null) {
            return;
        }
        String comment = firstNonBlank(approval.getReason(), approval.getAnswer());
        boolean denied = event.getDecision() == ApprovalStatus.DENIED;
        if (!denied && comment == null) {
            return;
        }

        WorkflowNodeRun nodeRun = nodeRuns
                .findFirstByApprovalId(event.getApprovalId().toString())
                .orElse(null);
        WorkflowRun run = nodeRun == null ? null
                : runs.findById(nodeRun.getWorkflowRunId()).orElse(null);
        String slug = run == null ? null : run.getDefinitionSlug();
        String domain = slug == null || slug.isBlank()
                ? DecisionLessonService.DOMAIN_GENERAL : slug.trim();

        lessons.recordFromDecision(event.getApprovalId(), runId(run), domain,
                decisionLabel(event), comment);
    }

    /** Gate decisions use the workflow vocabulary: DENIED is recorded as REJECTED. */
    private static String decisionLabel(ApprovalDecidedEvent event) {
        return event.getDecision() == ApprovalStatus.DENIED
                ? "REJECTED" : event.getDecision().name();
    }

    private static UUID runId(WorkflowRun run) {
        if (run == null || run.getId() == null) {
            return null;
        }
        try {
            return UUID.fromString(run.getId());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static String firstNonBlank(String first, String second) {
        if (first != null && !first.isBlank()) {
            return first.trim();
        }
        if (second != null && !second.isBlank()) {
            return second.trim();
        }
        return null;
    }
}
