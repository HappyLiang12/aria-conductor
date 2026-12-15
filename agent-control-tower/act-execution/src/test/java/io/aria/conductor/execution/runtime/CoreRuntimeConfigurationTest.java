package io.aria.conductor.execution.runtime;

import io.aria.conductor.agent.repository.LlmProviderRepository;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.common.runtime.WorkspaceMode;
import io.aria.conductor.execution.git.GitTokenSource;
import io.aria.conductor.execution.llm.LlmProperties;
import io.aria.conductor.execution.repository.ToolCallRepository;
import io.aria.conductor.execution.runtime.core.OrcaCoreAdapter;
import io.aria.conductor.execution.runtime.core.OrcaHttpClient;
import io.aria.conductor.execution.runtime.core.OrcaProperties;
import org.junit.jupiter.api.Test;

import java.util.EnumSet;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * The production wiring is the Aria 3.0 Orca single-core contract: one core id
 * ({@code orca}) admitted in every placement, backed by the split orca-runtime
 * HTTP control plane.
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
    void theOrcaAdapterProbesTheRuntimeHealthAndBuildsARemoteLaunchProfile() {
        OrcaHttpClient client = mock(OrcaHttpClient.class);
        when(client.health()).thenReturn(new OrcaHttpClient.Health(true, true, "1.0.0", true));
        LlmProviderRepository providers = mock(LlmProviderRepository.class);
        when(providers.findByActiveTrue()).thenReturn(Optional.empty());
        OrcaCoreAdapter adapter = new OrcaCoreAdapter(client, new OrcaProperties(), providers,
                new LlmProperties(), (GitTokenSource) () -> null, mock(ToolCallRepository.class));
        PreparedEnvironment environment = new PreparedEnvironment(UUID.randomUUID(), ExecutionMode.HOST,
                "orca-1", "/orca-workspaces/runs/1", "/tmp/config", null);

        assertThat(adapter.coreId()).isEqualTo("orca");
        assertThat(adapter.serviceHealthy()).isTrue();
        assertThat(adapter.capabilities(ExecutionMode.HOST)).isNotNull();
        ExecutionSpec spec = new ExecutionSpec(UUID.randomUUID(), UUID.randomUUID(), "orca",
                ExecutionMode.HOST, null, null, null, null);
        LaunchProfile profile = adapter.launchProfile(spec, environment, null);
        assertThat(profile.argv()).isNotEmpty();
        assertThat(profile.workingDirectory()).isEqualTo("/orca-workspaces/runs/1");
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
