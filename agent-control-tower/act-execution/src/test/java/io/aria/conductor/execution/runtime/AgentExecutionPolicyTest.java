package io.aria.conductor.execution.runtime;

import io.aria.conductor.common.exception.ActionableIllegalArgumentException;
import io.aria.conductor.common.exception.ErrorSurface;
import io.aria.conductor.common.runtime.AgentExecutionPolicy;
import io.aria.conductor.common.runtime.AgentExecutionSettings;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.common.runtime.WorkspaceMode;
import org.junit.jupiter.api.Test;

import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Admission contract tests for {@link DefaultAgentExecutionPolicy}: omitted values
 * resolve to the documented Orca defaults, legacy persisted core ids
 * ({@code opencode}/{@code qoder}) normalize to {@code orca}, and explicit
 * unknown/unsupported selections are rejected.
 */
class AgentExecutionPolicyTest {

    private static final String UNSUPPORTED_CORE = "Unsupported agent core: ";

    private static CoreCatalog productionCatalog() {
        return new CoreCatalog(Map.of(
                "orca", Set.of(ExecutionMode.HOST, ExecutionMode.SANDBOX, ExecutionMode.REMOTE)));
    }

    private static DefaultAgentExecutionPolicy policy() {
        return new DefaultAgentExecutionPolicy(productionCatalog());
    }

    @Test
    void anExplicitRemovedCoreDoesNotBecomeTheDefault() {
        var request = new AgentExecutionSettings("langchain", ExecutionMode.HOST,
                WorkspaceMode.DIRECT, "C:/repo", null);
        assertThatThrownBy(() -> policy().normalize(request))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Unsupported agent core: langchain. Supported cores: orca."
                        + " Select one in Configure > Runtime.");
    }

    @Test
    void omittedSettingsResolveToTheDocumentedOrcaDefaults() {
        AgentExecutionPolicy policy = policy();

        var normalized = policy.normalize(new AgentExecutionSettings(null, null, null, null, null));

        assertThat(normalized.coreId()).isEqualTo("orca");
        assertThat(normalized.executionMode()).isEqualTo(ExecutionMode.SANDBOX);
        assertThat(normalized.workspaceMode()).isNull();
        assertThat(normalized.workspacePath()).isNull();
        assertThat(normalized.workspaceBaseRef()).isNull();
    }

    @Test
    void legacyCoreIdsNormalizeToOrcaAndKeepTheirMode() {
        var opencodeHost = new AgentExecutionSettings("opencode", ExecutionMode.HOST,
                WorkspaceMode.DIRECT, "C:/repo", null);
        var qoderSandbox = new AgentExecutionSettings("qoder", ExecutionMode.SANDBOX,
                WorkspaceMode.WORKTREE, "C:/projects/example", "main");
        var legacyNullProvider = new AgentExecutionSettings(null, ExecutionMode.HOST,
                WorkspaceMode.WORKTREE, "C:/projects/example", "main");

        assertThat(policy().normalize(opencodeHost).coreId()).isEqualTo("orca");
        assertThat(policy().normalize(opencodeHost).executionMode()).isEqualTo(ExecutionMode.HOST);
        assertThat(policy().normalize(qoderSandbox).coreId()).isEqualTo("orca");
        assertThat(policy().normalize(qoderSandbox).executionMode()).isEqualTo(ExecutionMode.SANDBOX);
        assertThat(policy().normalize(legacyNullProvider).coreId()).isEqualTo("orca");
    }

    @Test
    void explicitOrcaModesAreKeptVerbatim() {
        var host = new AgentExecutionSettings("orca", ExecutionMode.HOST,
                WorkspaceMode.WORKTREE, "C:/projects/example", "main");
        var sandbox = new AgentExecutionSettings("orca", ExecutionMode.SANDBOX,
                WorkspaceMode.DIRECT, "C:/repo", null);
        var remote = new AgentExecutionSettings("orca", ExecutionMode.REMOTE, null, null, null);

        assertThat(policy().normalize(host)).isEqualTo(host);
        assertThat(policy().normalize(sandbox)).isEqualTo(sandbox);
        assertThat(policy().normalize(remote)).isEqualTo(remote);
    }

    @Test
    void anExplicitlyEmptyCoreIdIsRejectedRatherThanDefaulted() {
        assertThatThrownBy(() -> policy().normalize(
                new AgentExecutionSettings("", ExecutionMode.HOST, null, null, null)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Unsupported agent core: . Supported cores: orca."
                        + " Select one in Configure > Runtime.");
    }

    @Test
    void anUnregisteredDefaultCoreIsRejectedRatherThanSubstituted() {
        var policy = new DefaultAgentExecutionPolicy(new CoreCatalog(Map.of(
                "other", Set.of(ExecutionMode.HOST))));

        assertThatThrownBy(() -> policy.normalize(new AgentExecutionSettings(null, null, null, null, null)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage(UNSUPPORTED_CORE + "orca. Supported cores: other."
                        + " Select one in Configure > Runtime.");
    }

    @Test
    void aModeTheCoreDoesNotSupportIsRejectedWithTheExactPair() {
        var policy = new DefaultAgentExecutionPolicy(new CoreCatalog(Map.of(
                "orca", Set.of(ExecutionMode.HOST))));

        assertThatThrownBy(() -> policy.normalize(new AgentExecutionSettings(
                "orca", ExecutionMode.SANDBOX, null, null, null)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Unsupported execution mode: orca/SANDBOX. orca supports: HOST."
                        + " Select the fleet runtime in Configure > Runtime.");
    }

    @Test
    void worktreeWithoutARepositoryPathIsRejectedAndNeverFallsBackToDirect() {
        assertThatThrownBy(() -> policy().normalize(new AgentExecutionSettings(
                "orca", ExecutionMode.HOST, WorkspaceMode.WORKTREE, null, null)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Worktree workspace requires a repository path."
                        + " Edit the agent's workspace settings in Crew.");
        assertThatThrownBy(() -> policy().normalize(new AgentExecutionSettings(
                "orca", ExecutionMode.HOST, WorkspaceMode.WORKTREE, "   ", "main")))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Worktree workspace requires a repository path."
                        + " Edit the agent's workspace settings in Crew.");
    }

    @Test
    void refusalsCarryTheStableRepairIdentity() {
        assertThatThrownBy(() -> policy().normalize(new AgentExecutionSettings(
                "langchain", ExecutionMode.HOST, null, null, null)))
                .isInstanceOfSatisfying(ActionableIllegalArgumentException.class, e -> {
                    assertThat(e.code()).isEqualTo("UNSUPPORTED_AGENT_CORE");
                    assertThat(e.surface()).isEqualTo(ErrorSurface.RUNTIME);
                });
        assertThatThrownBy(() -> new DefaultAgentExecutionPolicy(new CoreCatalog(Map.of(
                "orca", Set.of(ExecutionMode.HOST))))
                .normalize(new AgentExecutionSettings(
                        "orca", ExecutionMode.SANDBOX, null, null, null)))
                .isInstanceOfSatisfying(ActionableIllegalArgumentException.class, e -> {
                    assertThat(e.code()).isEqualTo("UNSUPPORTED_EXECUTION_MODE");
                    assertThat(e.surface()).isEqualTo(ErrorSurface.RUNTIME);
                });
        assertThatThrownBy(() -> policy().normalize(new AgentExecutionSettings(
                "orca", ExecutionMode.HOST, WorkspaceMode.WORKTREE, null, null)))
                .isInstanceOfSatisfying(ActionableIllegalArgumentException.class, e -> {
                    assertThat(e.code()).isEqualTo("WORKSPACE_REPOSITORY_REQUIRED");
                    assertThat(e.surface()).isEqualTo(ErrorSurface.CREW);
                });
    }

    @Test
    void directWithoutAnExplicitlySelectedDirectoryIsRejected() {
        assertThatThrownBy(() -> policy().normalize(new AgentExecutionSettings(
                "orca", ExecutionMode.HOST, WorkspaceMode.DIRECT, null, null)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Direct workspace requires an explicitly selected directory."
                        + " Edit the agent's workspace settings in Crew.");
        assertThatThrownBy(() -> policy().normalize(new AgentExecutionSettings(
                "orca", ExecutionMode.HOST, WorkspaceMode.DIRECT, "  ", null)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Direct workspace requires an explicitly selected directory."
                        + " Edit the agent's workspace settings in Crew.");
    }

    @Test
    void aPathWithoutAWorkspaceModeDefaultsToWorktree() {
        var normalized = policy().normalize(new AgentExecutionSettings(
                "orca", ExecutionMode.HOST, null, "C:/projects/example", "main"));

        assertThat(normalized.workspaceMode()).isEqualTo(WorkspaceMode.WORKTREE);
        assertThat(normalized.workspacePath()).isEqualTo("C:/projects/example");
        assertThat(normalized.workspaceBaseRef()).isEqualTo("main");
    }

    @Test
    void baseRefIsOnlyAcceptedForWorktreeWorkspaces() {
        assertThatThrownBy(() -> policy().normalize(new AgentExecutionSettings(
                "orca", ExecutionMode.HOST, WorkspaceMode.DIRECT, "C:/repo", "main")))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Base ref applies only to a worktree workspace."
                        + " Edit the agent's workspace settings in Crew.");
        assertThatThrownBy(() -> policy().normalize(new AgentExecutionSettings(
                null, ExecutionMode.SANDBOX, null, null, "main")))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Base ref requires a worktree workspace."
                        + " Edit the agent's workspace settings in Crew.");
        assertThatThrownBy(() -> policy().normalize(new AgentExecutionSettings(
                "orca", ExecutionMode.HOST, WorkspaceMode.WORKTREE, "C:/repo", "   ")))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Worktree base ref must not be blank."
                        + " Edit the agent's workspace settings in Crew.");
    }

    @Test
    void normalizationIsIdempotentSoAFrozenBindingIsStable() {
        var first = policy().normalize(new AgentExecutionSettings(
                null, null, null, "C:/projects/example", null));

        assertThat(policy().normalize(first)).isEqualTo(first);
    }

    @Test
    void nullSettingsAreRejected() {
        assertThatThrownBy(() -> policy().normalize(null))
                .isInstanceOf(NullPointerException.class)
                .hasMessage("Agent execution settings are required");
    }

    @Test
    void catalogExposesImmutableCoreIdsAndModes() {
        Map<String, Set<ExecutionMode>> source = new LinkedHashMap<>();
        source.put("orca", new LinkedHashSet<>(Set.of(ExecutionMode.HOST)));
        var catalog = new CoreCatalog(source);
        source.put("late-addition", Set.of(ExecutionMode.SANDBOX));

        assertThat(catalog.coreIds()).containsExactly("orca");
        assertThat(catalog.modesFor("orca")).containsExactly(ExecutionMode.HOST);
        assertThat(catalog.modesFor("opencode")).isEmpty();
        assertThat(catalog.supports("opencode", ExecutionMode.HOST)).isFalse();
        assertThat(catalog.supports(null, ExecutionMode.HOST)).isFalse();
        assertThat(catalog.supports("orca", null)).isFalse();
        assertThatThrownBy(() -> catalog.coreIds().add("late-addition"))
                .isInstanceOf(UnsupportedOperationException.class);
        assertThatThrownBy(() -> catalog.modesFor("orca").add(ExecutionMode.SANDBOX))
                .isInstanceOf(UnsupportedOperationException.class);
    }

    @Test
    void catalogPreservesTheRegistrationOrderOfCoreIds() {
        Map<String, Set<ExecutionMode>> source = new LinkedHashMap<>();
        source.put("orca", Set.of(ExecutionMode.HOST));

        var catalog = new CoreCatalog(source);

        assertThat(catalog.coreIds()).containsExactly("orca");
    }

    @Test
    void catalogRejectsNullAndBlankCoreIds() {
        assertThatThrownBy(() -> new CoreCatalog(null))
                .isInstanceOf(NullPointerException.class)
                .hasMessage("Core modes map is required");
        assertThatThrownBy(() -> new CoreCatalog(Map.of("", Set.of(ExecutionMode.HOST))))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Core id must not be blank");

        Map<String, Set<ExecutionMode>> withNullModes = new HashMap<>();
        withNullModes.put("qoder", null);
        assertThatThrownBy(() -> new CoreCatalog(withNullModes))
                .isInstanceOf(NullPointerException.class)
                .hasMessage("Supported modes are required for core: qoder");
    }
}
