package io.aria.conductor.aria.live;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.execution.credential.LiveCredentialStore;
import io.aria.conductor.test.WebMvcTestBase;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.test.web.servlet.MockMvc;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Phase 3.1: the browser reads where the live credentials come from and saves or clears the
 * database pair. Neither a key nor a workspace ever crosses this surface raw.
 */
class LiveCredentialControllerTest extends WebMvcTestBase {

    private static final String API_KEY = "sk-live-0123456789";
    private static final String WORKSPACE = "ws-singapore-1";
    private static final Instant NOW = Instant.parse("2026-12-13T10:00:00Z");

    @TempDir
    Path dir;

    private final ObjectMapper json = new ObjectMapper();

    @Test
    void getReportsTheSavedPairMasked() throws Exception {
        LiveCredentialStore store = mock(LiveCredentialStore.class);
        when(store.resolveFromDb()).thenReturn(Optional.of(Map.of(
                "DASHSCOPE_API_KEY", API_KEY, "DASHSCOPE_WORKSPACE", WORKSPACE)));
        when(store.metadata()).thenReturn(
                new LiveCredentialStore.Metadata(true, "****6789", "****re-1", NOW));

        MockMvc mvc = mvc(credentials(store, Map.of()), store);

        mvc.perform(get("/api/v1/aria/live/credentials"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.configured").value(true))
                .andExpect(jsonPath("$.source").value("db"))
                .andExpect(jsonPath("$.apiKeyMasked").value("****6789"))
                .andExpect(jsonPath("$.workspaceMasked").value("****re-1"))
                .andExpect(jsonPath("$.updatedAt").exists())
                .andExpect(jsonPath("$.apiKey").doesNotExist())
                .andExpect(jsonPath("$.workspace").doesNotExist());
    }

    @Test
    void getNamesTheEnvironmentWhenTheDatabaseHasNoPair() throws Exception {
        LiveCredentialStore store = storeWithoutPair();

        MockMvc mvc = mvc(credentials(store, Map.of(
                "DASHSCOPE_API_KEY", API_KEY, "DASHSCOPE_WORKSPACE", WORKSPACE)), store);

        mvc.perform(get("/api/v1/aria/live/credentials"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.configured").value(true))
                .andExpect(jsonPath("$.source").value("env"))
                .andExpect(jsonPath("$.apiKeyMasked").value("****6789"))
                .andExpect(jsonPath("$.workspaceMasked").value("****re-1"))
                .andExpect(jsonPath("$.updatedAt").doesNotExist());
        verify(store, never()).metadata();
    }

    @Test
    void getNamesTheLegacyFileWhenNothingElseAnswers() throws Exception {
        Path file = credentialsFile("DASHSCOPE_API_KEY=" + API_KEY + "\nDASHSCOPE_WORKSPACE=" + WORKSPACE + "\n");
        LiveCredentialStore store = storeWithoutPair();
        LiveProperties properties = properties(file);
        LiveCredentials credentials = new LiveCredentials(properties, store, name -> null);

        MockMvc mvc = mockMvcFor(new LiveCredentialController(credentials, store, json));

        mvc.perform(get("/api/v1/aria/live/credentials"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.configured").value(true))
                .andExpect(jsonPath("$.source").value("file"))
                .andExpect(jsonPath("$.apiKeyMasked").value("****6789"))
                .andExpect(jsonPath("$.workspaceMasked").value("****re-1"));
    }

    @Test
    void getReportsNoneWhenNoSourceIsConfigured() throws Exception {
        LiveCredentialStore store = storeWithoutPair();
        LiveProperties properties = properties(dir.resolve("absent.env"));
        LiveCredentials credentials = new LiveCredentials(properties, store, name -> null);

        MockMvc mvc = mockMvcFor(new LiveCredentialController(credentials, store, json));

        mvc.perform(get("/api/v1/aria/live/credentials"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.configured").value(false))
                .andExpect(jsonPath("$.source").value("none"))
                .andExpect(jsonPath("$.apiKeyMasked").doesNotExist())
                .andExpect(jsonPath("$.workspaceMasked").doesNotExist())
                .andExpect(jsonPath("$.updatedAt").doesNotExist());
    }

    @Test
    void putSavesThePairAndReturnsTheMaskedMetadata() throws Exception {
        LiveCredentialStore store = storeWithoutPair();
        when(store.put(API_KEY, WORKSPACE)).thenReturn(
                new LiveCredentialStore.Metadata(true, "****6789", "****re-1", NOW));

        MockMvc mvc = mvc(credentials(store, Map.of()), store);

        mvc.perform(put("/api/v1/aria/live/credentials")
                        .contentType("application/json")
                        .content(json.writeValueAsString(Map.of("apiKey", API_KEY, "workspace", WORKSPACE))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.configured").value(true))
                .andExpect(jsonPath("$.source").value("db"))
                .andExpect(jsonPath("$.apiKeyMasked").value("****6789"))
                .andExpect(jsonPath("$.workspaceMasked").value("****re-1"));

        verify(store).put(API_KEY, WORKSPACE);
    }

    @Test
    void putRejectsABlankValueWithoutSaving() throws Exception {
        LiveCredentialStore store = storeWithoutPair();
        MockMvc mvc = mvc(credentials(store, Map.of()), store);

        mvc.perform(put("/api/v1/aria/live/credentials")
                        .contentType("application/json")
                        .content(json.writeValueAsString(Map.of("apiKey", " ", "workspace", WORKSPACE))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value(LiveCredentialController.REQUIRED_MESSAGE));

        mvc.perform(put("/api/v1/aria/live/credentials")
                        .contentType("application/json")
                        .content("{\"apiKey\":\"" + API_KEY + "\"}"))
                .andExpect(status().isBadRequest());

        mvc.perform(put("/api/v1/aria/live/credentials"))
                .andExpect(status().isBadRequest());

        verify(store, never()).put(org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.anyString());
    }

    @Test
    void deleteRemovesTheSavedPairAndReturns204() throws Exception {
        LiveCredentialStore store = storeWithoutPair();

        MockMvc mvc = mvc(credentials(store, Map.of()), store);

        mvc.perform(delete("/api/v1/aria/live/credentials"))
                .andExpect(status().isNoContent());

        verify(store).delete();
    }

    private MockMvc mvc(LiveCredentials credentials, LiveCredentialStore store) {
        return mockMvcFor(new LiveCredentialController(credentials, store, json));
    }

    private static LiveCredentials credentials(LiveCredentialStore store, Map<String, String> environment) {
        return new LiveCredentials(properties(null), store, environment::get);
    }

    private static LiveProperties properties(Path file) {
        return new LiveProperties(true, null, file == null ? null : file.toString(), "", 0, 0, false,
                null, null, 0, 0, 0, 0, null);
    }

    private static LiveCredentialStore storeWithoutPair() {
        LiveCredentialStore store = mock(LiveCredentialStore.class);
        when(store.resolveFromDb()).thenReturn(Optional.empty());
        return store;
    }

    private Path credentialsFile(String body) throws Exception {
        Path file = Files.createTempFile(dir, "qwen-live", ".env");
        Files.writeString(file, body);
        try {
            Files.setPosixFilePermissions(file, PosixFilePermissions.fromString("rw-------"));
        } catch (UnsupportedOperationException e) {
            // A Windows volume has no POSIX mode: the loader skips the check there too.
        }
        return file;
    }
}
