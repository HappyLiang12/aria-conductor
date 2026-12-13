package io.aria.conductor.aria.live;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.execution.credential.LiveCredentialStore;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.time.Instant;
import java.util.Map;

/**
 * The browser's view of the live bridge credentials (Phase 3.1), at
 * {@code /api/v1/aria/live/credentials}.
 *
 * <p>The read names the source in force (the saved pair, the environment, the legacy file or
 * none) and masks both values; neither a key nor a workspace ever crosses this surface. A
 * save writes the pair to {@code core_credentials} through {@link LiveCredentialStore} and a
 * delete removes it, after which the environment and file fallbacks answer again.
 */
@RestController
@RequestMapping("/api/v1/aria/live/credentials")
public class LiveCredentialController {

    static final String REQUIRED_MESSAGE = "An API key and workspace are required";

    private final LiveCredentials credentials;
    private final LiveCredentialStore store;
    private final ObjectMapper json;

    @Autowired
    public LiveCredentialController(LiveCredentials credentials, LiveCredentialStore store, ObjectMapper json) {
        this.credentials = credentials;
        this.store = store;
        this.json = json;
    }

    /** Masked credentials plus where they came from; never a raw value. */
    public record LiveCredentialView(boolean configured, String source, String workspaceMasked,
            String apiKeyMasked, Instant updatedAt) {
    }

    @GetMapping
    public LiveCredentialView get() {
        LiveCredentials.Resolved resolved = credentials.resolve();
        return switch (resolved.source()) {
            case DB -> {
                LiveCredentialStore.Metadata metadata = store.metadata();
                yield new LiveCredentialView(metadata.configured(), "db", metadata.workspaceMasked(),
                        metadata.apiKeyMasked(), metadata.updatedAt());
            }
            case ENV -> masked("env", resolved);
            case FILE -> masked("file", resolved);
            case NONE -> new LiveCredentialView(false, "none", null, null, null);
        };
    }

    /**
     * The body is read as a raw string handed to Jackson here, not as a bound record: a
     * binding failure's exception text can quote the body, and the body holds the key. The
     * rejection message is fixed and the value is never logged.
     */
    @PutMapping
    public ResponseEntity<Object> put(@RequestBody(required = false) String rawBody) {
        if (rawBody == null || rawBody.isBlank()) {
            return badRequest();
        }
        JsonNode body;
        try {
            body = json.readTree(rawBody);
        } catch (IOException e) {
            return badRequest();
        }
        String apiKey = text(body, "apiKey");
        String workspace = text(body, "workspace");
        if (blank(apiKey) || blank(workspace)) {
            return badRequest();
        }
        LiveCredentialStore.Metadata metadata = store.put(apiKey, workspace);
        return ResponseEntity.ok(new LiveCredentialView(metadata.configured(), "db",
                metadata.workspaceMasked(), metadata.apiKeyMasked(), metadata.updatedAt()));
    }

    @DeleteMapping
    public ResponseEntity<Void> delete() {
        store.delete();
        return ResponseEntity.noContent().build();
    }

    private static LiveCredentialView masked(String source, LiveCredentials.Resolved resolved) {
        return new LiveCredentialView(true, source,
                LiveCredentialStore.mask(resolved.values().get(LiveCredentials.WORKSPACE)),
                LiveCredentialStore.mask(resolved.values().get(LiveCredentials.API_KEY)),
                null);
    }

    private static ResponseEntity<Object> badRequest() {
        return ResponseEntity.badRequest().body(Map.of("error", REQUIRED_MESSAGE));
    }

    private static String text(JsonNode body, String field) {
        JsonNode value = body == null ? null : body.get(field);
        return value == null || !value.isTextual() ? null : value.asText();
    }

    private static boolean blank(String value) {
        return value == null || value.isBlank();
    }
}
