package io.aria.conductor.execution.workflow.dsl;

import com.fasterxml.jackson.annotation.JsonCreator;

import java.util.Locale;

/** How a GATE node asks the operator. */
public enum GateMode {
    APPROVE_REJECT, SELECT_OPTION, INPUT_FORM;

    @JsonCreator
    public static GateMode from(String value) {
        String raw = value == null ? "" : value.trim();
        try {
            return valueOf(raw.toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("Invalid gate mode '" + raw + "'. Allowed values: "
                    + String.join(", ", java.util.Arrays.stream(values())
                            .map(v -> v.name()).toList()));
        }
    }
}
