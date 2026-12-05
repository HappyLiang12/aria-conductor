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

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

/**
 * I3: the policy settle must satisfy the <em>real</em> notification listener, not a hand-written
 * double. This wires the real {@link NotificationTriggerListener} and {@link NotificationService}
 * over JPA together with the real {@link RunApprovalAutoDecider}/{@link ApprovalGate} and drives
 * one {@code ApprovalRequestedEvent} through a committed transaction.
 *
 * <p>The request listener opens an unread "approval.requested" entry while the transaction is
 * open; the decider then reacts {@code AFTER_COMMIT}, settles the ask (REQUIRES_NEW), and the
 * real {@code ApprovalDecidedEvent} handler flips that same entry read. After the publishing
 * transaction returns there is no pending decision and no unread request notification for the
 * approval — the settled/read outcome is observed on persisted rows, never on a test double.
 *
 * <p>The decider runs with an inline executor so the settlement happens on the after-commit
 * thread inside this test; in production the bounded {@code kanbanMirrorExecutor} performs the
 * same work off the publisher's thread.
 */
@DataJpaTest
@ContextConfiguration(classes = JpaSliceConfig.class)
@Transactional(propagation = Propagation.NOT_SUPPORTED)
@Import({NotificationService.class, NotificationTriggerListener.class,
        RunApprovalSettleNotificationIntegrationTest.PolicyConfig.class})
class RunApprovalSettleNotificationIntegrationTest {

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
        RunApprovalModeReader runApprovalModeReader() {
            return runId -> ApprovalMode.FULL;
        }

        @Bean
        ApprovalGate approvalGate(ApprovalRepository approvals, ToolCallRepository toolCalls,
                                  ApplicationEventPublisher events) {
            return new ApprovalGate(approvals, toolCalls, events);
        }

        @Bean
        RunApprovalAutoDecider runApprovalAutoDecider(ApprovalRepository approvals, ApprovalGate gate,
                                                      ToolRiskResolver risks,
                                                      PermissionCoordinator permissions,
                                                      RunApprovalModeReader modes) {
            return new RunApprovalAutoDecider(approvals, modes, risks, permissions, gate, Runnable::run);
        }
    }

    @Autowired private ApprovalRepository approvals;
    @Autowired private AriaNotificationRepository notifications;
    @Autowired private ApplicationEventPublisher events;
    @Autowired private PlatformTransactionManager transactionManager;

    @Test
    void policySettleLetsTheRealListenerMarkTheRequestedNotificationRead() {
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
            // The real request listener opens the unread entry inside this transaction.
            events.publishEvent(new ApprovalRequestedEvent(this, ask.getId(), ask.getRunId(), null));
            assertThat(requestedNotificationFor(ask.getId()).isRead())
                    .as("the request notification is unread while the ask is pending")
                    .isFalse();
            return ask.getId();
        });

        // The AFTER_COMMIT policy settle committed its decision; reload it in a fresh transaction.
        Approval settled = new TransactionTemplate(transactionManager)
                .execute(status -> approvals.findById(approvalId).orElseThrow());
        assertThat(settled.getStatus()).isEqualTo(ApprovalStatus.APPROVED);
        assertThat(settled.getDecidedAt()).isNotNull();

        // The real ApprovalDecidedEvent handler ("mark requested read") committed with the settle.
        assertThat(requestedNotificationFor(approvalId).isRead())
                .as("the real notification listener flips the request read on the committed decision")
                .isTrue();
    }

    private AriaNotificationEntity requestedNotificationFor(UUID approvalId) {
        return notifications.findAll().stream()
                .filter(n -> "approval.requested".equals(n.getType()))
                .filter(n -> approvalId.toString().equals(n.getResourceId()))
                .findFirst()
                .orElseThrow(() -> new AssertionError(
                        "no approval.requested notification for " + approvalId));
    }
}
