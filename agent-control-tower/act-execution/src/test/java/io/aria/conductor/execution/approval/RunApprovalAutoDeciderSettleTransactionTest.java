package io.aria.conductor.execution.approval;

import io.aria.conductor.common.event.ApprovalRequestedEvent;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.execution.pipeline.ToolRiskResolver;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.execution.repository.ToolCallRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Bean;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

/**
 * I2/I4 transaction boundary: the legacy-gate policy settle runs from an {@code AFTER_COMMIT}
 * listener, where the ask's own transaction has committed but its synchronization (and bound
 * EntityManager) is still on the thread. {@link ApprovalGate#decideApprovalAsPolicy} is
 * {@code REQUIRES_NEW}, so it suspends that leftover state, binds a fresh EntityManager and
 * commits the decision on its own — proven here by reloading the row in a brand-new transaction.
 *
 * <p>The decider runs with an <em>inline</em> executor on purpose: the settle then executes on
 * the after-commit thread, the exact place a {@code REQUIRED} write would join the completed
 * transaction and never commit. With the production {@code kanbanMirrorExecutor} the work is on
 * a different thread and this trap cannot be observed; the inline form is what pins the fix.
 * (A {@code REQUIRED} gate would leave the reloaded row PENDING and fail this test.)
 */
@SpringBootTest
@ActiveProfiles("test")
class RunApprovalAutoDeciderSettleTransactionTest {

    @TestConfiguration(proxyBeanMethods = false)
    static class PolicyConfig {

        /** The 3-arg seam: decideApproval/decideApprovalAsPolicy never take the run lock. */
        @Bean
        ApprovalGate approvalGate(ApprovalRepository approvals, ToolCallRepository toolCalls,
                                  ApplicationEventPublisher events) {
            return new ApprovalGate(approvals, toolCalls, events);
        }

        @Bean
        ToolRiskResolver toolRiskResolver() {
            return mock(ToolRiskResolver.class);
        }

        @Bean
        PermissionCoordinator permissionCoordinator() {
            return mock(PermissionCoordinator.class);
        }

        @Bean
        RunApprovalAutoDecider runApprovalAutoDecider(ApprovalRepository approvals, ApprovalGate gate,
                                                      ToolRiskResolver risks,
                                                      PermissionCoordinator permissions) {
            return new RunApprovalAutoDecider(approvals,
                    new RunApprovalPolicy(runId -> ApprovalMode.FULL, risks),
                    permissions, gate, Runnable::run);
        }
    }

    @Autowired private ApprovalRepository approvals;
    @Autowired private ApplicationEventPublisher events;
    @Autowired private PlatformTransactionManager transactionManager;

    @Test
    void afterCommitPolicySettleCommitsTheDecision() {
        TransactionTemplate tx = new TransactionTemplate(transactionManager);

        UUID approvalId = tx.execute(status -> {
            Approval ask = approvals.save(Approval.builder()
                    .runId(UUID.randomUUID())
                    .source(ApprovalSource.LEGACY_GATE)
                    .approvalType(Approval.ApprovalType.TOOL_CALL)
                    .askType(Approval.AskType.APPROVAL)
                    .status(ApprovalStatus.PENDING)
                    .toolName("write_file")
                    .build());
            // The publisher is an ApprovalRequestedEvent: the decider reacts AFTER_COMMIT.
            events.publishEvent(new ApprovalRequestedEvent(this, ask.getId(), ask.getRunId(), null));
            // Inside the publishing transaction the ask must still be PENDING.
            assertThat(approvals.findById(ask.getId()).orElseThrow().getStatus())
                    .isEqualTo(ApprovalStatus.PENDING);
            return ask.getId();
        });

        // A fresh transaction sees only what the policy settlement actually committed.
        Approval committed = new TransactionTemplate(transactionManager)
                .execute(status -> approvals.findById(approvalId).orElseThrow());

        assertThat(committed.getStatus()).isEqualTo(ApprovalStatus.APPROVED);
        assertThat(committed.getDecidedAt()).isNotNull();
        assertThat(committed.getReason())
                .contains("approvalMode=FULL")
                .contains("policy=dashboard.approval-mode");
    }
}
