package io.aria.conductor.execution.credential;

import io.aria.conductor.common.model.CoreCredential;
import io.aria.conductor.execution.repository.CoreCredentialRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * The live bridge's pair in {@code core_credentials}: both rows or nothing crosses as a
 * source, the pair is saved atomically, and every read outside {@code resolveFromDb()} is
 * masked.
 */
class LiveCredentialStoreTest {

    private static final String API_KEY = "sk-live-0123456789";
    private static final String WORKSPACE = "ws-singapore-1";
    private static final Instant NOW = Instant.parse("2026-12-13T10:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);

    private final CoreCredentialRepository repository = mock(CoreCredentialRepository.class);
    private final Map<String, CoreCredential> rows = new HashMap<>();
    private final LiveCredentialStore store = new LiveCredentialStore(repository, CLOCK);

    @BeforeEach
    void mapBackedRepository() {
        when(repository.save(any(CoreCredential.class))).thenAnswer(invocation -> {
            CoreCredential row = invocation.getArgument(0);
            rows.put(row.getCoreId(), row);
            return row;
        });
        when(repository.findById(anyString())).thenAnswer(
                invocation -> Optional.ofNullable(rows.get(invocation.getArgument(0))));
        doAnswer(invocation -> rows.remove((String) invocation.getArgument(0)))
                .when(repository).deleteById(anyString());
    }

    @Test
    void putSavesBothRowsUnderFixedIdsAndResolvesThePair() {
        LiveCredentialStore.Metadata metadata = store.put(" " + API_KEY + " ", WORKSPACE + " ");

        assertThat(rows.get(LiveCredentialStore.API_KEY_CORE_ID))
                .extracting(CoreCredential::getEnvironmentVariable, CoreCredential::getValue, CoreCredential::getUpdatedAt)
                .containsExactly("DASHSCOPE_API_KEY", API_KEY, NOW);
        assertThat(rows.get(LiveCredentialStore.WORKSPACE_CORE_ID))
                .extracting(CoreCredential::getEnvironmentVariable, CoreCredential::getValue, CoreCredential::getUpdatedAt)
                .containsExactly("DASHSCOPE_WORKSPACE", WORKSPACE, NOW);
        assertThat(metadata.configured()).isTrue();
        assertThat(metadata.apiKeyMasked()).isEqualTo("****6789");
        assertThat(metadata.workspaceMasked()).isEqualTo("****re-1");
        assertThat(metadata.updatedAt()).isEqualTo(NOW);
        assertThat(metadata.toString()).doesNotContain(API_KEY).doesNotContain(WORKSPACE);
        assertThat(store.resolveFromDb()).contains(Map.of(
                "DASHSCOPE_API_KEY", API_KEY, "DASHSCOPE_WORKSPACE", WORKSPACE));
    }

    @Test
    void aHalfSavedPairIsNotASource() {
        store.put(API_KEY, WORKSPACE);
        rows.remove(LiveCredentialStore.WORKSPACE_CORE_ID);

        assertThat(store.resolveFromDb()).isEmpty();
        LiveCredentialStore.Metadata metadata = store.metadata();
        assertThat(metadata.configured()).isFalse();
        assertThat(metadata.apiKeyMasked()).isEqualTo("****6789");
        assertThat(metadata.workspaceMasked()).isNull();
    }

    @Test
    void aBlankHalfIsTreatedAsAbsent() {
        store.put(API_KEY, WORKSPACE);
        rows.get(LiveCredentialStore.WORKSPACE_CORE_ID).setValue("   ");

        assertThat(store.resolveFromDb()).isEmpty();
        assertThat(store.metadata().configured()).isFalse();
    }

    @Test
    void anEmptyStoreIsNotConfigured() {
        LiveCredentialStore.Metadata metadata = store.metadata();

        assertThat(metadata.configured()).isFalse();
        assertThat(metadata.apiKeyMasked()).isNull();
        assertThat(metadata.workspaceMasked()).isNull();
        assertThat(metadata.updatedAt()).isNull();
        assertThat(store.resolveFromDb()).isEmpty();
    }

    @Test
    void blankValuesAreRejected() {
        assertThatThrownBy(() -> store.put("  ", WORKSPACE))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("An API key is required");
        assertThatThrownBy(() -> store.put(API_KEY, " "))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("A workspace is required");
        assertThat(rows).isEmpty();
    }

    @Test
    void deleteRemovesBothRows() {
        store.put(API_KEY, WORKSPACE);

        store.delete();

        assertThat(rows).isEmpty();
        assertThat(store.resolveFromDb()).isEmpty();
    }

    @Test
    void theMaskNeverShowsMoreThanTheLastFourCharacters() {
        assertThat(LiveCredentialStore.mask("abcd")).isEqualTo("****");
        assertThat(LiveCredentialStore.mask("abcdef")).isEqualTo("****cdef");
        assertThat(LiveCredentialStore.mask(null)).isEqualTo("****");
    }
}
