package io.aria.conductor.common.runtime;

import java.util.Locale;
import java.util.Set;

/**
 * The single supported execution core id and the normalization of legacy core
 * ids persisted by earlier releases. Existing rows may still carry {@code
 * opencode} or {@code qoder}; admission and read paths resolve those to
 * {@code orca} instead of refusing them.
 */
public final class CoreIds {

    /** The only supported execution core in Aria 3.0 (Orca single-core). */
    public static final String ORCA = "orca";

    private static final Set<String> LEGACY_CORE_IDS = Set.of("opencode", "qoder");

    private CoreIds() {
    }

    /** Whether the raw core id is a legacy core id from a previous release. */
    public static boolean isLegacy(String coreId) {
        return coreId != null && LEGACY_CORE_IDS.contains(coreId.trim().toLowerCase(Locale.ROOT));
    }

    /** Canonical read-side id: null, blank and legacy ids resolve to {@link #ORCA}. */
    public static String canonical(String coreId) {
        if (coreId == null || coreId.isBlank()) {
            return ORCA;
        }
        String trimmed = coreId.trim();
        return isLegacy(trimmed) ? ORCA : trimmed;
    }

    /**
     * Admission normalization: a null selection defaults to {@link #ORCA}, legacy
     * ids map to {@link #ORCA}, and a blank explicit string is left for the policy
     * to refuse (so an explicit empty value is never silently defaulted).
     */
    public static String canonicalForAdmission(String coreId) {
        if (coreId == null) {
            return ORCA;
        }
        if (coreId.isBlank()) {
            return coreId;
        }
        String trimmed = coreId.trim();
        return isLegacy(trimmed) ? ORCA : trimmed;
    }
}
