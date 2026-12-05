package io.aria.conductor.execution.approval;

import io.aria.conductor.common.model.ApprovalMode;

import java.util.UUID;

/**
 * Reads the approval posture fixed on a run row when it was created (dashboard approval modes,
 * design §5.3).
 *
 * <p>It is a narrow seam on purpose: the policy decider and the host-file gate both need the
 * run's recorded mode, and neither should depend on the run entity or its repository. A missing
 * run, a legacy row and a {@code null} mode all mean {@link ApprovalMode#ASK} — the fail-closed
 * default that keeps the operator in the loop.
 */
@FunctionalInterface
public interface RunApprovalModeReader {

    /** The run's recorded mode; {@link ApprovalMode#ASK} for a null or missing run. */
    ApprovalMode modeOf(UUID runId);
}
