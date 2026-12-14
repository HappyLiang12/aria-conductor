package io.aria.conductor.execution.workflow.dsl;

import java.util.List;

/**
 * Gate payload. {@code options} are the SELECT_OPTION choices; {@code fields} are the
 * INPUT_FORM parameters. APPROVE_REJECT needs neither.
 */
public record GateSpec(GateMode mode, List<String> options, List<InputParamSpec> fields) {
}
