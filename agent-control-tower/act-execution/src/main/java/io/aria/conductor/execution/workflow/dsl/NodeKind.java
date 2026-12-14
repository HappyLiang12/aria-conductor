package io.aria.conductor.execution.workflow.dsl;

import com.fasterxml.jackson.annotation.JsonCreator;

import java.util.Locale;

/** The six declarative node kinds. Anything else is rejected by the parser. */
public enum NodeKind {
    AGENT, TOOL, GATE, REPORT, PARALLEL, SUBWORKFLOW;

    @JsonCreator
    public static NodeKind from(String value) {
        return valueOf(value.trim().toUpperCase(Locale.ROOT));
    }
}
