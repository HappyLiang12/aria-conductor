package io.aria.conductor.execution.workflow.dsl;

import com.fasterxml.jackson.annotation.JsonCreator;

import java.util.Locale;

/** The six declarative node kinds. Anything else is rejected by the parser. */
public enum NodeKind {
    AGENT, TOOL, GATE, REPORT, PARALLEL, SUBWORKFLOW;

    @JsonCreator
    public static NodeKind from(String value) {
        String raw = value == null ? "" : value.trim();
        try {
            return valueOf(raw.toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("Invalid node kind '" + raw + "'. Allowed values: "
                    + String.join(", ", java.util.Arrays.stream(values())
                            .map(v -> v.name()).toList()));
        }
    }
}
