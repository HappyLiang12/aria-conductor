package io.aria.conductor.mcp;

import io.aria.conductor.common.tool.ToolDescriptor;
import io.aria.conductor.common.tool.ToolPolicy;
import io.aria.conductor.mcp.catalog.ToolCatalog;
import io.aria.conductor.mcp.tools.ToolPolicyRegistry;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The reviewed tool policy (spec §6.1): the classification is explicit in
 * {@link ToolCatalog} — never a naming heuristic — every tool the embedded
 * endpoint registers is covered, an unclassified name stays GATED, and only
 * explicitly classified read-only tools may be allowed automatically. Phase 1:
 * the registry no longer refuses a caller for holding OPERATOR_ONLY; the
 * unified approval policy governs every class by risk tier.
 */
class ToolPolicyRegistryTest {

    private final ToolCatalog catalog = new ToolCatalog();
    private final ToolPolicyRegistry registry = new ToolPolicyRegistry(catalog);

    @Test
    void everyRegisteredMcpToolIsExplicitlyClassified() {
        assertThat(registry.classifiedToolNames())
                .containsExactlyInAnyOrderElementsOf(McpToolInventory.EXPECTED_TOOL_NAMES);
    }

    @Test
    void anUnknownToolNameStaysGated() {
        assertThat(registry.policyOf("not_a_registered_tool")).isEqualTo(ToolPolicy.GATED);
        assertThat(registry.policyOf(null)).isEqualTo(ToolPolicy.GATED);
        assertThat(registry.isAutomaticallyAllowed("not_a_registered_tool")).isFalse();
        assertThat(registry.policyOf("listaz_agent")).isEqualTo(ToolPolicy.GATED);
    }

    /** The registry is a view of the catalog: every entry's policy is the catalog's. */
    @Test
    void everyCatalogEntryIsClassifiedThroughTheCatalog() {
        assertThat(catalog.tools()).allSatisfy(tool ->
                assertThat(registry.policyOf(tool.name()))
                        .as("policy of '%s'", tool.name())
                        .isEqualTo(tool.policy()));
    }

    /** Delegation covers the catalog beyond the registered surface (the native read-only pair). */
    @Test
    void policyOfAlsoAnswersTheCataloguedNativeReadOnlyTools() {
        assertThat(registry.policyOf("WebSearch")).isEqualTo(ToolPolicy.WORKER_READ);
        assertThat(registry.policyOf("WebFetch")).isEqualTo(ToolPolicy.WORKER_READ);
        assertThat(catalog.find("WebSearch")).map(ToolDescriptor::autoApproveRead).contains(true);
    }

    @Test
    void onlyExplicitlyClassifiedReadOnlyToolsAreAutomaticallyAllowed() {
        assertThat(registry.isAutomaticallyAllowed("list_runs")).isTrue();
        assertThat(registry.isAutomaticallyAllowed("get_dashboard_summary")).isTrue();
        assertThat(registry.isAutomaticallyAllowed("housekeeping_scan")).isTrue();
        assertThat(registry.isAutomaticallyAllowed("run_agent")).isFalse();
        assertThat(registry.isAutomaticallyAllowed("store_knowledge")).isFalse();
        assertThat(registry.isAutomaticallyAllowed("decide_approval")).isFalse();
        assertThat(registry.isAutomaticallyAllowed("not_a_registered_tool")).isFalse();
    }

    /**
     * Phase 1 keeps the reviewed OPERATOR_ONLY classification as the catalog's
     * policy axis, but {@code test_llm_provider} is a read (it moves no
     * credential), so it is no longer on the class.
     */
    @Test
    void operatorOnlyClassificationIsExact() {
        assertThat(registry.classifiedToolNames().stream()
                .filter(name -> registry.policyOf(name) == ToolPolicy.OPERATOR_ONLY))
                .containsExactlyInAnyOrder("decide_approval", "retire_agent", "housekeeping_execute",
                        "create_llm_provider", "update_llm_provider", "delete_llm_provider",
                        "activate_llm_provider",
                        "forget_fact", "decide_memory_proposal",
                        "register_remote_mcp_server");
        assertThat(registry.policyOf("test_llm_provider")).isEqualTo(ToolPolicy.WORKER_READ);
    }

    /**
     * R3 Task 3. {@code ask_knowledge} needs an operator decision for every call, so it is none of
     * the three existing classes: not an auto-approved read, not an operator-only bypass and not an
     * unclassified name. Folding it into any of them would either skip the gate or refuse the
     * caller before the gate could ask the operator.
     */
    @Test
    void askIsApprovalRequiredNotAutoApprovedAndNotOperatorOnly() {
        assertThat(registry.policyOf("ask_knowledge")).isEqualTo(ToolPolicy.APPROVAL_REQUIRED);
        assertThat(registry.isAutomaticallyAllowed("ask_knowledge")).isFalse();
        assertThat(registry.isApprovalRequired("ask_knowledge")).isTrue();
        assertThat(registry.isApprovalRequired("list_runs")).isFalse();
    }

    /**
     * An unclassified name is the one class the registry still refuses: unknown
     * tools are never guessed an authority.
     */
    @Test
    void aGatedToolIsRefusedAndAClassifiedToolIsNot() {
        registry.requireClassified("list_runs");
        registry.requireClassified("run_agent");
        registry.requireClassified("decide_approval");
        registry.requireClassified("ask_knowledge");

        assertThatThrownBy(() -> registry.requireClassified("not_a_registered_tool"))
                .isInstanceOf(SecurityException.class)
                .hasMessage("Tool 'not_a_registered_tool' is not classified by the reviewed tool policy; unknown tools stay gated");
    }
}
