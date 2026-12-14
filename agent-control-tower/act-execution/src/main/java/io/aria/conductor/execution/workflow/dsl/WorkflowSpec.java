package io.aria.conductor.execution.workflow.dsl;

import java.util.List;

/**
 * The whole declarative workflow document. No code, no expressions beyond route
 * conditions: execution is the engine's job, the document only says what.
 */
public record WorkflowSpec(
        String slug,
        String name,
        String description,
        WorkflowCategory category,
        Integer version,
        String entry,
        List<InputParamSpec> inputs,
        List<NodeSpec> nodes) {
}
