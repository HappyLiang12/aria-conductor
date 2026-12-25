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

    @Pattern(regexp = "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$",
            message = "Target name must contain only letters, digits, dots, underscores, or hyphens")
    private String targetName;
}
