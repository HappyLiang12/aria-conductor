package io.aria.conductor.execution.repository;

import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.test.DataJpaTestBase;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The chain-level decision write: at most one open FINAL_REVIEW per workflow
 * chain. The repository statement is insert-if-absent, so a retried publish
 * reads 0 and leaves the single row alone.
 */
class FinalReviewDecisionRepositoryTest extends DataJpaTestBase {

    private static final Instant NOW = Instant.parse("2026-12-02T10:00:00Z");

    @Autowired
    private ApprovalRepository repository;

    private int open(UUID chainId) {
        return repository.insertFinalReviewIfAbsent(UUID.randomUUID(), UUID.randomUUID(), chainId,
                "Workflow chain completed - final review requested: chain", "context",
                "Final review of the completed workflow chain " + chainId, NOW);
    }

    @Test
    void opensOneFinalReviewPerChain() {
        UUID chainId = UUID.randomUUID();

        assertThat(open(chainId)).isEqualTo(1);

        flushAndClear();
        assertThat(repository.findByWorkflowChainIdAndStatusAndAskType(
                chainId, ApprovalStatus.PENDING, Approval.AskType.FINAL_REVIEW)).isPresent()
                .get()
                .satisfies(ask -> {
                    assertThat(ask.getWorkflowChainId()).isEqualTo(chainId);
                    assertThat(ask.getAskType()).isEqualTo(Approval.AskType.FINAL_REVIEW);
                    assertThat(ask.getSource()).isEqualTo(io.aria.conductor.common.model.ApprovalSource.LEGACY_GATE);
                });
    }

    @Test
    void aDuplicatePublishInsertsNothing() {
        UUID chainId = UUID.randomUUID();

        assertThat(open(chainId)).isEqualTo(1);
        assertThat(open(chainId)).as("the chain already has an open final review").isZero();

        flushAndClear();
        assertThat(repository.findByWorkflowChainIdAndStatusAndAskType(
                chainId, ApprovalStatus.PENDING, Approval.AskType.FINAL_REVIEW)).isPresent();
    }

    @Test
    void aDecidedFinalReviewFreesTheChainForTheNextOne() {
        UUID chainId = UUID.randomUUID();
        assertThat(open(chainId)).isEqualTo(1);
        flushAndClear();

        Approval existing = repository.findByWorkflowChainIdAndStatusAndAskType(
                chainId, ApprovalStatus.PENDING, Approval.AskType.FINAL_REVIEW).orElseThrow();
        existing.setStatus(ApprovalStatus.APPROVED);
        existing.setDecidedAt(NOW);
        repository.save(existing);
        flushAndClear();

        assertThat(open(chainId)).as("a decided review is history, not an open decision").isEqualTo(1);
    }

    @Test
    void twoChainsNeverShareADecision() {
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();

        assertThat(open(first)).isEqualTo(1);
        assertThat(open(second)).isEqualTo(1);

        flushAndClear();
        assertThat(repository.findByWorkflowChainIdAndStatusAndAskType(
                first, ApprovalStatus.PENDING, Approval.AskType.FINAL_REVIEW)).isPresent();
        assertThat(repository.findByWorkflowChainIdAndStatusAndAskType(
                second, ApprovalStatus.PENDING, Approval.AskType.FINAL_REVIEW)).isPresent();
    }

}
