package io.aria.conductor.execution.controller;

import io.aria.conductor.execution.credential.CoreCredentialService;
import io.aria.conductor.execution.credential.CredentialProbe;
import io.aria.conductor.execution.runtime.SecretBundle;
import io.aria.conductor.execution.runtime.core.OrcaHttpClient;
import io.aria.conductor.execution.security.CredentialRedactor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Plain core credential surface (2026-10-05 simplification; Phase 1: no human
 * authentication, every REST route executes directly as the local operator) and
 * llm-config-style masked reads. The stored value is never returned and never
 * logged; the bounded test stays an explicit, never-polled endpoint with an
 * honest 503 when no probe is wired.
 */
@Slf4j
@RestController
@RequestMapping("/api/v1/cores/{coreId}/credential")
public class CoreCredentialController {

    /** Bound of the single credential-test call; one prompt, one timeout. */
    public static final Duration TEST_TIMEOUT = Duration.ofSeconds(20);

    /** Fixed rejection when no credential value was supplied; contains no request data. */
    static final String CREDENTIAL_REQUIRED_MESSAGE = "A runtime credential value is required";

    /**
     * Flat view of this surface: the masked metadata plus whether this build can
     * actually run the bounded test. The test capability is a property of the
     * wiring -- a {@link CredentialProbe} may simply not exist in the deployed
     * component -- so the dashboard can state it instead of offering a call that
     * can only be refused. No credential value is part of the view.
     * <p>
     * T53 F3 (live bar): {@code testSupported:false} alone left the operator with no explanation
     * of why a bad token cannot be caught at save time. {@code testUnavailableReason} states the
     * capability limit and names the marker a rejected credential produces on the next run. It is
     * null exactly when a probe is wired, so {@code testSupported} and the reason cannot disagree.
     */
    public record CoreCredentialView(String credentialRef, String coreId, String environmentVariable,
            boolean configured, String maskedSecret, Instant updatedAt, boolean testSupported,
            String testUnavailableReason, Boolean runtimeSynced, Integer discoveredModelCount,
            String runtimeSyncError) {

        /**
         * Why a real save-time test is unavailable without the run-owned core runtime. Evidence:
         * the pinned Qoder CLI only consumes the token when it starts a run-owned core, so
         * validating it means dispatching a run -- not a token-only check. An unauthenticated
         * qodercli answers "Not Login Please Auth" (auth rejected), which the failed run reports
         * with the marker below.
         */
        static final String NO_PROBE_REASON = "Save-time validation is unavailable: the pinned Qoder CLI"
                + " only validates the token when it starts a run-owned core, which requires"
                + " dispatching a run. A rejected saved credential is reported on the next run"
                + " with the marker " + CoreCredentialService.CREDENTIAL_REJECTED_MARKER + ".";

        static CoreCredentialView of(CoreCredentialService.MaskedMetadata metadata, boolean testSupported) {
            return of(metadata, testSupported, null, null, null);
        }

        static CoreCredentialView of(CoreCredentialService.MaskedMetadata metadata, boolean testSupported,
                Boolean runtimeSynced, Integer discoveredModelCount, String runtimeSyncError) {
            return new CoreCredentialView(metadata.credentialRef(), metadata.coreId(),
                    metadata.environmentVariable(), metadata.configured(), metadata.maskedSecret(),
                    metadata.updatedAt(), testSupported, testSupported ? null : NO_PROBE_REASON,
                    runtimeSynced, discoveredModelCount, runtimeSyncError);
        }
    }

    private final CoreCredentialService credentials;
    private final CredentialProbe probe;
    private final Duration testTimeout;
    private final OrcaHttpClient orcaClient;

    /** Production wiring: no probe exists until the Orca runtime supplies one. */
    @Autowired
    public CoreCredentialController(CoreCredentialService credentials,
            ObjectProvider<CredentialProbe> credentialProbe,
            ObjectProvider<OrcaHttpClient> orcaClientProvider) {
        this(credentials, credentialProbe.getIfAvailable(), TEST_TIMEOUT,
                orcaClientProvider == null ? null : orcaClientProvider.getIfAvailable());
    }

    /** Test/override seam: explicit probe and test timeout. */
    public CoreCredentialController(CoreCredentialService credentials,
            CredentialProbe probe, Duration testTimeout) {
        this(credentials, probe, testTimeout, null);
    }

    /** Test/override seam: explicit probe, test timeout and runtime client. */
    public CoreCredentialController(CoreCredentialService credentials,
            CredentialProbe probe, Duration testTimeout, OrcaHttpClient orcaClient) {
        this.credentials = credentials;
        this.probe = probe;
        this.testTimeout = testTimeout;
        this.orcaClient = orcaClient;
    }

    @GetMapping
    public ResponseEntity<Object> getCredential(@PathVariable String coreId) {
        try {
            return ResponseEntity.ok(CoreCredentialView.of(credentials.metadata(coreId), probe != null));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        }
    }

    @PutMapping
    public ResponseEntity<Object> putCredential(@PathVariable String coreId,
            @RequestBody(required = false) String rawBody) {
        if (rawBody == null || rawBody.isBlank()) {
            return ResponseEntity.badRequest().body(Map.of("error", CREDENTIAL_REQUIRED_MESSAGE));
        }
        // The body is read as a raw string and handed to the store as given: no
        // JSON parse step whose exception message could carry body content into
        // the logs. The secret is intentionally absent from this log line and
        // from the response.
        try {
            String trimmed = rawBody.trim();
            CoreCredentialService.MaskedMetadata masked = credentials.put(coreId, trimmed);
            log.info("Core credential for {} replaced", coreId);
            if (orcaClient != null && CoreCredentialService.QODER_CORE_ID.equals(coreId)) {
                try {
                    OrcaHttpClient.QoderSyncResult result = orcaClient.syncQoderCredential(trimmed);
                    return ResponseEntity.ok(CoreCredentialView.of(masked, probe != null,
                            result.synced(), result.modelCount(), result.error()));
                } catch (RuntimeException e) {
                    String safeError = safeSyncError(e, trimmed);
                    log.warn("Core credential for {} saved but runtime sync failed: {}",
                            coreId, safeError);
                    return ResponseEntity.ok(CoreCredentialView.of(masked, probe != null,
                            false, null, safeError));
                }
            }
            return ResponseEntity.ok(CoreCredentialView.of(masked, probe != null));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        }
    }

    private static String safeSyncError(RuntimeException error, String token) {
        String redacted = CredentialRedactor.redact(error.getMessage());
        if (redacted == null) {
            redacted = "";
        }
        if (token != null && !token.isEmpty()) {
            redacted = redacted.replace(token, CredentialRedactor.MASK);
        }
        return redacted.isBlank() ? "runtime credential sync failed" : redacted;
    }

    @DeleteMapping
    public ResponseEntity<Object> deleteCredential(@PathVariable String coreId) {
        try {
            credentials.delete(coreId);
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        }
        if (orcaClient != null && CoreCredentialService.QODER_CORE_ID.equals(coreId)) {
            try {
                orcaClient.deleteQoderCredential();
            } catch (RuntimeException e) {
                log.warn("Core credential for {} deleted but runtime cleanup failed: {}",
                        coreId, CredentialRedactor.redact(e.getMessage()));
            }
        }
        return ResponseEntity.noContent().build();
    }

    /**
     * Explicit bounded credential test (never part of readiness polling). One
     * bounded call is delegated to the wired probe; when no probe exists no
     * call is made and the caller gets an honest 503 rather than a fabricated
     * result.
     */
    @PostMapping("/test")
    public ResponseEntity<Object> testCredential(@PathVariable String coreId) {
        boolean configured;
        try {
            configured = credentials.metadata(coreId).configured();
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        }
        if (!configured) {
            return ResponseEntity.status(HttpStatus.CONFLICT)
                    .body(Map.of(
                            "error", "Qoder runtime credential is not configured."
                                    + " Save one in Configure > LLM Providers > Qoder runtime credential,"
                                    + " then test again.",
                            "code", "RUNTIME_CREDENTIAL_NOT_CONFIGURED",
                            "surface", "LLM_PROVIDERS"));
        }
        if (probe == null) {
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(Map.of(
                    "tested", false,
                    "reason", "The bounded Qoder credential test requires the run-owned core"
                            + " (Orca/qodercli), which is not wired in this component;"
                            + " no model call was made."));
        }
        SecretBundle credential = credentials.resolve(CoreCredentialService.QODER_CREDENTIAL_REFERENCE);
        CredentialProbe.CredentialTestOutcome outcome = probe.test(credential, testTimeout);
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("tested", true);
        response.put("authenticated", outcome.authenticated());
        response.put("model", outcome.model());
        response.put("detail", outcome.detail());
        response.put("usage", outcome.usage());
        response.put("costDisclosure", "One bounded prompt through the pinned core with the configured"
                + " credential; only provider-reported usage is reported, and unknown usage stays unknown.");
        return ResponseEntity.ok(response);
    }
}
