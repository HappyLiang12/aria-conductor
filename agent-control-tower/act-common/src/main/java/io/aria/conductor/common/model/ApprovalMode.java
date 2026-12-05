package io.aria.conductor.common.model;

import java.util.Locale;

/**
 * How much approval authority a caller grants for a run or a live socket.
 * {@code ASK} is the default; an unknown or malformed declaration is ask.
 *
 * <p>The live glasses socket keeps its own per-socket semantics: the mode there is
 * timeboxed and never outlives the socket. A dashboard run records the mode on the
 * run row instead, where {@code NULL} means ask and the mode is fixed for the run.
 */
public enum ApprovalMode {
    ASK,
    AUTO,
    FULL;

    /** A declaration is case-insensitive; anything else is ask. */
    public static ApprovalMode parse(String raw) {
        if (raw == null || raw.isBlank()) {
            return ASK;
        }
        try {
            return valueOf(raw.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            return ASK;
        }
    }

    public String wireName() {
        return name().toLowerCase(Locale.ROOT);
    }

    /** Auto and full settle policy-side; ask always surfaces the card. */
    public boolean settlesPolicy() {
        return this != ASK;
    }
}
