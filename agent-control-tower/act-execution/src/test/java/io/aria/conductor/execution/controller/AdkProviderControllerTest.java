package io.aria.conductor.execution.controller;

import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.execution.adk.AdkSystemProperties;
import io.aria.conductor.execution.runtime.CoreAdapter;
import io.aria.conductor.execution.runtime.CoreAdapters;
import io.aria.conductor.execution.runtime.CoreCapabilities;
import io.aria.conductor.execution.runtime.CoreCatalog;
import io.aria.conductor.execution.runtime.CoreSession;
import io.aria.conductor.execution.runtime.ExecutionSpec;
import io.aria.conductor.execution.runtime.LaunchProfile;
import io.aria.conductor.execution.runtime.PreparedEnvironment;
import io.aria.conductor.execution.runtime.RuntimeHandle;
import io.aria.conductor.execution.runtime.SecretBundle;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.ResponseEntity;

import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Covers {@code GET /api/v1/adk/providers} and {@code GET /api/v1/adk/providers/{id}/health}.
 * The production inventory is the Orca single-core catalog.
 */
@ExtendWith(MockitoExtension.class)
class AdkProviderControllerTest {

    @Mock CoreAdapter orcaAdapter;

    private static CoreCatalog catalogOf(String... coreIds) {
        Map<String, Set<ExecutionMode>> modes = new LinkedHashMap<>();
        for (String coreId : coreIds) {
            modes.put(coreId, EnumSet.allOf(ExecutionMode.class));
        }
        return new CoreCatalog(modes);
    }

    private static CoreAdapters adaptersOf(String... coreIds) {
        List<CoreAdapter> adapters = java.util.Arrays.stream(coreIds)
                .map(AdkProviderControllerTest::anonymousAdapter)
                .collect(Collectors.toList());
        return new CoreAdapters(adapters);
    }

    private static CoreAdapter anonymousAdapter(String coreId) {
        return new CoreAdapter() {
            @Override
            public String coreId() {
                return coreId;
            }

            @Override
            public CoreCapabilities capabilities(ExecutionMode mode) {
                throw new UnsupportedOperationException();
            }

            @Override
            public LaunchProfile launchProfile(ExecutionSpec spec, PreparedEnvironment environment,
                    SecretBundle credentials) {
                throw new UnsupportedOperationException();
            }

            @Override
            public CoreSession open(RuntimeHandle handle, ExecutionSpec spec, SecretBundle credentials) {
                throw new UnsupportedOperationException();
            }
        };
    }

    private static AdkProviderController controller(CoreCatalog catalog, CoreAdapters adapters) {
        return new AdkProviderController(new AdkSystemProperties(), catalog, adapters);
    }

    @Test
    void listProviders_servesExactlyTheProductionOrcaCoreAsDefault() {
        AdkProviderController controller = controller(
                catalogOf("orca"), adaptersOf("orca"));

        ResponseEntity<List<Map<String, Object>>> response = controller.listProviders();

        assertThat(response.getStatusCode().is2xxSuccessful()).isTrue();
        List<Map<String, Object>> body = response.getBody();
        assertThat(body).hasSize(1);
        Map<String, Object> entry = body.get(0);
        assertThat(entry.get("id")).isEqualTo("orca");
        assertThat(entry.get("displayName")).isEqualTo("Orca");
        assertThat(entry.get("supportsTaskExecution")).isEqualTo(true);
        assertThat(entry.get("isDefault")).isEqualTo(true);
    }

    @Test
    void listProviders_reportsCatalogEntriesWithoutAnAdapterAsNonExecutable() {
        AdkProviderController controller = controller(
                catalogOf("orca", "legacy-core"), adaptersOf("orca"));

        ResponseEntity<List<Map<String, Object>>> response = controller.listProviders();

        Map<String, Map<String, Object>> byId = response.getBody().stream()
                .collect(Collectors.toMap(e -> (String) e.get("id"), e -> e));
        assertThat(byId.get("orca").get("supportsTaskExecution")).isEqualTo(true);
        assertThat(byId.get("legacy-core").get("supportsTaskExecution")).isEqualTo(false);
        assertThat(byId.get("legacy-core").get("isDefault")).isEqualTo(false);
    }

    @Test
    void listProviders_fallsBackToCapitalizedIdForUnknownDisplayName() {
        AdkProviderController controller = controller(
                catalogOf("future-core"), adaptersOf("future-core"));

        ResponseEntity<List<Map<String, Object>>> response = controller.listProviders();

        Map<String, Object> entry = response.getBody().get(0);
        assertThat(entry.get("displayName")).isEqualTo("Future-core");
    }

    @Test
    void health_returnsTheAdapterServiceDescriptor() {
        when(orcaAdapter.coreId()).thenReturn("orca");
        when(orcaAdapter.serviceHealthy()).thenReturn(true);
        AdkProviderController controller = controller(
                catalogOf("orca"), new CoreAdapters(List.of(orcaAdapter)));

        ResponseEntity<Map<String, Object>> response = controller.getProviderHealth("orca");

        assertThat(response.getStatusCode().is2xxSuccessful()).isTrue();
        assertThat(response.getBody())
                .containsEntry("providerId", "orca")
                .containsEntry("healthy", true);
        verify(orcaAdapter).serviceHealthy();
    }

    @Test
    void health_returnsUnhealthy_whenServiceProbeFails() {
        when(orcaAdapter.coreId()).thenReturn("orca");
        when(orcaAdapter.serviceHealthy()).thenReturn(false);
        AdkProviderController controller = controller(
                catalogOf("orca"), new CoreAdapters(List.of(orcaAdapter)));

        ResponseEntity<Map<String, Object>> response = controller.getProviderHealth("orca");

        assertThat(response.getStatusCode().is2xxSuccessful()).isTrue();
        assertThat(response.getBody())
                .containsEntry("providerId", "orca")
                .containsEntry("healthy", false);
    }

    @Test
    void health_returnsNotFoundForUnknownProvider() {
        AdkProviderController controller = controller(
                catalogOf("orca"), adaptersOf("orca"));

        ResponseEntity<Map<String, Object>> response = controller.getProviderHealth("nope");

        assertThat(response.getStatusCode().value()).isEqualTo(404);
    }

    @Test
    void health_returnsNotFoundForACatalogEntryWithoutAnAdapter() {
        AdkProviderController controller = controller(
                catalogOf("orca", "ghost-core"), adaptersOf("orca"));

        ResponseEntity<Map<String, Object>> response = controller.getProviderHealth("ghost-core");

        assertThat(response.getStatusCode().value()).isEqualTo(404);
    }
}
