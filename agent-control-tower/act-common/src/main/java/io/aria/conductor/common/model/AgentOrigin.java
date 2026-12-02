package io.aria.conductor.common.model;

/**
 * Provenance of an {@link Agent} row (V84).
 *
 * <p>{@code USER} is the operator-owned default and is never auto-retired by
 * housekeeping. {@code E2E} marks an agent seeded by the automated end-to-end
 * suites: it is ephemeral by contract, carries an expiry, and may be archived
 * automatically once that expiry (or a short grace period) passes. {@code SYSTEM}
 * marks platform-owned rows (for example platform seeds), which may be archived
 * when unhealthy but are never treated as operator data.
 */
public enum AgentOrigin {
    USER,
    E2E,
    SYSTEM
}
