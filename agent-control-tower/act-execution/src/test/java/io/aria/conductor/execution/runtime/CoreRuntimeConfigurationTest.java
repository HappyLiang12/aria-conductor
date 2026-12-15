package io.aria.conductor.execution.runtime;

import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.common.runtime.WorkspaceMode;
import io.aria.conductor.execution.runtime.core.OrcaCoreAdapter;
import org.junit.jupiter.api.Test;

import java.util.EnumSet;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The production wiring is the Aria 3.0 Orca single-core contract: one core id
 * ({@code orca}) admitted in every placement, and a placeholder adapter that is
 * healthy until the wave-2 runtime is wired.
 */
class CoreRuntimeConfigurationTest {

    @Test
    void theProductionCatalogAdmitsOnlyOrcaInEveryMode() {
        CoreCatalog catalog = new CoreRuntimeConfiguration().coreCatalog();

        assertThat(catalog.coreIds()).containsExactly("orca");
        assertThat(catalog.modesFor("orca"))
                .containsExactlyInAnyOrderElementsOf(EnumSet.allOf(ExecutionMode.class));
        assertThat(catalog.modesFor("opencode")).isEmpty();
        assertThat(catalog.modesFor("qoder")).isEmpty();
    }

    @Test
    void thePlaceholderOrcaAdapterReportsHealthyAndFailsCleanly() {
        OrcaCoreAdapter adapter = new OrcaCoreAdapter();

        assertThat(adapter.coreId()).isEqualTo("orca");
        assertThat(adapter.serviceHealthy()).isTrue();
        assertThat(adapter.capabilities(ExecutionMode.HOST)).isNotNull();
        ExecutionSpec spec = new ExecutionSpec(UUID.randomUUID(), UUID.randomUUID(), "orca",
                ExecutionMode.HOST, null, null, null, null);
        assertThatThrownBy(() -> adapter.launchProfile(spec, null, null))
                .hasMessageContaining("ORCA_RUNTIME_PENDING_W2");
    }

    @Test
    void legacyPersistedCoreIdsAreOwnedByTheOrcaRuntime() {
        CoreCatalog catalog = new CoreRuntimeConfiguration().coreCatalog();
        DefaultAgentExecutionPolicy policy = new DefaultAgentExecutionPolicy(catalog);

        assertThat(policy.normalize(new io.aria.conductor.common.runtime.AgentExecutionSettings(
                "opencode", ExecutionMode.SANDBOX, WorkspaceMode.DIRECT, "C:/repo", null)).coreId())
                .isEqualTo("orca");
        assertThat(policy.normalize(new io.aria.conductor.common.runtime.AgentExecutionSettings(
                "qoder", ExecutionMode.HOST, null, null, null)).coreId())
                .isEqualTo("orca");
        assertThat(policy.normalize(new io.aria.conductor.common.runtime.AgentExecutionSettings(
                null, null, null, null, null)).coreId())
                .isEqualTo("orca");
    }
}
