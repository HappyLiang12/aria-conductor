package io.aria.conductor.execution.mcp.registry;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.common.model.RemoteMcpServer;
import io.aria.conductor.common.repository.RemoteMcpServerRepository;
import io.aria.conductor.execution.credential.PackCredentialCipher;
import io.aria.conductor.execution.mcp.BuiltInMcpToolInvoker;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;

import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class RemoteMcpToolGatewayTest {

    private RemoteMcpServerRepository repository;
    private RemoteMcpClient client;
    private PackCredentialCipher cipher;
    private ObjectProvider<BuiltInMcpToolInvoker> builtIns;
    private RemoteMcpToolGateway gateway;
    private final ObjectMapper mapper = new ObjectMapper();

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        repository = mock(RemoteMcpServerRepository.class);
        client = mock(RemoteMcpClient.class);
        cipher = mock(PackCredentialCipher.class);
        builtIns = mock(ObjectProvider.class);
        gateway = new RemoteMcpToolGateway(repository, client, cipher, builtIns);
    }

    @Test
    void routesADottedReferenceToTheRemoteServer() throws Exception {
        RemoteMcpServer server = server("quote", true);
        when(repository.findByName("quote")).thenReturn(Optional.of(server));
        when(cipher.decrypt("enc:token")).thenReturn("token");
        when(client.initialize("https://mcp.example.test/mcp", "Authorization", "token"))
                .thenReturn(new RemoteMcpSession("sess-1", mapper.createObjectNode()));
        when(client.callTool("https://mcp.example.test/mcp", "sess-1", "Authorization", "token",
                "echo", Map.of("message", "ping")))
                .thenReturn(mapper.readTree("{\"content\":[{\"type\":\"text\",\"text\":\"pong\"}]}"));

        String result = gateway.invokeTool("quote.echo", Map.of("message", "ping"));

        assertThat(mapper.readTree(result).path("content").get(0).path("text").asText())
                .isEqualTo("pong");
        verify(client).callTool("https://mcp.example.test/mcp", "sess-1", "Authorization", "token",
                "echo", Map.of("message", "ping"));
    }

    @Test
    void rejectsUnknownOrDisabledServers() {
        when(repository.findByName("unknown")).thenReturn(Optional.empty());
        assertThatThrownBy(() -> gateway.invokeTool("unknown.echo", Map.of()))
                .isInstanceOf(RemoteMcpException.class)
                .hasMessageContaining("unknown");

        when(repository.findByName("off")).thenReturn(Optional.of(server("off", false)));
        assertThatThrownBy(() -> gateway.invokeTool("off.echo", Map.of()))
                .isInstanceOf(RemoteMcpException.class)
                .hasMessageContaining("disabled");
    }

    @Test
    void delegatesUndottedReferencesToTheBuiltInInvoker() {
        BuiltInMcpToolInvoker invoker = mock(BuiltInMcpToolInvoker.class);
        when(builtIns.getIfAvailable()).thenReturn(invoker);
        when(invoker.invoke(eq("recall_memory"), anyMap())).thenReturn("{\"facts\":[]}");

        String result = gateway.invokeTool("recall_memory", Map.of("query", "x"));

        assertThat(result).isEqualTo("{\"facts\":[]}");
        verify(invoker).invoke("recall_memory", Map.of("query", "x"));
    }

    @Test
    void failsWhenNoBuiltInInvokerIsRegistered() {
        when(builtIns.getIfAvailable()).thenReturn(null);

        assertThatThrownBy(() -> gateway.invokeTool("recall_memory", Map.of()))
                .isInstanceOf(RemoteMcpException.class)
                .hasMessageContaining("no built-in MCP tool invoker");
    }

    @Test
    void rejectsBlankReferences() {
        assertThatThrownBy(() -> gateway.invokeTool(" ", Map.of()))
                .isInstanceOf(IllegalArgumentException.class);

        assertThatThrownBy(() -> gateway.invokeTool("quote.", Map.of()))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void wrapsAnEmptyToolResultAsAnEmptyJsonObject() {
        when(repository.findByName("quote")).thenReturn(Optional.of(server("quote", true)));
        when(client.initialize(any(), any(), any()))
                .thenReturn(new RemoteMcpSession(null, mapper.createObjectNode()));
        when(client.callTool(any(), any(), any(), any(), any(), anyMap())).thenReturn(null);

        assertThat(gateway.invokeTool("quote.echo", Map.of())).isEqualTo("{}");
    }

    private RemoteMcpServer server(String name, boolean enabled) {
        return RemoteMcpServer.builder()
                .id("id-" + name)
                .name(name)
                .endpointUrl("https://mcp.example.test/mcp")
                .transport(RemoteMcpServer.Transport.STREAMABLE_HTTP)
                .authHeaderName("Authorization")
                .authSecretEncrypted("enc:token")
                .enabled(enabled)
                .healthStatus(RemoteMcpServer.Health.UP)
                .build();
    }
}
