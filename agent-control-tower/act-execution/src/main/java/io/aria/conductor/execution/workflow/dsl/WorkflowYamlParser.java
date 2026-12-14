package io.aria.conductor.execution.workflow.dsl;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.StreamReadFeature;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.PropertyNamingStrategies;
import com.fasterxml.jackson.dataformat.yaml.YAMLMapper;
import org.springframework.stereotype.Component;

import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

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
            throw new WorkflowParseException("invalid workflow YAML: " + e.getOriginalMessage(), e);
        }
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
