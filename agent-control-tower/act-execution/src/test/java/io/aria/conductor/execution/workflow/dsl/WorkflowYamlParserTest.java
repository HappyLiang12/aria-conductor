package io.aria.conductor.execution.workflow.dsl;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class WorkflowYamlParserTest {

    private final WorkflowYamlParser parser = new WorkflowYamlParser();

    @Test
    void parsesAFullDeclarativeWorkflow() {
        WorkflowSpec spec = parser.parse(YamlFixtures.fullWorkflow());

        assertThat(spec.slug()).isEqualTo("quote-to-order");
        assertThat(spec.name()).isEqualTo("Quote to Order");
        assertThat(spec.category()).isEqualTo(WorkflowCategory.PA);
        assertThat(spec.version()).isEqualTo(1);
        assertThat(spec.entry()).isEqualTo("intake");
        assertThat(spec.inputs()).hasSize(2);
        assertThat(spec.inputs().get(1).name()).isEqualTo("priority");
        assertThat(spec.inputs().get(1).defaultValue()).isEqualTo("normal");
        assertThat(spec.inputs().get(1).options()).containsExactly("normal", "urgent");

        assertThat(spec.nodes()).hasSize(8);
        NodeSpec review = node(spec, "review");
        assertThat(review.kind()).isEqualTo(NodeKind.GATE);
        assertThat(review.gate().mode()).isEqualTo(GateMode.SELECT_OPTION);
        assertThat(review.gate().options()).containsExactly("approve", "revise");
        RouteSpec revise = review.routes().get(1);
        assertThat(revise.when()).isEqualTo("decision == \"revise\"");
        assertThat(revise.gotoTarget()).isEqualTo("draft-quote");
        assertThat(revise.maxAttempts()).isEqualTo(3);
        assertThat(revise.onExhausted()).isEqualTo("END");

        NodeSpec notify = node(spec, "notify");
        assertThat(notify.kind()).isEqualTo(NodeKind.PARALLEL);
        assertThat(notify.parallel().branches()).hasSize(2);
        assertThat(notify.parallel().branches().get(1).nodes()).containsExactly("sync-crm");
    }

    @Test
    void parsesAgentMcpServersAllowlist() {
        String yaml = """
                slug: mcp-agent
                name: MCP Agent
                category: CUSTOM
                entry: a
                nodes:
                  - id: a
                    kind: AGENT
                    agent: worker
                    mcp_servers:
                      - tools
                      - homelab
                """;

        WorkflowSpec spec = parser.parseAndValidate(yaml);

        assertThat(spec.nodes().get(0).mcpServers()).containsExactly("tools", "homelab");
    }

    @Test
    void parsesAgentOrcaRoutingOverrides() {
        String yaml = """
                slug: orca-routed
                name: Orca Routed
                category: DEV
                entry: a
                nodes:
                  - id: a
                    kind: AGENT
                    agent: worker
                    orca_agent: opencode
                    model: oc-model-1
                    effort: high
                    worktree: wt-1
                """;

        WorkflowSpec spec = parser.parseAndValidate(yaml);
        NodeSpec node = spec.nodes().get(0);

        assertThat(node.orcaAgent()).isEqualTo("opencode");
        assertThat(node.model()).isEqualTo("oc-model-1");
        assertThat(node.effort()).isEqualTo("high");
        assertThat(node.worktree()).isEqualTo("wt-1");
    }

    @Test
    void parsesCamelCaseAliasesForBoundedRoutes() {
        WorkflowSpec spec = parser.parse(YamlFixtures.cycleWithCamelCaseAliases());

        RouteSpec route = node(spec, "review").routes().get(0);
        assertThat(route.maxAttempts()).isEqualTo(2);
        assertThat(route.onExhausted()).isEqualTo("END");
    }

    @Test
    void rejectsUnknownTopLevelField() {
        assertThatThrownBy(() -> parser.parse(YamlFixtures.fullWorkflow() + "retry_policy: aggressive\n"))
                .isInstanceOf(WorkflowParseException.class)
                .hasMessageContaining("retry_policy")
                .hasMessageNotContaining("io.aria.conductor");
    }

    @Test
    void rejectsUnknownNodeField() {
        String yaml = """
                slug: strict
                name: Strict
                category: CUSTOM
                entry: a
                nodes:
                  - id: a
                    kind: AGENT
                    agent: worker
                    shell_command: rm -rf /
                """;

        assertThatThrownBy(() -> parser.parse(yaml))
                .isInstanceOf(WorkflowParseException.class)
                .hasMessageContaining("shell_command");
    }

    @Test
    void rejectsInlineScriptKeysAnywhereInTheDocument() {
        for (String forbidden : List.of("script", "python", "js", "bash", "exec", "eval", "code")) {
            String yaml = """
                    slug: unsafe
                    name: Unsafe
                    category: CUSTOM
                    entry: a
                    nodes:
                      - id: a
                        kind: AGENT
                        agent: worker
                        %s: print('nope')
                    """.formatted(forbidden);

            assertThatThrownBy(() -> parser.parse(yaml))
                    .as("inline key %s must be rejected", forbidden)
                    .isInstanceOf(WorkflowParseException.class)
                    .hasMessageContaining(forbidden)
                    .hasMessageContaining("not allowed");
        }
    }

    @Test
    void rejectsAnUnknownNodeKind() {
        String yaml = """
                slug: kinds
                name: Kinds
                category: CUSTOM
                entry: a
                nodes:
                  - id: a
                    kind: SHELL
                """;

        assertThatThrownBy(() -> parser.parse(yaml))
                .isInstanceOf(WorkflowParseException.class)
                .hasMessageContaining("invalid workflow YAML")
                .hasMessageContaining("Invalid node kind 'SHELL'")
                .hasMessageContaining("Allowed values: AGENT, TOOL, GATE, REPORT, PARALLEL, SUBWORKFLOW")
                .hasMessageNotContaining("io.aria.conductor");
    }

    @Test
    void rejectsUnknownCategoryAndGateModeWithAllowedSimpleNames() {
        String badCategory = """
                slug: cat
                name: Cat
                category: BOGUS
                entry: a
                nodes:
                  - id: a
                    kind: AGENT
                    agent: worker
                """;
        assertThatThrownBy(() -> parser.parse(badCategory))
                .isInstanceOf(WorkflowParseException.class)
                .hasMessageContaining("Invalid workflow category 'BOGUS'")
                .hasMessageContaining("Allowed values: PA, FACTORY, DEV, HOMELAB, CUSTOM")
                .hasMessageNotContaining("io.aria.conductor");

        String badGateMode = """
                slug: gate
                name: Gate
                category: CUSTOM
                entry: a
                nodes:
                  - id: a
                    kind: GATE
                    gate:
                      mode: BOGUS
                """;
        assertThatThrownBy(() -> parser.parse(badGateMode))
                .isInstanceOf(WorkflowParseException.class)
                .hasMessageContaining("Invalid gate mode 'BOGUS'")
                .hasMessageContaining("Allowed values: APPROVE_REJECT, SELECT_OPTION, INPUT_FORM")
                .hasMessageNotContaining("io.aria.conductor");
    }

    @Test
    void rejectsEmptyAndMalformedYaml() {
        assertThatThrownBy(() -> parser.parse(""))
                .isInstanceOf(WorkflowParseException.class)
                .hasMessageContaining("empty");
        assertThatThrownBy(() -> parser.parse("nodes: [unterminated"))
                .isInstanceOf(WorkflowParseException.class)
                .hasMessageContaining("invalid workflow YAML");
    }

    @Test
    void parsesStructuredDecisionGateFields() {
        String yaml = """
                slug: structured-gate
                name: Structured Gate
                category: DEV
                entry: review
                nodes:
                  - id: review
                    kind: GATE
                    title: Review node
                    gate:
                      mode: APPROVE_REJECT
                      title: "Merge Draft PR"
                      risk_tier: PUSH
                      summary_markdown: |
                        **Branch:** feat/x

                        QA verdict: PASS
                      links:
                        - label: Draft PR
                          url: "https://example.test/pr/1"
                        - label: QA report
                          url: "/api/v1/artifacts/art-1/content"
                      metrics:
                        - label: Branch
                          value: feat/x
                        - label: Commit
                          value: abc1234
                      approve_label: "Approve & merge"
                      reject_label: "Request changes"
                      approve_effect: "Marks the workflow COMPLETED."
                      reject_effect: "Re-dispatches dev."
                    routes:
                      - when: decision == 'APPROVED'
                        goto: END
                      - when: decision == 'REJECTED'
                        goto: review
                        max_attempts: 2
                """;

        GateSpec gate = node(parser.parseAndValidate(yaml), "review").gate();

        assertThat(gate.mode()).isEqualTo(GateMode.APPROVE_REJECT);
        assertThat(gate.title()).isEqualTo("Merge Draft PR");
        assertThat(gate.riskTier()).isEqualTo("PUSH");
        assertThat(gate.summaryMarkdown()).contains("Branch", "QA verdict: PASS");
        assertThat(gate.links()).extracting(GateLink::label)
                .containsExactly("Draft PR", "QA report");
        assertThat(gate.links()).extracting(GateLink::url)
                .containsExactly("https://example.test/pr/1", "/api/v1/artifacts/art-1/content");
        assertThat(gate.metrics()).extracting(GateMetric::label)
                .containsExactly("Branch", "Commit");
        assertThat(gate.metrics()).extracting(GateMetric::value)
                .containsExactly("feat/x", "abc1234");
        assertThat(gate.approveLabel()).isEqualTo("Approve & merge");
        assertThat(gate.rejectLabel()).isEqualTo("Request changes");
        assertThat(gate.approveEffect()).isEqualTo("Marks the workflow COMPLETED.");
        assertThat(gate.rejectEffect()).isEqualTo("Re-dispatches dev.");
    }

    @Test
    void parseAndValidateSurfacesValidatorErrors() {
        String yaml = """
                slug: dangling
                name: Dangling
                category: CUSTOM
                entry: a
                nodes:
                  - id: a
                    kind: AGENT
                    agent: worker
                    next: nowhere
                """;

        assertThatThrownBy(() -> parser.parseAndValidate(yaml))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("nowhere");
    }

    @Test
    void parseDoesNotApplyValidation() {
        String yaml = """
                slug: dangling
                name: Dangling
                category: CUSTOM
                entry: a
                nodes:
                  - id: a
                    kind: AGENT
                    agent: worker
                    next: nowhere
                """;

        assertThat(parser.parse(yaml).nodes()).hasSize(1);
    }

    private static NodeSpec node(WorkflowSpec spec, String id) {
        return spec.nodes().stream().filter(n -> n.id().equals(id)).findFirst().orElseThrow();
    }
}
