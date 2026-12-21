package io.aria.conductor.execution.workflow.dsl;

import com.fasterxml.jackson.annotation.JsonCreator;

import java.util.Locale;

/** Workflow category, mirrored onto {@code workflow_definitions.category}. */
public enum WorkflowCategory {
    PA, FACTORY, DEV, HOMELAB, CUSTOM;

    @JsonCreator
    public static WorkflowCategory from(String value) {
        String raw = value == null ? "" : value.trim();
        try {
            return valueOf(raw.toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("Invalid workflow category '" + raw
                    + "'. Allowed values: "
                    + String.join(", ", java.util.Arrays.stream(values())
                            .map(v -> v.name()).toList()));
        }
    }
}
