package io.aria.conductor.aria.listener;

import io.aria.conductor.aria.persistence.AriaNotificationEntity;
import io.aria.conductor.aria.persistence.AriaNotificationRepository;
import io.aria.conductor.aria.service.NotificationService;
import io.aria.conductor.common.event.ApprovalRequestedEvent;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.execution.approval.ApprovalGate;
import io.aria.conductor.execution.approval.PermissionCoordinator;
import io.aria.conductor.execution.approval.RunApprovalAutoDecider;
import io.aria.conductor.execution.approval.RunApprovalModeReader;
import io.aria.conductor.execution.approval.RunApprovalPolicy;
import io.aria.conductor.execution.pipeline.ToolRiskResolver;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.execution.repository.ToolCallRepository;
import io.aria.conductor.test.JpaSliceConfig;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.messaging.simp.SimpMessagingTemplate;
import org.springframework.test.context.ContextConfiguration;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

/**
 * I1: an ask the run's recorded mode settles must never reach the operator as a decision
 * surface. This wires the <em>real</em> {@link NotificationTriggerListener} and
 * {@link NotificationService} over JPA together with the real {@link RunApprovalAutoDecider},
 * {@link RunApprovalPolicy} and {@link ApprovalGate}, and drives one
 * {@code ApprovalRequestedEvent} through a committed transaction.
 *
 * <p>Under {@code FULL} the request listener reads the persisted row, the shared policy says the
 * run mode answers it, and no unread {@code approval.requested} entry is opened at all — while
 * the decider (which consults the same predicate) settles the row {@code AFTER_COMMIT}. Under
 * {@code ASK} the entry opens, and the operator's decision — not the policy — flips it read.
 *
 * <p>The decider runs with an inline executor so the settlement happens on the after-commit
 * thread inside this test; in production the single-threaded {@code kanbanMirrorExecutor}
 * performs the same work off the publisher's thread.
 */
@DataJpaTest
@ContextConfiguration(classes = JpaSliceConfig.class)
@Transactional(propagation = Propagation.NOT_SUPPORTED)
@Import({NotificationService.class, NotificationTriggerListener.class,
        RunApprovalSettleNotificationIntegrationTest.PolicyConfig.class})
class RunApprovalSettleNotificationIntegrationTest {

    /** The mode the fixture run is recorded with; tests flip it before publishing. */
    static final class MutableModeReader implements RunApprovalModeReader {
        private ApprovalMode mode = ApprovalMode.FULL;

        void set(ApprovalMode mode) {
            this.mode = mode;
        }

        @Override
        public ApprovalMode modeOf(UUID runId) {
            return mode;
        }
    }

    @TestConfiguration(proxyBeanMethods = false)
    static class PolicyConfig {

        @Bean
        SimpMessagingTemplate simpMessagingTemplate() {
            return mock(SimpMessagingTemplate.class);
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
        MutableModeReader runApprovalModeReader() {
            return new MutableModeReader();
        }

        @Bean
        RunApprovalPolicy runApprovalPolicy(RunApprovalModeReader modes, ToolRiskResolver risks) {
            return new RunApprovalPolicy(modes, risks);
        }

        @Bean
        ApprovalGate approvalGate(ApprovalRepository approvals, ToolCallRepository toolCalls,
                                  ApplicationEventPublisher events) {
            return new ApprovalGate(approvals, toolCalls, events);
        }

        @Bean
        RunApprovalAutoDecider runApprovalAutoDecider(ApprovalRepository approvals, ApprovalGate gate,
                                                      RunApprovalPolicy policy,
                                                      PermissionCoordinator permissions) {
            return new RunApprovalAutoDecider(approvals, policy, permissions, gate, Runnable::run);
        }
    }

    @Autowired private ApprovalRepository approvals;
    @Autowired private AriaNotificationRepository notifications;
    @Autowired private ApplicationEventPublisher events;
    @Autowired private PlatformTransactionManager transactionManager;
    @Autowired private ApprovalGate approvalGate;
    @Autowired private MutableModeReader modeReader;

    @Test
    void policySettledAskOpensNoRequestNotificationAndIsSettled() {
        modeReader.set(ApprovalMode.FULL);
        TransactionTemplate tx = new TransactionTemplate(transactionManager);

        UUID approvalId = tx.execute(status -> {
            Approval ask = pendingWrite();
            // The real request listener runs inside this transaction and reads the same row.
            events.publishEvent(new ApprovalRequestedEvent(this, ask.getId(), ask.getRunId(), null));
            assertThat(requestedNotificationFor(ask.getId()))
                    .as("a FULL-settled ask is never a decision waiting for the operator")
                    .isEmpty();
            return ask.getId();
        });

        Approval settled = new TransactionTemplate(transactionManager)
                .execute(status -> approvals.findById(approvalId).orElseThrow());
        assertThat(settled.getStatus()).isEqualTo(ApprovalStatus.APPROVED);
        assertThat(settled.getReason()).contains("approvalMode=FULL");
        // Still no request entry after the settle: none was created, not created-then-read.
        assertThat(requestedNotificationFor(approvalId)).isEmpty();
    }

    @Test
    void askModeOpensTheRequestNotificationAndTheOperatorDecisionFlipsItRead() {
        modeReader.set(ApprovalMode.ASK);
        TransactionTemplate tx = new TransactionTemplate(transactionManager);

        UUID approvalId = tx.execute(status -> {
            Approval ask = pendingWrite();
            events.publishEvent(new ApprovalRequestedEvent(this, ask.getId(), ask.getRunId(), null));
            assertThat(requestedNotificationFor(ask.getId()))
                    .as("an ASK-mode ask opens the unread request notification")
                    .isPresent();
            assertThat(requestedNotificationFor(ask.getId()).orElseThrow().isRead())
                    .as("the ASK-mode request notification is unread while the ask is pending")
                    .isFalse();
            return ask.getId();
        });

        // The operator decides; the real listener marks that same entry read.
        new TransactionTemplate(transactionManager)
                .executeWithoutResult(status -> approvalGate.decideApproval(approvalId, true, "operator approved"));

        assertThat(approvals.findById(approvalId).orElseThrow().getStatus())
                .isEqualTo(ApprovalStatus.APPROVED);
        assertThat(requestedNotificationFor(approvalId).orElseThrow().isRead())
                .as("the operator decision flips the request notification read")
                .isTrue();
    }

    private Approval pendingWrite() {
        return approvals.save(Approval.builder()
                .runId(UUID.randomUUID())
                .source(ApprovalSource.LEGACY_GATE)
                .approvalType(Approval.ApprovalType.TOOL_CALL)
                .askType(Approval.AskType.APPROVAL)
                .status(ApprovalStatus.PENDING)
                .toolName("write_file")
                .build());
    }

    private Optional<AriaNotificationEntity> requestedNotificationFor(UUID approvalId) {
        return notifications.findAll().stream()
                .filter(n -> "approval.requested".equals(n.getType()))
                .filter(n -> approvalId.toString().equals(n.getResourceId()))
                .findFirst();
    }
}
