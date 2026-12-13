package io.aria.conductor.execution.mcp;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class McpPropertiesTest {

    @Test
    void defaults_matchSpec() {
        McpProperties props = new McpProperties();
        assertThat(props.isEnabled()).isTrue();
        assertThat(props.isDebug()).isFalse();
        assertThat(props.getSandboxHostAddress()).isEmpty();
        assertThat(props.getPort()).isEqualTo(8080);
        assertThat(props.getAutoApproveReadTools()).isNotEmpty();
    }
}
