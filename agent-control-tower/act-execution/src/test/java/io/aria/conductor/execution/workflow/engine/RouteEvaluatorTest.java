package io.aria.conductor.execution.workflow.engine;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.execution.workflow.dsl.NodeKind;
import io.aria.conductor.execution.workflow.dsl.NodeSpec;
import io.aria.conductor.execution.workflow.dsl.RouteSpec;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class RouteEvaluatorTest {

    private final ObjectMapper mapper = new ObjectMapper();
    private final RouteEvaluator evaluator = new RouteEvaluator(mapper);

    @Test
    void matchesEqualityAndInequalityOnOutputPaths() {
        NodeSpec node = node("n", "END", List.of(
                new RouteSpec("output.result.status == 'ready'", "ready", null, null),
                new RouteSpec("output.result.status != 'ready'", "pending", null, null)));

        assertThat(evaluator.choose(node, output("{\"result\":{\"status\":\"ready\"}}"), null).target())
                .isEqualTo("ready");
        assertThat(evaluator.choose(node, output("{\"result\":{\"status\":\"waiting\"}}"), null).target())
                .isEqualTo("pending");
    }

    @Test
    void matchesContainsAndGateDecisions() {
        NodeSpec node = node("n", "END", List.of(
                new RouteSpec("output.message contains 'retry'", "retry", 2, "END"),
                new RouteSpec("decision == 'APPROVED'", "deliver", null, null)));

        assertThat(evaluator.choose(node, output("{\"message\":\"please retry later\"}"), null).target())
                .isEqualTo("retry");
        assertThat(evaluator.choose(node, output("{}"), "APPROVED").target())
                .isEqualTo("deliver");
    }

    @Test
    void trueAndDefaultMatchAndFallsBackToNext() {
        NodeSpec withDefault = node("n", "fallback", List.of(
                new RouteSpec("default", "done", null, null)));
        assertThat(evaluator.choose(withDefault, output("{}"), null).target()).isEqualTo("done");

        NodeSpec noMatch = node("n", "next-node", List.of(
                new RouteSpec("output.x == 'y'", "other", null, null)));
        assertThat(evaluator.choose(noMatch, output("{}"), null).target()).isEqualTo("next-node");
    }

    @Test
    void returnsRouteMetadataForBoundedBackEdges() {
        RouteSpec route = new RouteSpec("decision == 'REJECTED'", "n", 3, "escalate");
        NodeSpec node = node("n", "END", List.of(route));

        RouteEvaluator.RouteChoice choice = evaluator.choose(node, output("{}"), "REJECTED");

        assertThat(choice.target()).isEqualTo("n");
        assertThat(choice.fromRoute()).isTrue();
        assertThat(choice.maxAttempts()).isEqualTo(3);
        assertThat(choice.onExhausted()).isEqualTo("escalate");
    }

    @Test
    void comparesQuotedTextAndRawBooleanOrNumericValues() {
        assertThat(evaluator.matches("output.x == \"y\"", output("{\"x\":\"y\"}"), null)).isTrue();
        assertThat(evaluator.matches("output.flag == true", output("{\"flag\":true}"), null)).isTrue();
        assertThat(evaluator.matches("output.count == 3", output("{\"count\":3}"), null)).isTrue();
        assertThat(evaluator.matches("output.count == 4", output("{\"count\":3}"), null)).isFalse();
    }

    private NodeSpec node(String id, String next, List<RouteSpec> routes) {
        return new NodeSpec(id, NodeKind.GATE, null, null, null, null, null, null, null,
                null, next, routes);
    }

    private JsonNode output(String json) {
        try {
            return mapper.readTree(json);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
