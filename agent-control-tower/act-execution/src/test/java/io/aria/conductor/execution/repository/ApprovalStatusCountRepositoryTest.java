package io.aria.conductor.execution.repository;

import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.test.DataJpaTestBase;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Behavioural cover for {@link ApprovalRepository#countByStatus}: the P6 state section
 * shows a pending-approval count, and it must count rows rather than load them, per
 * status, returning zero for a status no approval carries.
 */
class ApprovalStatusCountRepositoryTest extends DataJpaTestBase {

    @Autowired
    private ApprovalRepository repository;

    @Test
    void countByStatusCountsOnlyTheRequestedStatusAndReturnsZeroWhenAbsent() {
        repository.save(approval(ApprovalStatus.PENDING));
        repository.save(approval(ApprovalStatus.PENDING));
        repository.save(approval(ApprovalStatus.APPROVED));
        repository.save(approval(ApprovalStatus.DENIED));
        flushAndClear();

        assertThat(repository.countByStatus(ApprovalStatus.PENDING)).isEqualTo(2);
        assertThat(repository.countByStatus(ApprovalStatus.APPROVED)).isEqualTo(1);
        assertThat(repository.countByStatus(ApprovalStatus.DENIED)).isEqualTo(1);
        assertThat(repository.countByStatus(ApprovalStatus.EXPIRED)).isZero();
    }

    @Test
    void countPendingDecisionsCountsEveryHumanDecisionButTheLegacyPostRunReview() {
        Approval.ApprovalType type = Approval.ApprovalType.TOOL_CALL;
        repository.save(ask(ApprovalStatus.PENDING, Approval.AskType.APPROVAL, type));
        repository.save(ask(ApprovalStatus.PENDING, Approval.AskType.QUESTION, type));
        repository.save(ask(ApprovalStatus.PENDING, Approval.AskType.FINAL_REVIEW, type));
        // The legacy post-run sign-off is a board review, not a decision.
        repository.save(ask(ApprovalStatus.PENDING, Approval.AskType.REVIEW_REQUEST, type));
        // A decided row is history.
        repository.save(ask(ApprovalStatus.APPROVED, Approval.AskType.APPROVAL, type));
        repository.save(ask(ApprovalStatus.EXPIRED, Approval.AskType.REVIEW_REQUEST, type));
        flushAndClear();

        assertThat(repository.countPendingDecisions()).isEqualTo(3);
    }

    @Test
    void countPendingDecisionsIsTheOpenCountNotAZeroFallback() {
        // The 0-vs-12 regression: twelve open decisions must read 12, never 0
        // and never a locally derived number.
        for (int i = 0; i < 12; i++) {
            repository.save(ask(ApprovalStatus.PENDING, Approval.AskType.APPROVAL,
                    Approval.ApprovalType.TOOL_CALL));
        }
        flushAndClear();

        assertThat(repository.countPendingDecisions()).isEqualTo(12);
    }

    private Approval ask(ApprovalStatus status, Approval.AskType askType, Approval.ApprovalType type) {
        return Approval.builder()
                .runId(UUID.randomUUID())
                .status(status)
                .askType(askType)
                .approvalType(type)
                .build();
    }

    private Approval approval(ApprovalStatus status) {
        return Approval.builder()
                .runId(UUID.randomUUID())
                .status(status)
                .approvalType(Approval.ApprovalType.TOOL_CALL)
                .build();
    }
}
