package io.aria.conductor.aria.live;

import io.aria.conductor.common.event.ApprovalRequestedEvent;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.execution.approval.PermissionChoice;
import io.aria.conductor.execution.approval.PermissionCoordinator;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

import java.time.Clock;
import java.time.Instant;
import java.util.UUID;

/**
 * Phase 5.1: settles a native permission ask policy-side when the live socket that owns the
 * run declared auto/full. Ownership is the socket's own live run or a child run in its
 * dispatch registry; any other run's ask stays pending. Ask, an expired window, or a failed
 * settle leaves the ask to the operator.
 */
@Slf4j
@Component
public class LivePermissionAutoDecider {

    private final LiveSessionRegistry sessions;
    private final LiveDispatchService dispatches;
    private final PermissionCoordinator permissions;
    private final Clock clock;

    @Autowired
    public LivePermissionAutoDecider(LiveSessionRegistry sessions, LiveDispatchService dispatches,
                                     PermissionCoordinator permissions) {
        this(sessions, dispatches, permissions, Clock.systemUTC());
    }

    LivePermissionAutoDecider(LiveSessionRegistry sessions, LiveDispatchService dispatches,
                              PermissionCoordinator permissions, Clock clock) {
        this.sessions = sessions;
        this.dispatches = dispatches;
        this.permissions = permissions;
        this.clock = clock;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT, fallbackExecution = true)
    public void onRequested(ApprovalRequestedEvent event) {
        Instant now = clock.instant();
        for (LiveSession session : sessions.all()) {
            ApprovalMode mode = session.effectiveApprovalMode(now);
            if (!mode.settlesPolicy() || !owns(session, event.getRunId())) {
                continue;
            }
            try {
                permissions.decideAsPolicy(event.getApprovalId(), PermissionChoice.ALLOW_ONCE,
                        "auto-approved by live approvalMode=" + mode.wireName()
                                + " (policy=live.approval-mode)");
                log.info("live native ask auto-settled: approval={} run={} mode={} remote={}",
                        event.getApprovalId(), event.getRunId(), mode.wireName(), session.clientAddress());
            } catch (RuntimeException e) {
                log.warn("live native ask auto-settle failed: approval={} reason={}",
                        event.getApprovalId(), e.toString());
            }
            return;
        }
    }

    private boolean owns(LiveSession session, UUID runId) {
        if (runId == null) {
            return false;
        }
        if (runId.equals(session.runId())) {
            return true;
        }
        return dispatches.find(runId).map(dispatch -> dispatch.session() == session).orElse(false);
    }
}
