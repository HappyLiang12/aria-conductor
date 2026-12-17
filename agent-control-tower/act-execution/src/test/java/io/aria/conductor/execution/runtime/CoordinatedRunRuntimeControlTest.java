package io.aria.conductor.execution.runtime;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.beans.factory.ObjectProvider;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Task 19 fix round 7: the run store's runtime-control port. A coordinator-owned
 * run's pause/resume is verified through the coordinator and only a verified
 * ack passes; a refusal carries the exact pending-control reason and claims no
 * state. A run the coordinator does not own (legacy, finalized) is not owned by
 * the port, so the caller keeps its recorded transition.
 */
@ExtendWith(MockitoExtension.class)
class CoordinatedRunRuntimeControlTest {

    @Mock ObjectProvider<CoreExecutionService> coordinatorProvider;
    @Mock CoreExecutionService coordinator;

    private final UUID agentId = UUID.randomUUID();
    private final UUID runId = UUID.randomUUID();

    @Test
    void owns_isTheCoordinatorsOwnershipAnswer() {
        CoordinatedRunRuntimeControl control = new CoordinatedRunRuntimeControl(coordinatorProvider);
        when(coordinatorProvider.getIfAvailable()).thenReturn(coordinator);
        when(coordinator.ownsRun(agentId, runId)).thenReturn(true, false);

        assertThat(control.owns(agentId, runId)).isTrue();
        assertThat(control.owns(agentId, runId)).isFalse();
        assertThat(control.owns(null, runId)).isFalse();
    }

    /**
     * #111 fix round 2 contract change: an owned run whose core session has not opened yet IS
     * still owned, so a cancel there goes to the coordinator and stops the launched core instead
     * of being recorded without a stop. The behavior is proven end to end by
     * {@code CoreExecutionServiceTest.aLaunchedRuntimeIsCoordinatorOwnedBeforeItsSessionOpens};
     * the old {@code owns_isFalseWhenTheCoordinatorsRuntimeHasNoUsableSessionOrHandle} case asked
     * the deleted {@code canControl} conjunct, which reopened #111.
     */
    @Test
    void owns_isTrueWhileTheLaunchIsStillInFlightSoTheCancelIsActionable() {
        CoordinatedRunRuntimeControl control = new CoordinatedRunRuntimeControl(coordinatorProvider);
        when(coordinatorProvider.getIfAvailable()).thenReturn(coordinator);
        when(coordinator.ownsRun(agentId, runId)).thenReturn(true);

        assertThat(control.owns(agentId, runId)).isTrue();
    }

    @Test
    void owns_isFalseWithoutADeployedCoordinator() {
        CoordinatedRunRuntimeControl control = new CoordinatedRunRuntimeControl(coordinatorProvider);

        assertThat(control.owns(agentId, runId)).isFalse();
    }

    @Test
    void pause_passesOnAVerifiedPausedAck() {
        CoordinatedRunRuntimeControl control = new CoordinatedRunRuntimeControl(coordinatorProvider);
        when(coordinatorProvider.getIfAvailable()).thenReturn(coordinator);
        when(coordinator.pause(runId)).thenReturn(
                CompletableFuture.completedFuture(new ControlAck(ControlState.PAUSED, true)));

        control.pause(runId);
    }

    @Test
    void pause_refusalSurfacesTheExactPendingControlReason() {
        CoordinatedRunRuntimeControl control = new CoordinatedRunRuntimeControl(coordinatorProvider);
        when(coordinatorProvider.getIfAvailable()).thenReturn(coordinator);
        when(coordinator.pause(runId)).thenReturn(
                CompletableFuture.completedFuture(new ControlAck(ControlState.RUNNING, false)));
        when(coordinator.pendingControl(runId)).thenReturn(Optional.of(new RunRuntimeRegistry.ControlRequest(
                ControlState.PAUSED, Instant.now(),
                "the core is still running and did not confirm the pause; cancel the run instead")));

        assertThatThrownBy(() -> control.pause(runId))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("was not paused")
                .hasMessageContaining("the core is still running and did not confirm the pause");
    }

    @Test
    void resume_refusalSurfacesTheFallbackReasonWithoutAPendingRecord() {
        CoordinatedRunRuntimeControl control = new CoordinatedRunRuntimeControl(coordinatorProvider);
        when(coordinatorProvider.getIfAvailable()).thenReturn(coordinator);
        when(coordinator.resume(runId)).thenReturn(
                CompletableFuture.completedFuture(new ControlAck(ControlState.PAUSED, false)));
        when(coordinator.pendingControl(runId)).thenReturn(Optional.empty());

        assertThatThrownBy(() -> control.resume(runId))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("was not resumed")
                .hasMessageContaining("did not verify the resume");
    }

    @Test
    void resume_passesOnAVerifiedRunningAck() {
        CoordinatedRunRuntimeControl control = new CoordinatedRunRuntimeControl(coordinatorProvider);
        when(coordinatorProvider.getIfAvailable()).thenReturn(coordinator);
        when(coordinator.resume(runId)).thenReturn(
                CompletableFuture.completedFuture(new ControlAck(ControlState.RUNNING, true)));

        control.resume(runId);
    }

    @Test
    void cancel_passesOnAVerifiedStoppedAck() {
        CoordinatedRunRuntimeControl control = new CoordinatedRunRuntimeControl(coordinatorProvider);
        when(coordinatorProvider.getIfAvailable()).thenReturn(coordinator);
        when(coordinator.cancel(runId)).thenReturn(
                CompletableFuture.completedFuture(new ControlAck(ControlState.STOPPED, true)));

        control.cancel(runId);

        verify(coordinator).cancel(runId);
    }

    @Test
    void cancel_refusalSurfacesTheExactPendingControlReason() {
        CoordinatedRunRuntimeControl control = new CoordinatedRunRuntimeControl(coordinatorProvider);
        when(coordinatorProvider.getIfAvailable()).thenReturn(coordinator);
        when(coordinator.cancel(runId)).thenReturn(
                CompletableFuture.completedFuture(new ControlAck(ControlState.RUNNING, false)));
        String refusal = "Stop refused for run " + runId
                + ": the backend reported allWritersStopped=false";
        when(coordinator.pendingControl(runId)).thenReturn(Optional.of(new RunRuntimeRegistry.ControlRequest(
                ControlState.STOPPED, Instant.now(), refusal)));

        assertThatThrownBy(() -> control.cancel(runId))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("Run " + runId + " was not stopped: " + refusal);
    }

    @Test
    void cancel_withoutCoordinator_refuses() {
        CoordinatedRunRuntimeControl control = new CoordinatedRunRuntimeControl(coordinatorProvider);

        assertThatThrownBy(() -> control.cancel(runId))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("Run " + runId + " has no deployed run coordinator to verify the cancel");
    }
}
