package io.aria.conductor.common.context.weknora;

import java.util.List;

/** Ranked WeKnora hits, or a stable degradation reason when no search can be trusted. */
public record WeKnoraResult(List<WeKnoraHit> hits, String degradedReason) {

    public WeKnoraResult {
        hits = hits == null ? List.of() : List.copyOf(hits);
    }

    public static WeKnoraResult empty() {
        return new WeKnoraResult(List.of(), null);
    }

    public static WeKnoraResult degraded(String reason) {
        return new WeKnoraResult(List.of(), reason);
    }
}
