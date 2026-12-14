package io.aria.conductor.execution.workflow.dsl;

import com.fasterxml.jackson.annotation.JsonCreator;

import java.util.Locale;

/** How a GATE node asks the operator. */
public enum GateMode {
    APPROVE_REJECT, SELECT_OPTION, INPUT_FORM;

    @JsonCreator
    public static GateMode from(String value) {
        return valueOf(value.trim().toUpperCase(Locale.ROOT));
    }
}
