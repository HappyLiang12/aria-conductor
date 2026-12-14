package io.aria.conductor.execution.workflow.engine;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.execution.workflow.dsl.NodeSpec;
import io.aria.conductor.execution.workflow.dsl.RouteSpec;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Deterministic route-condition evaluator. Supported conditions:
 *
 * <ul>
 *   <li>{@code true} / {@code default} — always matches</li>
 *   <li>{@code decision == 'APPROVED'} / {@code decision != 'REJECTED'}</li>
 *   <li>{@code output.<path> == 'value'} / {@code !=} / {@code contains}</li>
 * </ul>
 *
 * The first matching route wins; when none matches the node's {@code next} target is
 * used. No expression is evaluated as code: the parser only accepts these shapes.
 */
@Component
public class RouteEvaluator {

    private static final Pattern OPERAND = Pattern.compile(
            "^(decision|output\\.[A-Za-z0-9_.\\-\\[\\]]+)\\s*(==|!=|contains)\\s*(.+)$");
    private static final String TRUE = "true";
    private static final String DEFAULT = "default";

    private final ObjectMapper mapper;

    public RouteEvaluator() {
        this(new ObjectMapper());
    }

    public RouteEvaluator(ObjectMapper mapper) {
        this.mapper = mapper;
    }

    /**
     * @param node     the node that just completed
     * @param output   the node's output document (may be null)
     * @param decision the gate decision ({@code APPROVED}/{@code REJECTED}) when a GATE
     *                 completed; otherwise null (resolved from {@code output.decision})
     * @return the chosen target (never null: falls back to {@code next}, or {@code END})
     */
    public RouteChoice choose(NodeSpec node, JsonNode output, String decision) {
        String effectiveDecision = decision;
        if (effectiveDecision == null && output != null && output.hasNonNull("decision")) {
            effectiveDecision = output.path("decision").asText();
        }
        List<RouteSpec> routes = node.routes() == null ? List.of() : node.routes();
        for (RouteSpec route : routes) {
            if (route == null) {
                continue;
            }
            if (matches(route.when(), output, effectiveDecision)) {
                return new RouteChoice(route.gotoTarget(), route);
            }
        }
        return new RouteChoice(node.next(), null);
    }

    public boolean matches(String when, JsonNode output, String decision) {
        if (when == null || when.isBlank()) {
            return false;
        }
        String condition = when.trim();
        if (TRUE.equalsIgnoreCase(condition) || DEFAULT.equalsIgnoreCase(condition)) {
            return true;
        }
        Matcher matcher = OPERAND.matcher(condition);
        if (!matcher.matches()) {
            return false;
        }
        String operand = matcher.group(1);
        String operator = matcher.group(2).toLowerCase(Locale.ROOT);
        String expected = unquote(matcher.group(3).trim());

        String actual;
        if ("decision".equals(operand)) {
            actual = decision;
        } else {
            actual = textAt(output, operand.substring("output.".length()));
        }
        if (actual == null) {
            return false;
        }
        return switch (operator) {
            case "==" -> actual.equals(expected);
            case "!=" -> !actual.equals(expected);
            case "contains" -> actual.contains(expected);
            default -> false;
        };
    }

    private String textAt(JsonNode output, String path) {
        if (output == null) {
            return null;
        }
        JsonNode current = output;
        for (String segment : path.split("\\.")) {
            if (current == null || !current.isObject()) {
                return null;
            }
            current = current.get(segment);
        }
        if (current == null || current.isNull() || current.isMissingNode()) {
            return null;
        }
        return current.isValueNode() ? current.asText() : current.toString();
    }

    private static String unquote(String value) {
        String text = value.trim();
        if (text.length() >= 2) {
            char first = text.charAt(0);
            char last = text.charAt(text.length() - 1);
            if ((first == '\'' && last == '\'') || (first == '"' && last == '"')) {
                return text.substring(1, text.length() - 1);
            }
        }
        return text;
    }

    /** The chosen target and the route that produced it (null when it fell back to next). */
    public record RouteChoice(String target, RouteSpec route) {

        public boolean fromRoute() {
            return route != null;
        }

        public Integer maxAttempts() {
            return route == null ? null : route.maxAttempts();
        }

        public String onExhausted() {
            return route == null ? null : route.onExhausted();
        }
    }
}
