package io.aria.conductor.execution.credential;

import io.aria.conductor.common.exception.ActionableIllegalArgumentException;
import io.aria.conductor.common.exception.ErrorSurface;
import io.aria.conductor.common.model.CoreCredential;
import io.aria.conductor.execution.repository.CoreCredentialRepository;
import io.aria.conductor.execution.runtime.SecretBundle;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;

/**
 * Plain credential store for core launches. The run binding freezes the
 * reference ({@code qoder:operator}); resolve() is the single plaintext exit
 * and exists only to build the memory-only SecretBundle for the launch. A
 * missing credential fails admission loudly. Management (put/delete) is a REST
 * operator route that Phase 1 leaves unauthenticated (local operator); reads
 * are masked, the value is never echoed and never logged.
 */
@Service
public class CoreCredentialService {

    /** Reference of the single Qoder runtime credential, recorded in run bindings. */
    public static final String QODER_CREDENTIAL_REFERENCE = "qoder:operator";
    public static final String QODER_CORE_ID = "qoder";

    /** The exact variable the pinned CLI consumes (capability evidence, qoder/HOST). */
    public static final String QODER_ENVIRONMENT_VARIABLE = "QODER_PERSONAL_ACCESS_TOKEN";

    /**
     * Stable marker that tells a rejected saved credential from a transport failure (T53 F3).
     * Under the current Orca/qodercli runtime, an unauthenticated qodercli answers
     * {@code Not Login Please Auth} (auth rejected); the run failure text carries this marker
     * when the run-owned core output shows that rejection, and the credential view names it
     * as the symptom a save cannot pre-empt. It is one constant so the two surfaces cannot drift.
     * Additive only: the REST error envelope's closed {@code errorType} set is untouched.
     */
    public static final String CREDENTIAL_REJECTED_MARKER = "E_CREDENTIAL_REJECTED";

    private final CoreCredentialRepository credentials;
    private final Clock clock;

    @Autowired
    public CoreCredentialService(CoreCredentialRepository credentials) {
        this(credentials, Clock.systemUTC());
    }

    /** Test/override seam: explicit clock (no {@code Clock} bean exists in the context). */
    public CoreCredentialService(CoreCredentialRepository credentials, Clock clock) {
        this.credentials = Objects.requireNonNull(credentials, "Credential repository is required");
        this.clock = Objects.requireNonNull(clock, "Clock is required");
    }

    public SecretBundle resolve(String credentialRef) {
        if (credentialRef == null || credentialRef.isBlank()) {
            throw new IllegalArgumentException("Runtime credential reference is required");
        }
        String coreId = coreIdOf(credentialRef);
        CoreCredential row = credentials.findById(coreId)
                .orElseThrow(() -> new ActionableIllegalArgumentException(
                        "Qoder runtime credential is not configured (" + credentialRef + ")."
                                + " Save a Qoder personal access token in Configure > LLM Providers"
                                + " > Qoder runtime credential (API: PUT /api/v1/cores/qoder/credential),"
                                + " then re-dispatch the run."
                                // F1: a logged-in qoder CLI does not provision the platform,
                                // and the operator needs to be told that once instead of
                                // re-reading the hint while the run keeps failing.
                                + " A qoder CLI login on this machine is not adopted automatically: the"
                                + " platform sends the saved token itself, so save it once even when the CLI"
                                + " already works here.",
                        "RUNTIME_CREDENTIAL_NOT_CONFIGURED", ErrorSurface.LLM_PROVIDERS));
        return new SecretBundle(credentialRef, Map.of(row.getEnvironmentVariable(), row.getValue()));
    }

    /**
     * Non-throwing lookup for launch paths where the credential is optional: returns the
     * stored value for a supported core, or empty when unconfigured, blank, unsupported or
     * unreadable. Never throws and never logs the value.
     */
    public Optional<String> tryResolveValue(String coreId) {
        if (coreId == null || coreId.isBlank() || !QODER_CORE_ID.equals(coreId)) {
            return Optional.empty();
        }
        try {
            return credentials.findById(coreId)
                    .map(CoreCredential::getValue)
                    .map(String::trim)
                    .filter(value -> !value.isBlank());
        } catch (RuntimeException e) {
            return Optional.empty();
        }
    }

    /** Non-throwing variant of {@link #resolve(String)} for optional launch credentials. */
    public Optional<SecretBundle> tryResolve(String credentialRef) {
        if (credentialRef == null || credentialRef.isBlank()) {
            return Optional.empty();
        }
        return tryResolveValue(coreIdOf(credentialRef))
                .map(value -> new SecretBundle(credentialRef,
                        Map.of(QODER_ENVIRONMENT_VARIABLE, value)));
    }

    public MaskedMetadata put(String coreId, String value) {
        requireSupportedCore(coreId);
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException("A runtime credential value is required");
        }
        Instant now = clock.instant();
        CoreCredential row = credentials.findById(coreId)
                .orElseGet(() -> CoreCredential.builder()
                        .coreId(coreId)
                        .environmentVariable(QODER_ENVIRONMENT_VARIABLE)
                        .createdAt(now)
                        .build());
        row.setValue(value.trim());
        row.setUpdatedAt(now);
        credentials.save(row);
        return metadata(coreId);
    }

    public MaskedMetadata metadata(String coreId) {
        requireSupportedCore(coreId);
        return credentials.findById(coreId)
                .map(row -> new MaskedMetadata(credentialRefOf(row.getCoreId()), row.getCoreId(),
                        row.getEnvironmentVariable(), true, mask(row.getValue()), row.getUpdatedAt()))
                .orElseGet(() -> new MaskedMetadata(credentialRefOf(coreId), coreId,
                        QODER_ENVIRONMENT_VARIABLE, false, null, null));
    }

    public void delete(String coreId) {
        requireSupportedCore(coreId);
        credentials.deleteById(coreId);
    }

    /** Only the pinned Qoder core has a platform credential; anything else is a client error. */
    private static void requireSupportedCore(String coreId) {
        if (!QODER_CORE_ID.equals(coreId)) {
            throw new IllegalArgumentException("Unsupported core credential: " + coreId);
        }
    }

    private static String coreIdOf(String credentialRef) {
        int colon = credentialRef.indexOf(':');
        return colon < 0 ? credentialRef : credentialRef.substring(0, colon);
    }

    private static String credentialRefOf(String coreId) {
        return QODER_CORE_ID.equals(coreId) ? QODER_CREDENTIAL_REFERENCE : "";
    }

    static String mask(String value) {
        if (value == null || value.length() <= 4) {
            return "****";
        }
        return "****" + value.substring(value.length() - 4);
    }

    /** Masked credential metadata safe for REST/UI responses -- never the value. */
    public record MaskedMetadata(String credentialRef, String coreId, String environmentVariable,
            boolean configured, String maskedSecret, Instant updatedAt) {
    }
}
