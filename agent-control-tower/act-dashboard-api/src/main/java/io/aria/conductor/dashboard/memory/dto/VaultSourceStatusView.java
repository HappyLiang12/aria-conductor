package io.aria.conductor.dashboard.memory.dto;

import java.time.Instant;
import java.util.List;

/**
 * One verified read path's real state (QA M2). {@code state} is one of
 * {@code DISABLED} (the feature is off), {@code UNCONFIGURED} (enabled but the
 * endpoint or credential is blank), {@code AVAILABLE} (the last probe answered
 * 2xx) or {@code DEGRADED} (the probe failed). {@code reason} carries the same
 * code the retrieval path itself reports (for example {@code qmd-disabled} or
 * {@code qmd-timeout}) so the UI never has to invent a status.
 */
public record VaultSourceStatusView(
        String id,
        String label,
        boolean enabled,
        String endpoint,
        List<String> collections,
        String state,
        String reason,
        Instant checkedAt) {
}
