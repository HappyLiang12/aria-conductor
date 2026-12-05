package io.aria.conductor.aria.live;

import io.aria.conductor.common.event.ApprovalRequestedEvent;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.execution.approval.PermissionChoice;
import io.aria.conductor.execution.approval.PermissionCoordinator;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class LivePermissionAutoDeciderTest {

    private static final Instant NOW = Instant.parse("2026-12-03T12:00:00Z");
    private final LiveSessionRegistry sessions = mock(LiveSessionRegistry.class);
    private final LiveDispatchService dispatches = mock(LiveDispatchService.class);
    private final PermissionCoordinator permissions = mock(PermissionCoordinator.class);
    private final LivePermissionAutoDecider decider = new LivePermissionAutoDecider(
            sessions, dispatches, permissions, Clock.fixed(NOW, ZoneOffset.UTC));
    private final UUID run = UUID.randomUUID();
    private final UUID approval = UUID.randomUUID();

    private LiveSession session(ApprovalMode mode, Instant expiresAt, boolean ownsRun) {
        LiveSession session = new LiveSession("s1", "conv", null, null);
        session.approvalMode(mode, expiresAt);
        if (ownsRun) {
            session.runId(run);
        }
        when(sessions.all()).thenReturn(List.of(session));
        return session;
    }

    private ApprovalRequestedEvent event() {
        return new ApprovalRequestedEvent(this, approval, run, null);
    }

    @Test
    void settlesANativeAskForAnOwnedRunInAuto() {
        session(ApprovalMode.AUTO, NOW.plusSeconds(60), true);
        decider.onRequested(event());
        verify(permissions).decideAsPolicy(eq(approval), eq(PermissionChoice.ALLOW_ONCE),
                contains("approvalMode=auto"));
    }

    @Test
    void aChildRunOwnedThroughTheDispatchRegistryIsSettledToo() {
        LiveSession session = session(ApprovalMode.FULL, NOW.plusSeconds(60), false);
        when(dispatches.find(run)).thenReturn(Optional.of(new LiveDispatchService.Dispatch(
                run, session, "Analyst", NOW)));
        decider.onRequested(event());
        verify(permissions).decideAsPolicy(eq(approval), eq(PermissionChoice.ALLOW_ONCE),
                contains("approvalMode=full"));
    }

    @Test
    void askExpiryAndForeignRunsLeaveTheAskToTheOperator() {
        // ask
        session(ApprovalMode.ASK, NOW.plusSeconds(60), true);
        decider.onRequested(event());
        // expired window
        session(ApprovalMode.AUTO, NOW.minusSeconds(1), true);
        decider.onRequested(event());
        // an owned-mode socket that does not own this run
        session(ApprovalMode.AUTO, NOW.plusSeconds(60), false);
        when(dispatches.find(run)).thenReturn(Optional.empty());
        decider.onRequested(event());
        verify(permissions, never()).decideAsPolicy(any(), any(), any());
    }
}
