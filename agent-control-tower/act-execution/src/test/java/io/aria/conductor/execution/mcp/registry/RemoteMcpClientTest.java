package io.aria.conductor.execution.mcp.registry;

import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class RemoteMcpClientTest {

    private HttpServer server;
    private String endpoint;
    private RemoteMcpClient client;

    private final List<String> requestBodies = new CopyOnWriteArrayList<>();
    private volatile String lastBody;
    private volatile Headers lastHeaders;
    private volatile String responseBody;
    private volatile String responseContentType;
    private volatile String sessionResponseHeader;
    private volatile int responseStatus;

    @BeforeEach
    void setUp() throws IOException {
        responseStatus = 200;
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/mcp", exchange -> {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            requestBodies.add(body);
            lastBody = body;
            lastHeaders = exchange.getRequestHeaders();
            if (sessionResponseHeader != null) {
                exchange.getResponseHeaders().add("Mcp-Session-Id", sessionResponseHeader);
            }
            String contentType = responseContentType == null ? "application/json" : responseContentType;
            exchange.getResponseHeaders().add("Content-Type", contentType);
            byte[] bytes = responseBody == null ? new byte[0] : responseBody.getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(responseStatus, bytes.length == 0 ? -1 : bytes.length);
            if (bytes.length > 0) {
                exchange.getResponseBody().write(bytes);
            }
            exchange.close();
        });
        server.start();
        endpoint = "http://127.0.0.1:" + server.getAddress().getPort() + "/mcp";
        client = new RemoteMcpClient();
    }

    @AfterEach
    void tearDown() {
        server.stop(0);
    }

    @Test
    void initializeCapturesTheSessionAndSendsTheAuthHeader() {
        sessionResponseHeader = "sess-1";
        responseBody = """
                {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26",
                "serverInfo":{"name":"probe-server"}}}
                """;

        RemoteMcpSession session = client.initialize(endpoint, "Authorization", "Bearer token");

        assertThat(session.sessionId()).isEqualTo("sess-1");
        assertThat(session.result().path("protocolVersion").asText()).isEqualTo("2025-03-26");
        assertThat(lastHeaders.getFirst("Authorization")).isEqualTo("Bearer token");
        assertThat(requestBodies).anySatisfy(body -> assertThat(body).contains("\"method\":\"initialize\""));
        assertThat(requestBodies).anySatisfy(body -> assertThat(body)
                .contains("\"method\":\"notifications/initialized\""));
        assertThat(requestBodies.get(0)).contains("\"protocolVersion\":\"2025-03-26\"");
        assertThat(requestBodies.get(0)).doesNotContain("\"method\":\"notifications/initialized\"");
        assertThat(requestBodies.get(1)).contains("\"jsonrpc\":\"2.0\"")
                .doesNotContain("\"id\"");
        assertThat(lastHeaders.getFirst("Accept")).contains("text/event-stream");
    }

    @Test
    void listToolsParsesJsonAndSendsTheSessionHeader() {
        responseBody = """
                {"jsonrpc":"2.0","id":1,"result":{"tools":[
                  {"name":"echo","description":"Echo input","inputSchema":{"type":"object"}},
                  {"name":"add","description":"Add numbers"}
                ]}}
                """;

        List<RemoteTool> tools = client.listTools(endpoint, "sess-1", null, null);

        assertThat(tools).extracting(RemoteTool::name).containsExactly("echo", "add");
        assertThat(tools.get(0).description()).isEqualTo("Echo input");
        assertThat(tools.get(0).inputSchema().path("type").asText()).isEqualTo("object");
        assertThat(lastHeaders.getFirst("Mcp-Session-Id")).isEqualTo("sess-1");
        assertThat(lastBody).contains("\"method\":\"tools/list\"");
    }

    @Test
    void listToolsParsesSseResponsesAndPicksTheMatchingRequestId() {
        responseContentType = "text/event-stream";
        responseBody = """
                event: message
                data: {"jsonrpc":"2.0","id":99,"result":{"tools":[{"name":"wrong"}]}}

                event: message
                data: {"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"right"}]}}

                """;

        List<RemoteTool> tools = client.listTools(endpoint, null, null, null);

        assertThat(tools).extracting(RemoteTool::name).containsExactly("right");
    }

    @Test
    void sseDataSplitAcrossLinesIsJoined() {
        responseContentType = "text/event-stream";
        responseBody = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":1,\ndata: \"result\":{\"tools\":[{\"name\":\"split\"}]}}\n\n";

        List<RemoteTool> tools = client.listTools(endpoint, null, null, null);

        assertThat(tools).extracting(RemoteTool::name).containsExactly("split");
    }

    @Test
    void callToolSendsNameAndArguments() {
        responseBody = """
                {"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"pong"}]}}
                """;

        var result = client.callTool(endpoint, "sess-1", null, null, "echo", Map.of("message", "ping"));

        assertThat(result.path("content").get(0).path("text").asText()).isEqualTo("pong");
        assertThat(lastBody).contains("\"method\":\"tools/call\"");
        assertThat(lastBody).contains("\"name\":\"echo\"");
        assertThat(lastBody).contains("\"message\":\"ping\"");
        assertThat(lastHeaders.getFirst("Mcp-Session-Id")).isEqualTo("sess-1");
    }

    @Test
    void surfacesJsonRpcErrors() {
        responseBody = """
                {"jsonrpc":"2.0","id":1,"error":{"code":-32601,"message":"Method not found"}}
                """;

        assertThatThrownBy(() -> client.listTools(endpoint, null, null, null))
                .isInstanceOf(RemoteMcpException.class)
                .hasMessageContaining("-32601")
                .hasMessageContaining("Method not found");
    }

    @Test
    void surfacesHttpStatusFailures() {
        responseStatus = 500;
        responseBody = "boom";

        assertThatThrownBy(() -> client.initialize(endpoint, null, null))
                .isInstanceOf(RemoteMcpException.class)
                .hasMessageContaining("500");
    }

    @Test
    void rejectsABlankEndpoint() {
        assertThatThrownBy(() -> client.initialize(" ", null, null))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
