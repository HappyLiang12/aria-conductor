package io.aria.conductor.execution.workflow.dsl;

import java.util.List;
import java.util.Locale;

/**
 * Fan-out declaration of a PARALLEL node. {@code join} is {@code ALL} (default) or
 * {@code ANY}: the parallel node completes once every branch finished, or once the
 * first branch finished (remaining branches are skipped).
 */
public record ParallelSpec(List<BranchSpec> branches, String join) {

    /** Pre-join constructor kept for existing positional callers. */
    public ParallelSpec(List<BranchSpec> branches) {
        this(branches, null);
    }

    public JoinMode joinMode() {
        return JoinMode.from(join);
    }

    public enum JoinMode {
        ALL, ANY;

        static JoinMode from(String value) {
            if (value == null || value.isBlank()) {
                return ALL;
            }
            try {
                return valueOf(value.trim().toUpperCase(Locale.ROOT));
            } catch (IllegalArgumentException e) {
                return ALL;
            }
        }
    }
}
