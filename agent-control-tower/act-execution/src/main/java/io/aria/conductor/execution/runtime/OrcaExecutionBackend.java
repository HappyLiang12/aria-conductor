package io.aria.conductor.execution.runtime;

import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.execution.adk.TaskExecutionException;
import io.aria.conductor.execution.runtime.core.OrcaCoreAdapter;

import java.net.URI;
import java.nio.file.Path;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;

/**
 * Placeholder placement backend for the Orca core before wave 2 wires
 * {@code orcad}. It hands back a synthetic prepared environment so the
 * {@link OrcaCoreAdapter} placeholder is the component that reports
 * {@value OrcaCoreAdapter#RUNTIME_PENDING_CODE}; no process, container or
 * workspace mutation is performed here.
 */
public final class OrcaExecutionBackend implements ExecutionBackend {

    private final ExecutionMode mode;

    public OrcaExecutionBackend(ExecutionMode mode) {
        this.mode = Objects.requireNonNull(mode, "mode");
    }

    @Override
    public ExecutionMode mode() {
        return mode;
    }

    @Override
    public PreparedEnvironment prepare(ExecutionSpec spec, WorkspaceLease workspace) {
        Objects.requireNonNull(spec, "spec");
        Objects.requireNonNull(workspace, "workspace");
        UUID runId = spec.runId();
        String configurationDirectory = Path.of(workspace.runtimeRoot())
                .resolve("orca")
                .resolve(runId.toString())
                .toString();
        return new PreparedEnvironment(runId, mode, "orca-pending-" + runId,
                workspace.localRoot().toString(), configurationDirectory,
                URI.create("http://127.0.0.1:0/"));
    }

    @Override
    public RuntimeHandle launch(PreparedEnvironment environment, LaunchProfile profile) {
        throw pending(environment.runId());
    }

    @Override
    public CompletionStage<ControlAck> pauseWriters(RuntimeHandle handle, java.time.Instant deadline) {
        return CompletableFuture.completedFuture(new ControlAck(ControlState.RUNNING, false));
    }

    @Override
    public CompletionStage<ControlAck> resumeWriters(RuntimeHandle handle, java.time.Instant deadline) {
        return CompletableFuture.completedFuture(new ControlAck(ControlState.PAUSED, false));
    }

    @Override
    public StopProof stopWriters(RuntimeHandle handle, java.time.Instant deadline) {
        throw pending(handle.runId());
    }

    @Override
    public void exportWorkspace(RuntimeHandle handle, java.nio.file.Path destination, StopProof proof) {
        throw pending(handle.runId());
    }

    @Override
    public void destroy(RuntimeHandle handle) {
        // Nothing was created; destruction is a no-op placeholder.
    }

    private static TaskExecutionException pending(UUID runId) {
        return new TaskExecutionException(TaskExecutionException.Cause.PROVIDER_ERROR,
                OrcaCoreAdapter.RUNTIME_PENDING_CODE + ": the Orca execution backend is not wired yet (wave 2);"
                        + " run " + runId);
    }
}
