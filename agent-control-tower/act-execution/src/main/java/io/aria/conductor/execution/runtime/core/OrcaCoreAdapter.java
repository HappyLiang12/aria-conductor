package io.aria.conductor.execution.runtime.core;

import io.aria.conductor.common.runtime.CoreIds;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.execution.adk.TaskExecutionException;
import io.aria.conductor.execution.runtime.ControlStrategy;
import io.aria.conductor.execution.runtime.CoreAdapter;
import io.aria.conductor.execution.runtime.CoreCapabilities;
import io.aria.conductor.execution.runtime.CoreSession;
import io.aria.conductor.execution.runtime.ExecutionSpec;
import io.aria.conductor.execution.runtime.LaunchProfile;
import io.aria.conductor.execution.runtime.PreparedEnvironment;
import io.aria.conductor.execution.runtime.RuntimeHandle;
import io.aria.conductor.execution.runtime.SecretBundle;

import java.util.Objects;

/**
 * Orca core adapter placeholder for Wave 1. Orca is the single supported core;
 * the actual {@code orcad} runtime is wired in Wave 2. Until then the adapter
 * reports the core healthy/available and fails cleanly with
 * {@value #RUNTIME_PENDING_CODE} if an attempt reaches launch or session open.
 */
public final class OrcaCoreAdapter implements CoreAdapter {

    public static final String CORE_ID = CoreIds.ORCA;

    /** Stable failure identity returned when execution is attempted before W2. */
    public static final String RUNTIME_PENDING_CODE = "ORCA_RUNTIME_PENDING_W2";

    private static final CoreCapabilities PENDING_CAPABILITIES =
            new CoreCapabilities(ControlStrategy.UNVERIFIED, false, false, false);

    private static TaskExecutionException runtimePending(ExecutionSpec spec) {
        return new TaskExecutionException(TaskExecutionException.Cause.PROVIDER_ERROR,
                RUNTIME_PENDING_CODE + ": the Orca core runtime (orcad) is not wired yet (wave 2);"
                        + " run " + spec.runId() + " cannot execute on core '" + CORE_ID + "'");
    }

    @Override
    public String coreId() {
        return CORE_ID;
    }

    @Override
    public CoreCapabilities capabilities(ExecutionMode mode) {
        Objects.requireNonNull(mode, "mode");
        return PENDING_CAPABILITIES;
    }

    @Override
    public boolean serviceHealthy() {
        return true;
    }

    @Override
    public LaunchProfile launchProfile(ExecutionSpec spec, PreparedEnvironment environment,
            SecretBundle credentials) {
        Objects.requireNonNull(spec, "spec");
        throw runtimePending(spec);
    }

    @Override
    public CoreSession open(RuntimeHandle handle, ExecutionSpec spec, SecretBundle credentials) {
        Objects.requireNonNull(spec, "spec");
        throw runtimePending(spec);
    }
}
