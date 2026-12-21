package io.aria.conductor.execution.workflow.engine;

import org.junit.jupiter.api.Test;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

class TemplateInterpolatorTest {

    private final TemplateInterpolator interpolator = new TemplateInterpolator();

    @Test
    void substitutesInputsNodesOutputsAndArtifacts() {
        Map<String, Object> context = context();

        assertThat(interpolator.interpolate(
                "Hello {{inputs.customer}} from {{nodes.quote.output.currency}} {{nodes.report.artifacts.summary}}",
                context))
                .isEqualTo("Hello Ada from EUR art-1");
    }

    @Test
    void exactPlaceholderYieldsRawJsonForStructuredValues() {
        Map<String, Object> context = context();

        assertThat(interpolator.interpolate("{{nodes.quote.output}}", context))
                .contains("\"currency\":\"EUR\"");
        assertThat(interpolator.interpolate("{{inputs}}", context))
                .contains("\"customer\":\"Ada\"");
    }

    @Test
    void missingPathsResolveToEmptyString() {
        assertThat(interpolator.interpolate("x{{inputs.nope}}y", context())).isEqualTo("xy");
        assertThat(interpolator.interpolate("{{nodes.none.output.id}}", context())).isEmpty();
    }

    @Test
    void interpolatesNestedMapsAndLists() {
        Map<String, Object> source = new LinkedHashMap<>();
        source.put("who", "{{inputs.customer}}");
        source.put("items", List.of("{{nodes.quote.output.currency}}", 7));
        source.put("nested", Map.of("artifact", "{{nodes.report.artifacts.summary}}"));
        source.put("flag", true);

        Map<String, Object> result = interpolator.interpolateMap(source, context());

        assertThat(result).containsEntry("who", "Ada");
        assertThat(result.get("items")).isEqualTo(List.of("EUR", 7));
        assertThat((Map<String, Object>) result.get("nested"))
                .containsEntry("artifact", "art-1");
        assertThat(result).containsEntry("flag", true);
    }

    @Test
    void resolvesDotPathsInsideTextWrappedJson() {
        Map<String, Object> wrapped = new LinkedHashMap<>();
        wrapped.put("text", "{\"part\":\"bracket\",\"material\":\"PLA\"}");
        Map<String, Object> context = Map.of(
                "nodes", Map.of("spec_intake", Map.of("output", wrapped)));

        assertThat(interpolator.interpolate("{{nodes.spec_intake.output.part}}", context))
                .isEqualTo("bracket");
        assertThat(interpolator.interpolate("{{nodes.spec_intake.output.material}}", context))
                .isEqualTo("PLA");
    }

    @Test
    void resolvesDotPathsInsidePlainJsonStringOutput() {
        Map<String, Object> context = Map.of(
                "nodes", Map.of("spec_intake", Map.of(
                        "output", "{\"part\":\"bracket\",\"material\":\"PLA\"}")));

        assertThat(interpolator.interpolate("{{nodes.spec_intake.output.part}}", context))
                .isEqualTo("bracket");
    }

    @Test
    void exactOutputUnwrapsTextWrappedJsonWithoutDuplicatedTextField() {
        Map<String, Object> wrapped = new LinkedHashMap<>();
        wrapped.put("text", "{\"foo\":\"bar\"}");
        Map<String, Object> context = Map.of("nodes", Map.of("n", Map.of("output", wrapped)));

        assertThat(interpolator.interpolate("{{nodes.n.output}}", context))
                .isEqualTo("{\"foo\":\"bar\"}")
                .doesNotContain("\\\"")
                .doesNotContain("\"text\"");

        Map<String, Object> merged = new LinkedHashMap<>();
        merged.put("text", "{\"foo\":\"bar\"}");
        merged.put("foo", "bar");
        Map<String, Object> mergedContext = Map.of("nodes", Map.of("n", Map.of("output", merged)));
        assertThat(interpolator.interpolate("{{nodes.n.output}}", mergedContext))
                .isEqualTo("{\"foo\":\"bar\"}");
    }

    @Test
    void exactOutputUnwrapsPlainTextWrapper() {
        Map<String, Object> wrapped = Map.of("text", "plain agent answer");
        Map<String, Object> context = Map.of("nodes", Map.of("n", Map.of("output", wrapped)));

        assertThat(interpolator.interpolate("{{nodes.n.output}}", context))
                .isEqualTo("plain agent answer");
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> context() {
        Map<String, Object> output = new LinkedHashMap<>();
        output.put("currency", "EUR");
        Map<String, Object> quote = new LinkedHashMap<>();
        quote.put("output", output);
        quote.put("artifacts", Map.of("summary", "art-1"));
        Map<String, Object> nodes = new LinkedHashMap<>();
        nodes.put("quote", quote);
        nodes.put("report", Map.of("output", Map.of(), "artifacts", Map.of("summary", "art-1")));
        Map<String, Object> context = new LinkedHashMap<>();
        context.put("inputs", Map.of("customer", "Ada"));
        context.put("nodes", nodes);
        return context;
    }
}
