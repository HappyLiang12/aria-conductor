package io.aria.conductor.aria.live;

import java.util.Locale;

/**
 * The phone's live approval posture (Phase 5.1). {@code ASK} is the only default; an
 * unknown or malformed declaration is ask. Per socket only: the mode never persists and
 * never outlives the socket it was declared on.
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
