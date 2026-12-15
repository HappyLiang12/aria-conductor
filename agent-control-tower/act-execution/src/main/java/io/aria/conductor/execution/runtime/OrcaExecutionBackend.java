package io.aria.conductor.execution.runtime;

import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.execution.runtime.core.OrcaHttpClient;
import io.aria.conductor.execution.runtime.core.OrcaProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.net.URI;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;

/**
 * Placement backend for the split Orca runtime. Every placement mode points at
 * the same remote orca-runtime control API: prepare records the run's local
 * lease/config root and endpoint, launch hands back a handle without spawning a
 * local process, and stop/destroy stop the remote turn and delete its ephemeral
 * workspace. Artifacts travel over HTTP/MCP, so exportWorkspace is a no-op.
 */
public final class OrcaExecutionBackend implements ExecutionBackend {

    private static final Logger log = LoggerFactory.getLogger(OrcaExecutionBackend.class);

    private final ExecutionMode mode;
    private final OrcaHttpClient client;
    private final OrcaProperties properties;

    public OrcaExecutionBackend(ExecutionMode mode, OrcaHttpClient client, OrcaProperties properties) {
        this.mode = Objects.requireNonNull(mode, "mode");
        this.client = Objects.requireNonNull(client, "client");
        this.properties = properties == null ? new OrcaProperties() : properties;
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
        Path localRoot = workspace.localRoot();
        Path configurationDirectory = workspace.runtimeRoot() != null && !workspace.runtimeRoot().isBlank()
                ? Path.of(workspace.runtimeRoot()).resolve("orca").resolve(runId.toString())
                : localRoot.resolve(".aria-orca").resolve(runId.toString());
        return new PreparedEnvironment(runId, mode, "orca-" + runId,
                localRoot.toString(), configurationDirectory.toString(),
                URI.create(properties.getEndpoint()));
    }

    @Override
    public RuntimeHandle launch(PreparedEnvironment environment, LaunchProfile profile) {
        Objects.requireNonNull(environment, "environment");
        return new RuntimeHandle(environment.runId(), mode, environment.environmentId(),
                environment.environmentId(), environment.endpoint());
    }

    @Override
    public CompletionStage<ControlAck> pauseWriters(RuntimeHandle handle, Instant deadline) {
        return CompletableFuture.completedFuture(new ControlAck(ControlState.RUNNING, false));
    }

    @Override
    public CompletionStage<ControlAck> resumeWriters(RuntimeHandle handle, Instant deadline) {
        return CompletableFuture.completedFuture(new ControlAck(ControlState.RUNNING, false));
    }

    @Override
    public StopProof stopWriters(RuntimeHandle handle, Instant deadline) {
        Objects.requireNonNull(handle, "handle");
        try {
            boolean stopped = client.stopSession(handle.runId().toString());
            return new StopProof(handle.runId(), stopped);
        } catch (RuntimeException e) {
            log.warn("Run {}: Orca runtime stop request failed: {}", handle.runId(), e.getMessage());
            return new StopProof(handle.runId(), false);
        }
    }

    @Override
    public void exportWorkspace(RuntimeHandle handle, Path destination, StopProof proof) {
        // Artifacts arrive directly through HTTP/MCP; there is no workspace export to copy.
    }

    @Override
    public void destroy(RuntimeHandle handle) {
        if (handle == null) {
            return;
        }
        try {
            client.deleteSession(handle.runId().toString());
        } catch (RuntimeException e) {
            log.warn("Run {}: deleting the Orca runtime workspace failed: {}", handle.runId(), e.getMessage());
        }
    }
}
