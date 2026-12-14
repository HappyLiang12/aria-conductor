package io.aria.conductor.execution.workflow.dsl;

import com.fasterxml.jackson.annotation.JsonCreator;

import java.util.Locale;

/** Workflow category, mirrored onto {@code workflow_definitions.category}. */
public enum WorkflowCategory {
    PA, FACTORY, DEV, HOMELAB, CUSTOM;

    @JsonCreator
    public static WorkflowCategory from(String value) {
        return valueOf(value.trim().toUpperCase(Locale.ROOT));
    }
}
