package io.aria.conductor.knowledge.dto;

import io.aria.conductor.common.model.KnowledgeType;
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
public class PromoteKnowledgeRequest {

    @NotNull(message = "Target type is required")
    private KnowledgeType targetType;

    @Pattern(regexp = "^(?![.-])(?!.*\\.\\.)[^\\s/\\\\:*?\"<>|\\p{Cntrl}](?:[^/\\\\:*?\"<>|\\p{Cntrl}]{0,126}[^\\s./\\\\:*?\"<>|\\p{Cntrl}])?$",
            message = "Target name must be 1-128 characters and must not contain path separators, control characters, or Windows-illegal characters")
    private String targetName;
}
