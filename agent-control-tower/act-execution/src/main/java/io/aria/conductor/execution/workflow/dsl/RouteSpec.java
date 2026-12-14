package io.aria.conductor.execution.workflow.dsl;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;

/**
 * One declarative route out of a node. A route that targets a node already on the
 * current path is the only legal way to close a cycle, and it must bound itself with
 * {@code max_attempts > 0}.
 */
public record RouteSpec(
        String when,
        @JsonProperty("goto") @JsonAlias("gotoNode") String gotoTarget,
        @JsonAlias("maxAttempts") Integer maxAttempts,
        @JsonAlias("onExhausted") String onExhausted) {
}
