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
 */
@Component
public class TemplateInterpolator {

    private static final Pattern PLACEHOLDER = Pattern.compile("\\{\\{\\s*([^{}]+?)\\s*}}");
    private static final Pattern EXACT = Pattern.compile("^\\{\\{\\s*([^{}]+?)\\s*}}$");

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
            if (!(current instanceof Map<?, ?> map)) {
                return null;
            }
            current = map.get(segment);
            if (current == null) {
                return null;
            }
        }
        return current;
    }

    private String stringify(Object value) {
        if (value == null) {
            return "";
        }
        if (value instanceof String text) {
            return text;
        }
        if (value instanceof Number || value instanceof Boolean) {
            return value.toString();
        }
        try {
            return mapper.writeValueAsString(value);
        } catch (JsonProcessingException e) {
            return value.toString();
        }
    }
}
