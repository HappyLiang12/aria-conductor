package io.aria.conductor.execution.approval;

import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.Run;
import org.springframework.stereotype.Component;

import java.util.Objects;
import java.util.UUID;

/**
 * {@link RunApprovalModeReader} over the persisted run row. The mode is immutable for the life
 * of a run (design §5.2), so a plain read is authoritative; a run that no longer exists (a
 * retention sweep, a foreign id) reads as {@link ApprovalMode#ASK} rather than inventing a mode.
 */
@Component
public class RunApprovalModeReaderImpl implements RunApprovalModeReader {

    private final RunRepository runs;

    public RunApprovalModeReaderImpl(RunRepository runs) {
        this.runs = Objects.requireNonNull(runs, "runs");
    }

    @Override
    public ApprovalMode modeOf(UUID runId) {
        if (runId == null) {
            return ApprovalMode.ASK;
        }
        ApprovalMode mode = runs.findById(runId).map(Run::getApprovalMode).orElse(null);
        return mode == null ? ApprovalMode.ASK : mode;
    }
}
