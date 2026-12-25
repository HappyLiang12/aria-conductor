package io.aria.conductor.knowledge.dto;

import io.aria.conductor.common.model.KnowledgeType;
import io.aria.conductor.common.model.Sensitivity;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class CreateKnowledgeRequest {

    @NotBlank(message = "Name is required")
    @Pattern(regexp = "^(?![.-])(?!.*\\.\\.)[^\\s/\\\\:*?\"<>|\\p{Cntrl}](?:[^/\\\\:*?\"<>|\\p{Cntrl}]{0,126}[^\\s./\\\\:*?\"<>|\\p{Cntrl}])?$",
            message = "Name must be 1-128 characters and must not contain path separators, control characters, or Windows-illegal characters")
    private String name;

    @NotNull(message = "Type is required")
    private KnowledgeType type;

    private String description;

    @NotBlank(message = "Content is required")
    private String content;

    /** Optional YAML content for WORKFLOW-type templates. Stored in knowledge_versions.yaml_content. */
    private String yamlContent;

    private Sensitivity sensitivity;
}
