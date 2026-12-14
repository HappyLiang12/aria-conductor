package io.aria.conductor.execution.workflow.dsl;

import com.fasterxml.jackson.annotation.JsonAlias;
import com.fasterxml.jackson.annotation.JsonProperty;

import java.util.List;

/**
 * One workflow input parameter. {@code default} is the YAML key (a Java keyword), so
 * the accessor is {@code defaultValue}.
 */
public record InputParamSpec(
        String name,
        String type,
        Boolean required,
        @JsonProperty("default") @JsonAlias("defaultValue") String defaultValue,
        String description,
        List<String> options) {
}
