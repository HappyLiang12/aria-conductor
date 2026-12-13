package io.aria.conductor.execution.credential;

import io.aria.conductor.common.model.CoreCredential;
import io.aria.conductor.execution.repository.CoreCredentialRepository;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;

/**
 * The Aria live bridge's two Qwen credentials, kept in the existing {@code core_credentials}
 * table so no migration is needed (spec L2).
 *
 * <p>Two fixed rows stand in for the pair: {@code aria-live-api-key} carries
 * {@code DASHSCOPE_API_KEY} and {@code aria-live-workspace} carries
 * {@code DASHSCOPE_WORKSPACE}. The pair is configured only when both rows hold a non-blank
 * value; a half-saved pair must not be handed to a child. Values are stored as given (like
 * every other core credential) and every read outside {@link #resolveFromDb()} is masked.
 */
@Service
public class LiveCredentialStore {

    public static final String API_KEY_CORE_ID = "aria-live-api-key";
    public static final String WORKSPACE_CORE_ID = "aria-live-workspace";
    public static final String API_KEY_VARIABLE = "DASHSCOPE_API_KEY";
    public static final String WORKSPACE_VARIABLE = "DASHSCOPE_WORKSPACE";

    private final CoreCredentialRepository credentials;
    private final Clock clock;

    @Autowired
    public LiveCredentialStore(CoreCredentialRepository credentials) {
        this(credentials, Clock.systemUTC());
    }

    /** Test/override seam: explicit clock (no {@code Clock} bean exists in the context). */
    public LiveCredentialStore(CoreCredentialRepository credentials, Clock clock) {
        this.credentials = Objects.requireNonNull(credentials, "Credential repository is required");
        this.clock = Objects.requireNonNull(clock, "Clock is required");
    }

    /** @return both environment keys, or empty when either row is absent or blank */
    public Optional<Map<String, String>> resolveFromDb() {
        String apiKey = value(API_KEY_CORE_ID);
        String workspace = value(WORKSPACE_CORE_ID);
        if (blank(apiKey) || blank(workspace)) {
            return Optional.empty();
        }
        return Optional.of(Map.of(API_KEY_VARIABLE, apiKey, WORKSPACE_VARIABLE, workspace));
    }

    /** Masked metadata safe for REST/UI responses -- never a value. */
    public Metadata metadata() {
        CoreCredential apiKey = row(API_KEY_CORE_ID);
        CoreCredential workspace = row(WORKSPACE_CORE_ID);
        boolean configured = apiKey != null && workspace != null
                && !blank(apiKey.getValue()) && !blank(workspace.getValue());
        Instant updatedAt = latest(apiKey == null ? null : apiKey.getUpdatedAt(),
                workspace == null ? null : workspace.getUpdatedAt());
        return new Metadata(configured,
                apiKey == null ? null : mask(apiKey.getValue()),
                workspace == null ? null : mask(workspace.getValue()),
                updatedAt);
    }

    /** Saves both values as one pair; a blank half is refused so no half-configured pair exists. */
    public Metadata put(String apiKey, String workspace) {
        requireValue(apiKey, "An API key is required");
        requireValue(workspace, "A workspace is required");
        Instant now = clock.instant();
        upsert(API_KEY_CORE_ID, API_KEY_VARIABLE, apiKey.trim(), now);
        upsert(WORKSPACE_CORE_ID, WORKSPACE_VARIABLE, workspace.trim(), now);
        return metadata();
    }

    public void delete() {
        credentials.deleteById(API_KEY_CORE_ID);
        credentials.deleteById(WORKSPACE_CORE_ID);
    }

    /** {@code ****} plus the last four characters; never enough to recover a value. */
    public static String mask(String value) {
        return CoreCredentialService.mask(value);
    }

    private void upsert(String coreId, String environmentVariable, String value, Instant now) {
        CoreCredential row = credentials.findById(coreId)
                .orElseGet(() -> CoreCredential.builder()
                        .coreId(coreId)
                        .environmentVariable(environmentVariable)
                        .createdAt(now)
                        .build());
        row.setEnvironmentVariable(environmentVariable);
        row.setValue(value);
        row.setUpdatedAt(now);
        credentials.save(row);
    }

    private CoreCredential row(String coreId) {
        return credentials.findById(coreId).orElse(null);
    }

    private String value(String coreId) {
        CoreCredential row = row(coreId);
        return row == null ? null : row.getValue();
    }

    private static Instant latest(Instant first, Instant second) {
        if (first == null) {
            return second;
        }
        if (second == null) {
            return first;
        }
        return first.isAfter(second) ? first : second;
    }

    private static void requireValue(String value, String message) {
        if (blank(value)) {
            throw new IllegalArgumentException(message);
        }
    }

    private static boolean blank(String value) {
        return value == null || value.isBlank();
    }

    public record Metadata(boolean configured, String apiKeyMasked, String workspaceMasked, Instant updatedAt) {
    }
}
