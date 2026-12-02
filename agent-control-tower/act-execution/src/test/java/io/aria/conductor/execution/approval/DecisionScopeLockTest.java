package io.aria.conductor.execution.approval;

import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.test.DataJpaTestBase;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The run-scoped half of the single decision model (task 7): at most one open
 * decision per run, enforced by {@link ApprovalGate#openRunDecision} under the
 * {@link DecisionScopeLockRepository} row lock.
 *
 * <p>The concurrency test runs two real transactions (the test method is
 * non-transactional on purpose): the loser blocks on the locked run row, then
 * observes the winner's committed PENDING row and is refused. The assertion on
 * the outcome — exactly one opener wins, exactly one PENDING row — holds for
 * every interleaving, so the test pins the rule rather than a thread schedule.
 */
@Import(ApprovalGate.class)
class DecisionScopeLockTest extends DataJpaTestBase {

    private static final Instant T0 = Instant.parse("2026-12-02T10:00:00Z");

    @Autowired
    private ApprovalRepository approvals;

    @Autowired
    private ApprovalGate gate;

    @Autowired
    private PlatformTransactionManager transactionManager;

    // --- the query the gate reads ---

    @Test
    void openDecisionsOfARunExcludeLegacyReviewRequestsAndSettledRows() {
        UUID runId = UUID.randomUUID();
        approvals.save(ask(runId, Approval.AskType.QUESTION, ApprovalStatus.PENDING));
        approvals.save(ask(runId, Approval.AskType.REVIEW_REQUEST, ApprovalStatus.PENDING));
        approvals.save(ask(runId, Approval.AskType.APPROVAL, ApprovalStatus.APPROVED));
        approvals.save(ask(UUID.randomUUID(), Approval.AskType.QUESTION, ApprovalStatus.PENDING));
        flushAndClear();

        assertThat(approvals.findOpenDecisionsForRun(runId))
                .as("only the run's own open human decision")
                .extracting(Approval::getAskType)
                .containsExactly(Approval.AskType.QUESTION);
    }

    @Test
    void openDecisionsOfARunComeBackOldestFirst() {
        UUID runId = UUID.randomUUID();
        approvals.save(ask(runId, Approval.AskType.QUESTION, ApprovalStatus.PENDING, T0.plusSeconds(5)));
        approvals.save(ask(runId, Approval.AskType.FINAL_REVIEW, ApprovalStatus.PENDING, T0));
        flushAndClear();

        assertThat(approvals.findOpenDecisionsForRun(runId))
                .extracting(Approval::getAskType)
                .containsExactly(Approval.AskType.FINAL_REVIEW, Approval.AskType.QUESTION);
    }

    // --- the lock ---

    @Test
    void duplicateOpenCallsLeaveOneDecision() {
        UUID runId = persistRun();

        assertThat(gate.openRunDecision(ask(runId, Approval.AskType.QUESTION, ApprovalStatus.PENDING)))
                .as("the run's first decision opens").isPresent();
        assertThat(gate.openRunDecision(ask(runId, Approval.AskType.QUESTION, ApprovalStatus.PENDING)))
                .as("a duplicate publish is refused").isEmpty();

        assertThat(approvals.findOpenDecisionsForRun(runId)).hasSize(1);
    }

    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    void concurrentOpenersOpenExactlyOneDecision() throws Exception {
        UUID runId = persistRun();
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<Optional<Approval>> first = pool.submit(() -> {
                start.await();
                return gate.openRunDecision(ask(runId, Approval.AskType.APPROVAL, ApprovalStatus.PENDING));
            });
            Future<Optional<Approval>> second = pool.submit(() -> {
                start.await();
                return gate.openRunDecision(ask(runId, Approval.AskType.QUESTION, ApprovalStatus.PENDING));
            });
            start.countDown();

            List<Optional<Approval>> results = List.of(
                    first.get(20, TimeUnit.SECONDS), second.get(20, TimeUnit.SECONDS));

            assertThat(results).filteredOn(Optional::isPresent)
                    .as("exactly one writer wins the run's decision slot").hasSize(1);
            assertThat(approvals.findOpenDecisionsForRun(runId))
                    .as("the loser observed the winner and inserted nothing").hasSize(1);
        } finally {
            pool.shutdownNow();
            deleteRunAndItsDecisions(runId);
        }
    }

    // ---- helpers ----

    private Approval ask(UUID runId, Approval.AskType type, ApprovalStatus status) {
        return ask(runId, type, status, T0);
    }

    private Approval ask(UUID runId, Approval.AskType type, ApprovalStatus status, Instant requestedAt) {
        return Approval.builder()
                .runId(runId)
                .status(status)
                .askType(type)
                .source(ApprovalSource.LEGACY_GATE)
                .reason("fixture " + type)
                .requestedAt(requestedAt)
                .decidedAt(status == ApprovalStatus.APPROVED ? T0 : null)
                .build();
    }

    /** A real run row: the gate locks it, so it must exist. */
    private UUID persistRun() {
        Run run = Run.builder()
                .id(UUID.randomUUID())
                .agentId(UUID.randomUUID())
                .status(RunStatus.RUNNING)
                .build();
        new TransactionTemplate(transactionManager).executeWithoutResult(s -> entityManager.persist(run));
        return run.getId();
    }

    /** The concurrency test commits outside the test transaction, so it cleans up itself. */
    private void deleteRunAndItsDecisions(UUID runId) {
        new TransactionTemplate(transactionManager).executeWithoutResult(s -> {
            entityManager.createQuery("delete from Approval a where a.runId = :runId")
                    .setParameter("runId", runId).executeUpdate();
            entityManager.createQuery("delete from Run r where r.id = :runId")
                    .setParameter("runId", runId).executeUpdate();
        });
    }
}
