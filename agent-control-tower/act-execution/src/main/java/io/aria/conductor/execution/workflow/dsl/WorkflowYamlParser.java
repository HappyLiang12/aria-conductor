package io.aria.conductor.execution.workflow.dsl;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.StreamReadFeature;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonMappingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.PropertyNamingStrategies;
import com.fasterxml.jackson.databind.exc.InvalidFormatException;
import com.fasterxml.jackson.dataformat.yaml.YAMLMapper;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Strict YAML -> {@link WorkflowSpec} parser. There is deliberately no scripting
 * escape hatch: unknown fields fail, unknown enum values fail, duplicate keys fail,
 * and any object key named like inline code ({@code script}, {@code python}, ...) is
 * rejected outright before binding.
 */
@Component
public class WorkflowYamlParser {

    private static final Set<String> FORBIDDEN_INLINE_KEYS =
            Set.of("script", "python", "js", "bash", "exec", "eval", "code");

    private static final Pattern ARIA_FQN = Pattern.compile(
            "io\\.aria\\.conductor(?:\\.[a-z][A-Za-z0-9_]*)*\\.[A-Z][A-Za-z0-9_$]*");

    private final YAMLMapper mapper;
    private final WorkflowValidator validator;

    public WorkflowYamlParser() {
        this(new WorkflowValidator());
    }

    public WorkflowYamlParser(WorkflowValidator validator) {
        this.validator = validator;
        this.mapper = YAMLMapper.builder()
                .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
                .build();
        this.mapper.setPropertyNamingStrategy(PropertyNamingStrategies.SNAKE_CASE);
    }

    public WorkflowSpec parse(String yaml) {
        if (yaml == null || yaml.isBlank()) {
            throw new WorkflowParseException("workflow YAML is empty");
        }
        try {
            JsonNode root = mapper.readTree(yaml);
            if (root == null || root.isMissingNode() || root.isNull()) {
                throw new WorkflowParseException("workflow YAML is empty");
            }
            rejectInlineCode(root, "$");
            return mapper.treeToValue(root, WorkflowSpec.class);
        } catch (JsonProcessingException e) {
            throw new WorkflowParseException("invalid workflow YAML: " + describe(e), e);
        }
    }

    /**
     * Human-readable parse failure: enum/creator errors name the invalid value and
     * the allowed simple names, and any {@code io.aria.conductor.*} class path is
     * stripped so internal Java FQNs never leak to API/MCP callers.
     */
    private static String describe(JsonProcessingException e) {
        Throwable cause = e.getCause();
        while (cause != null) {
            if (cause instanceof IllegalArgumentException iae
                    && iae.getMessage() != null
                    && iae.getMessage().startsWith("Invalid ")) {
                return sanitize(iae.getMessage());
            }
            cause = cause.getCause();
        }
        if (e instanceof InvalidFormatException ife
                && ife.getTargetType() != null
                && ife.getTargetType().isEnum()) {
            Class<?> target = ife.getTargetType();
            Object[] constants = target.getEnumConstants();
            List<String> allowed = new ArrayList<>();
            if (constants != null) {
                for (Object constant : constants) {
                    allowed.add(((Enum<?>) constant).name());
                }
            }
            String field = lastFieldName(ife);
            String label = fieldLabel(field, target);
            return label + " '" + ife.getValue() + "'. Allowed values: "
                    + String.join(", ", allowed);
        }
        return sanitize(e.getOriginalMessage());
    }

    private static String lastFieldName(JsonMappingException e) {
        List<JsonMappingException.Reference> path = e.getPath();
        if (path == null) {
            return null;
        }
        for (int i = path.size() - 1; i >= 0; i--) {
            String field = path.get(i).getFieldName();
            if (field != null && !field.isBlank()) {
                return field;
            }
        }
        return null;
    }

    private static String fieldLabel(String field, Class<?> enumType) {
        if ("kind".equals(field)) {
            return "Invalid node kind";
        }
        if ("category".equals(field)) {
            return "Invalid workflow category";
        }
        if ("GateMode".equals(enumType.getSimpleName()) || "mode".equals(field)) {
            return "Invalid gate mode";
        }
        return "Invalid " + enumType.getSimpleName() + " value"
                + (field == null ? "" : " for '" + field + "'");
    }

    private static String sanitize(String message) {
        if (message == null || message.isBlank()) {
            return "unreadable YAML";
        }
        Matcher matcher = ARIA_FQN.matcher(message);
        StringBuilder cleaned = new StringBuilder();
        while (matcher.find()) {
            String fqcn = matcher.group();
            String simple = fqcn.substring(fqcn.lastIndexOf('.') + 1);
            matcher.appendReplacement(cleaned, Matcher.quoteReplacement(simple));
        }
        matcher.appendTail(cleaned);
        String result = cleaned.toString();
        int sourceIndex = result.indexOf("\n at [Source:");
        if (sourceIndex >= 0) {
            result = result.substring(0, sourceIndex);
        }
        return result.trim();
    }

    public WorkflowSpec parseAndValidate(String yaml) {
        WorkflowSpec spec = parse(yaml);
        validator.validate(spec);
        return spec;
    }

    private void rejectInlineCode(JsonNode node, String path) {
        if (node.isObject()) {
            Iterator<Map.Entry<String, JsonNode>> fields = node.fields();
            while (fields.hasNext()) {
                Map.Entry<String, JsonNode> field = fields.next();
                String key = field.getKey();
                if (FORBIDDEN_INLINE_KEYS.contains(key.toLowerCase(Locale.ROOT))) {
                    throw new WorkflowParseException(
                            "inline code key '" + key + "' is not allowed at " + path);
                }
                rejectInlineCode(field.getValue(), path + "." + key);
            }
        } else if (node.isArray()) {
            int index = 0;
            for (JsonNode item : node) {
                rejectInlineCode(item, path + "[" + index++ + "]");
            }
        }
    }
}
