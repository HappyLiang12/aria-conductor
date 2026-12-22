package io.aria.conductor.execution.workflow.dsl;

import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class WorkflowValidatorTest {

    private final WorkflowValidator validator = new WorkflowValidator();

    @Test
    void acceptsTheFullFixtureWorkflow() {
        WorkflowSpec spec = new WorkflowYamlParser().parse(YamlFixtures.fullWorkflow());

        assertThatCode(() -> validator.validate(spec)).doesNotThrowAnyException();
    }

    @Test
    void rejectsUnknownEntryNode() {
        WorkflowSpec spec = spec("start", node("a"));

        assertThatThrownBy(() -> validator.validate(spec))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("entry node 'start' is not defined");
    }

    @Test
    void rejectsDuplicateNodeIds() {
        WorkflowSpec spec = spec("a", node("a"), node("a"));

        assertThatThrownBy(() -> validator.validate(spec))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("duplicate node id 'a'");
    }

    @Test
    void rejectsDanglingNextTarget() {
        WorkflowSpec spec = spec("a", agentNode("a", "missing"));

        assertThatThrownBy(() -> validator.validate(spec))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("next target 'missing'");
    }

    @Test
    void rejectsDanglingRouteTarget() {
        WorkflowSpec spec = spec("a", gateNode("a", List.of(
                new RouteSpec("x", "missing", 1, null))));

        assertThatThrownBy(() -> validator.validate(spec))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("route target 'missing'");
    }

    @Test
    void rejectsDanglingParallelBranchTarget() {
        NodeSpec parallel = new NodeSpec("p", NodeKind.PARALLEL, "fan", null, null, null, null,
                null, null,
                new ParallelSpec(List.of(new BranchSpec("left", List.of("missing")))), null, null);
        WorkflowSpec spec = spec("p", parallel);

        assertThatThrownBy(() -> validator.validate(spec))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("parallel branch target 'missing'");
    }

    @Test
    void rejectsAnUnboundedCycleClosedByNext() {
        WorkflowSpec spec = spec("a", agentNode("a", "b"), agentNode("b", "a"));

        assertThatThrownBy(() -> validator.validate(spec))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("unbounded cycle")
                .hasMessageContaining("max_attempts");
    }

    @Test
    void rejectsACycleRouteWithoutMaxAttempts() {
        WorkflowSpec spec = spec("a", gateNode("a", List.of(new RouteSpec("retry", "a", null, null))));

        assertThatThrownBy(() -> validator.validate(spec))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("cycle route")
                .hasMessageContaining("max_attempts > 0");
    }

    @Test
    void acceptsACycleRouteWithPositiveMaxAttempts() {
        WorkflowSpec spec = spec("a", gateNode("a", List.of(new RouteSpec("retry", "a", 2, "END"))));

        assertThatCode(() -> validator.validate(spec)).doesNotThrowAnyException();
    }

    @Test
    void rejectsNonPositiveMaxAttemptsAnywhere() {
        WorkflowSpec spec = spec("a", gateNode("a", List.of(new RouteSpec("next", "END", 0, null))));

        assertThatThrownBy(() -> validator.validate(spec))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("max_attempts must be greater than 0");
    }

    @Test
    void rejectsGateWithoutModeAndSelectOptionWithoutOptions() {
        NodeSpec noMode = new NodeSpec("a", NodeKind.GATE, null, null, null, null, null,
                new GateSpec(null, List.of(), List.of()), null, null, null, null);
        assertThatThrownBy(() -> validator.validate(spec("a", noMode)))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("must declare a gate mode");

        NodeSpec noOptions = new NodeSpec("a", NodeKind.GATE, null, null, null, null, null,
                new GateSpec(GateMode.SELECT_OPTION, List.of(), List.of()), null, null, null, null);
        assertThatThrownBy(() -> validator.validate(spec("a", noOptions)))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("SELECT_OPTION gate node 'a' must declare options");
    }

    @Test
    void rejectsInputFormWithoutFields() {
        NodeSpec form = new NodeSpec("a", NodeKind.GATE, null, null, null, null, null,
                new GateSpec(GateMode.INPUT_FORM, List.of(), List.of()), null, null, null, null);

        assertThatThrownBy(() -> validator.validate(spec("a", form)))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("INPUT_FORM gate node 'a' must declare fields");
    }

    @Test
    void rejectsToolNodeWithoutToolAndWithAnInvalidReference() {
        NodeSpec missing = new NodeSpec("a", NodeKind.TOOL, null, null, null, null, null,
                null, null, null, null, null);
        assertThatThrownBy(() -> validator.validate(spec("a", missing)))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("TOOL node 'a' must declare a tool");

        NodeSpec invalid = new NodeSpec("a", NodeKind.TOOL, null, null, null, "ser ver/tool!", null,
                null, null, null, null, null);
        assertThatThrownBy(() -> validator.validate(spec("a", invalid)))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("<server>.<tool>");
    }

    @Test
    void rejectsInvalidOrcaRoutingOverrides() {
        NodeSpec badEffort = new NodeSpec("a", NodeKind.AGENT, null, "worker", "do it", null, null,
                null, null, null, "END", null, null, null, "opencode", "model-1", "turbo", "wt-1");
        assertThatThrownBy(() -> validator.validate(spec("a", badEffort)))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("effort")
                .hasMessageContaining("xhigh");

        NodeSpec badWorktree = new NodeSpec("a", NodeKind.AGENT, null, "worker", "do it", null, null,
                null, null, null, "END", null, null, null, "opencode", "model-1", "high", "-wt");
        assertThatThrownBy(() -> validator.validate(spec("a", badWorktree)))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("worktree");

        NodeSpec valid = new NodeSpec("a", NodeKind.AGENT, null, "worker", "do it", null, null,
                null, null, null, "END", null, null, null, "opencode", "oc/model:1", "XHIGH", "wt-1");
        assertThatCode(() -> validator.validate(spec("a", valid))).doesNotThrowAnyException();
    }

    @Test
    void rejectsInvalidMcpServerEntry() {
        NodeSpec node = new NodeSpec("a", NodeKind.AGENT, null, "worker", "do it", null, null,
                null, null, null, "END", null, null, List.of("bad server!"));
        assertThatThrownBy(() -> validator.validate(spec("a", node)))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("mcp_servers");
    }

    @Test
    void reportsEveryProblemInOneException() {
        WorkflowSpec spec = spec("missing-entry", agentNode("a", "nowhere"), agentNode("b", "nowhere"));

        assertThatThrownBy(() -> validator.validate(spec))
                .isInstanceOfSatisfying(WorkflowValidationException.class, ex ->
                        assertThat(ex.errors()).hasSizeGreaterThanOrEqualTo(3));
    }

    @Test
    void rejectsWorkflowLevelRequiredFields() {
        WorkflowSpec spec = new WorkflowSpec(" ", null, null, null, null, "a",
                List.of(), List.of(node("a")));

        assertThatThrownBy(() -> validator.validate(spec))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("slug")
                .hasMessageContaining("name")
                .hasMessageContaining("category");
    }

    private static WorkflowSpec spec(String entry, NodeSpec... nodes) {
        return new WorkflowSpec("slug", "Name", null, WorkflowCategory.CUSTOM, 1, entry,
                List.of(), List.of(nodes));
    }

    private static NodeSpec node(String id) {
        return agentNode(id, "END");
    }

    private static NodeSpec agentNode(String id, String next) {
        return new NodeSpec(id, NodeKind.AGENT, null, "worker", "do it", null, null,
                null, null, null, next, null);
    }

    private static NodeSpec gateNode(String id, List<RouteSpec> routes) {
        return new NodeSpec(id, NodeKind.GATE, null, null, null, null, null,
                new GateSpec(GateMode.APPROVE_REJECT, List.of(), List.of()), null, null, null, routes);
    }
}
