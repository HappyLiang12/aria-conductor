package io.aria.conductor.mcp;

import io.modelcontextprotocol.common.McpTransportContext;
import io.modelcontextprotocol.server.McpSyncServerExchange;
import org.junit.jupiter.api.Test;
import org.springframework.ai.chat.model.ToolContext;
import org.springframework.ai.mcp.McpToolUtils;

import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * Phase 1: the transport context carries the optional run id ({@code X-Aria-Run-Id}).
 * An absent or malformed value is never an error — it simply yields no run id —
 * and a transported value is returned untouched.
 */
class McpActorContextTest {

    private static final UUID RUN_ID = UUID.fromString("00000000-0000-0000-0000-000000000b01");

    @Test
    void aCallWithoutAnExchangeCarriesNoRunId() {
        assertThat(McpActorContext.runIdOf(new ToolContext(Map.of()))).isNull();
        assertThat(McpActorContext.runIdOf(null)).isNull();
    }

    @Test
    void aTransportedRunIdIsReturned() {
        ToolContext context = contextWith(McpActorContext.transportContext(RUN_ID));

        assertThat(McpActorContext.runIdOf(context)).isEqualTo(RUN_ID);
        assertThat(McpActorContext.findRunId(context)).contains(RUN_ID);
    }

    @Test
    void anEmptyTransportContextCarriesNoRunId() {
        assertThat(McpActorContext.runIdOf(contextWith(McpTransportContext.EMPTY))).isNull();
    }

    @Test
    void aMalformedOrAbsentHeaderYieldsNoRunIdAndNeverThrows() {
        assertThat(McpActorContext.parseRunId(null)).isNull();
        assertThat(McpActorContext.parseRunId("")).isNull();
        assertThat(McpActorContext.parseRunId("not-a-uuid")).isNull();
        assertThat(McpActorContext.parseRunId("  " + RUN_ID + "  ")).isEqualTo(RUN_ID);
    }

    @Test
    void reservedArgumentIdentityIsRejected() {
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> McpActorContext.rejectSuppliedIdentity(
                        "{\"_runId\":\"forged\"}", new com.fasterxml.jackson.databind.ObjectMapper()))
                .isInstanceOf(SecurityException.class)
                .hasMessageContaining("transport-owned");
    }

    private static ToolContext contextWith(McpTransportContext transportContext) {
        McpSyncServerExchange exchange = mock(McpSyncServerExchange.class);
        when(exchange.transportContext()).thenReturn(transportContext);
        return new ToolContext(Map.of(McpToolUtils.TOOL_CONTEXT_MCP_EXCHANGE_KEY, exchange));
    }
}
