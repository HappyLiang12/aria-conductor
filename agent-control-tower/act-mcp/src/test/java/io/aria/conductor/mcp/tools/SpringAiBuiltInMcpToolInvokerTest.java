package io.aria.conductor.mcp.tools;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.execution.mcp.registry.RemoteMcpException;
import org.junit.jupiter.api.Test;
import org.springframework.ai.tool.annotation.Tool;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class SpringAiBuiltInMcpToolInvokerTest {

    private final ToolPolicyRegistry policy = new ToolPolicyRegistry();
    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void invokesARegisteredReadToolThroughItsToolCallback() {
        SpringAiBuiltInMcpToolInvoker invoker =
                new SpringAiBuiltInMcpToolInvoker(List.of(new TimeTools()), policy, mapper);

        String result = invoker.invoke("get_time", Map.of());

        assertThat(result).contains("\"ok\":true").contains("\"now\"");
    }

    @Test
    void refusesAnUnclassifiedTool() {
        SpringAiBuiltInMcpToolInvoker invoker =
                new SpringAiBuiltInMcpToolInvoker(List.of(new TimeTools()), policy, mapper);

        assertThatThrownBy(() -> invoker.invoke("definitely_not_a_tool", Map.of()))
                .isInstanceOf(SecurityException.class)
                .hasMessageContaining("not classified");
    }

    @Test
    void refusesAToolWithItsOwnApprovalGate() {
        SpringAiBuiltInMcpToolInvoker invoker =
                new SpringAiBuiltInMcpToolInvoker(List.of(new AskTool()), policy, mapper);

        assertThatThrownBy(() -> invoker.invoke("ask_knowledge", Map.of("q", "x")))
                .isInstanceOf(RemoteMcpException.class)
                .hasMessageContaining("per-call operator approval");
    }

    @Test
    void refusesAClassifiedToolThatIsNotRegisteredByThisHost() {
        SpringAiBuiltInMcpToolInvoker invoker =
                new SpringAiBuiltInMcpToolInvoker(List.of(new TimeTools()), policy, mapper);

        assertThatThrownBy(() -> invoker.invoke("list_agents", Map.of()))
                .isInstanceOf(RemoteMcpException.class)
                .hasMessageContaining("not registered");
    }

    static class AskTool implements McpTool {

        @Tool(name = "ask_knowledge", description = "ask")
        public String ask(String q) {
            return "{}";
        }
    }
}
