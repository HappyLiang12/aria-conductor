package io.aria.conductor.execution.workflow.engine;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Deterministic {@code {{path}}} interpolation. Paths resolve against the workflow
 * run context ({@code inputs.*}, {@code nodes.<id>.output.*},
 * {@code nodes.<id>.artifacts.*}); dotted segments walk nested maps. A template that
 * is exactly one placeholder yields the raw value (maps/lists are JSON-encoded),
 * everything else is string substitution. Missing paths resolve to the empty string.
 *
 * <p>Node outputs may arrive wrapped as {@code {"text":"{...json...}"}} (an agent
 * final message or a tool result that was itself a JSON string). Dot-path traversal
 * parses such inner JSON so {@code output.part} reaches {@code part}, and direct
 * interpolation unwraps the wrapper instead of emitting a double-escaped duplicate
 * {@code text} field.
 */
@Component
public class TemplateInterpolator {

    private static final Pattern PLACEHOLDER = Pattern.compile("\\{\\{\\s*([^{}]+?)\\s*}}");
    private static final Pattern EXACT = Pattern.compile("^\\{\\{\\s*([^{}]+?)\\s*}}$");
    private static final int MAX_TEXT_JSON_DEPTH = 4;

    private final ObjectMapper mapper;

    public TemplateInterpolator() {
        this(new ObjectMapper());
    }

    public TemplateInterpolator(ObjectMapper mapper) {
        this.mapper = mapper;
    }

    public String interpolate(String template, Map<String, Object> context) {
        if (template == null) {
            return null;
        }
        Matcher exact = EXACT.matcher(template);
        if (exact.matches()) {
            return stringify(resolve(exact.group(1), context));
        }
        Matcher matcher = PLACEHOLDER.matcher(template);
        StringBuilder out = new StringBuilder();
        while (matcher.find()) {
            Object value = resolve(matcher.group(1), context);
            matcher.appendReplacement(out, Matcher.quoteReplacement(stringify(value)));
        }
        matcher.appendTail(out);
        return out.toString();
    }

    /** Interpolates every string value in an argument document, recursively. */
    @SuppressWarnings("unchecked")
    public Object interpolateValue(Object value, Map<String, Object> context) {
        if (value instanceof String text) {
            return interpolate(text, context);
        }
        if (value instanceof Map<?, ?> map) {
            Map<String, Object> result = new LinkedHashMap<>();
            for (Map.Entry<?, ?> entry : map.entrySet()) {
                result.put(String.valueOf(entry.getKey()),
                        interpolateValue(entry.getValue(), context));
            }
            return result;
        }
        if (value instanceof List<?> list) {
            List<Object> result = new ArrayList<>(list.size());
            for (Object item : list) {
                result.add(interpolateValue(item, context));
            }
            return result;
        }
        return value;
    }

    @SuppressWarnings("unchecked")
    public Map<String, Object> interpolateMap(Map<String, Object> source,
                                              Map<String, Object> context) {
        if (source == null || source.isEmpty()) {
            return new LinkedHashMap<>();
        }
        Object result = interpolateValue(source, context);
        return result instanceof Map<?, ?> map
                ? (Map<String, Object>) map
                : new LinkedHashMap<>();
    }

    public Object resolve(String path, Map<String, Object> context) {
        if (path == null || context == null) {
            return null;
        }
        Object current = context;
        for (String segment : path.trim().split("\\.")) {
            current = unwrapForTraversal(current);
            if (!(current instanceof Map<?, ?> map)) {
                return null;
            }
            current = lookup(map, segment, 0);
            if (current == null) {
                return null;
            }
        }
        return current;
    }

    private Object lookup(Map<?, ?> map, String segment, int depth) {
        Object direct = map.get(segment);
        if (direct != null) {
            return direct;
        }
        if (depth >= MAX_TEXT_JSON_DEPTH) {
            return null;
        }
        Object text = map.get("text");
        if (text instanceof String raw) {
            Object parsed = parseJsonContainer(raw);
            if (parsed instanceof Map<?, ?> inner) {
                return lookup(inner, segment, depth + 1);
            }
        }
        return null;
    }

    private Object unwrapForTraversal(Object current) {
        if (current instanceof String text) {
            Object parsed = parseJsonContainer(text);
            if (parsed != null) {
                return parsed;
            }
        }
        return current;
    }

    private Object parseJsonContainer(String text) {
        if (text == null) {
            return null;
        }
        String trimmed = text.trim();
        if (trimmed.length() < 2) {
            return null;
        }
        char first = trimmed.charAt(0);
        if (first != '{' && first != '[') {
            return null;
        }
        try {
            Object parsed = mapper.readValue(trimmed, Object.class);
            if (parsed instanceof Map<?, ?> || parsed instanceof List<?>) {
                return parsed;
            }
        } catch (JsonProcessingException ignored) {
            // Not JSON: a plain string that happens to start with a brace/bracket.
        }
        return null;
    }

    private String stringify(Object value) {
        if (value == null) {
            return "";
        }
        if (value instanceof String text) {
            Object parsed = parseJsonContainer(text);
            if (parsed != null) {
                return stringifyContainer(parsed);
            }
            return text;
        }
        if (value instanceof Number || value instanceof Boolean) {
            return value.toString();
        }
        return stringifyContainer(value);
    }

    private String stringifyContainer(Object value) {
        Object cleaned = cleanForSerialization(value, 0);
        if (cleaned instanceof String text) {
            return text;
        }
        try {
            return mapper.writeValueAsString(cleaned);
        } catch (JsonProcessingException e) {
            return cleaned.toString();
        }
    }

    @SuppressWarnings("unchecked")
    private Object cleanForSerialization(Object value, int depth) {
        if (value instanceof Map<?, ?> map) {
            Object text = map.get("text");
            if (text instanceof String raw && depth < MAX_TEXT_JSON_DEPTH) {
                Object parsed = parseJsonContainer(raw);
                if (parsed instanceof Map<?, ?> inner) {
                    if (map.size() == 1) {
                        return cleanForSerialization(inner, depth + 1);
                    }
                    // parseAgentOutput stores both the wrapper text and the parsed fields:
                    // drop the duplicated raw text so direct interpolation is clean JSON.
                    Map<String, Object> remaining = new LinkedHashMap<>();
                    for (Map.Entry<?, ?> entry : map.entrySet()) {
                        if ("text".equals(entry.getKey())) {
                            continue;
                        }
                        remaining.put(String.valueOf(entry.getKey()),
                                cleanForSerialization(entry.getValue(), depth + 1));
                    }
                    return remaining;
                }
                if (parsed == null && map.size() == 1) {
                    // A plain-text wrapper: interpolate the text itself, not {"text": "..."}.
                    return raw;
                }
            }
            Map<String, Object> copy = new LinkedHashMap<>();
            for (Map.Entry<?, ?> entry : map.entrySet()) {
                copy.put(String.valueOf(entry.getKey()),
                        cleanForSerialization(entry.getValue(), depth + 1));
            }
            return copy;
        }
        if (value instanceof List<?> list) {
            List<Object> copy = new ArrayList<>(list.size());
            for (Object item : list) {
                copy.add(cleanForSerialization(item, depth + 1));
            }
            return copy;
        }
        return value;
    }
}
