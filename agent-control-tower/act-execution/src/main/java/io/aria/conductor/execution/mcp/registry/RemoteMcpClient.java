package io.aria.conductor.execution.mcp.registry;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.aria.conductor.common.security.OutboundUrlGuard;
import io.aria.conductor.execution.security.CredentialRedactor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;

/**
 * Minimal JSON-RPC 2.0 MCP client over Streamable HTTP. Requests advertise both
 * {@code application/json} and {@code text/event-stream}; responses are accepted in
 * either shape. A server-assigned {@code Mcp-Session-Id} header is captured on
 * {@code initialize} and echoed on later calls.
 */
@Component
public class RemoteMcpClient {

    private static final String PROTOCOL_VERSION = "2025-03-26";
    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(10);
    private static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(30);

    private final HttpClient http;
    private final ObjectMapper mapper = new ObjectMapper();
    private final AtomicLong requestIds = new AtomicLong();

    @Value("${aria.security.allow-loopback-urls:true}")
    private boolean allowLoopbackUrls = true;

    public RemoteMcpClient() {
        this(HttpClient.newBuilder().connectTimeout(CONNECT_TIMEOUT).build());
    }

    public RemoteMcpClient(HttpClient http) {
        this.http = http;
    }

    public RemoteMcpClient(HttpClient http, boolean allowLoopbackUrls) {
        this.http = http;
        this.allowLoopbackUrls = allowLoopbackUrls;
    }

    public RemoteMcpSession initialize(String endpointUrl, String authHeaderName, String authSecret) {
        Map<String, Object> params = new LinkedHashMap<>();
        params.put("protocolVersion", PROTOCOL_VERSION);
        params.put("capabilities", Map.of());
        params.put("clientInfo", Map.of("name", "aria-conductor", "version", "0.1.0"));
        JsonRpcResponse response = send(endpointUrl, null, authHeaderName, authSecret, "initialize", params);
        notification(endpointUrl, response.sessionId(), authHeaderName, authSecret, "notifications/initialized");
        return new RemoteMcpSession(response.sessionId(), response.result());
    }

    public List<RemoteTool> listTools(String endpointUrl, String sessionId,
                                      String authHeaderName, String authSecret) {
        JsonRpcResponse response = send(endpointUrl, sessionId, authHeaderName, authSecret,
                "tools/list", Map.of());
        JsonNode tools = response.result().path("tools");
        if (!tools.isArray()) {
            throw new RemoteMcpException("MCP tools/list returned no tools array");
        }
        List<RemoteTool> result = new ArrayList<>();
        for (JsonNode tool : tools) {
            JsonNode schema = tool.path("inputSchema");
            result.add(new RemoteTool(
                    tool.path("name").asText(),
                    tool.hasNonNull("description") ? tool.path("description").asText() : null,
                    schema.isMissingNode() || schema.isNull() ? mapper.createObjectNode() : schema));
        }
        return result;
    }

    public JsonNode callTool(String endpointUrl, String sessionId,
                             String authHeaderName, String authSecret,
                             String toolName, Map<String, Object> arguments) {
        Map<String, Object> params = new LinkedHashMap<>();
        params.put("name", toolName);
        params.put("arguments", arguments == null ? Map.of() : arguments);
        return send(endpointUrl, sessionId, authHeaderName, authSecret, "tools/call", params).result();
    }

    private JsonRpcResponse send(String endpointUrl, String sessionId,
                                 String authHeaderName, String authSecret,
                                 String method, Object params) {
        long id = requestIds.incrementAndGet();
        ObjectNode request = mapper.createObjectNode();
        request.put("jsonrpc", "2.0");
        request.put("id", id);
        request.put("method", method);
        request.set("params", mapper.valueToTree(params == null ? Map.of() : params));

        HttpResponse<String> response = exchange(endpointUrl, request, sessionId, authHeaderName, authSecret);
        ensureHttpSuccess(response, endpointUrl);

        String contentType = response.headers().firstValue("Content-Type").orElse("");
        JsonNode payload = parsePayload(response.body(), contentType, id);
        JsonNode error = payload.path("error");
        if (error.isObject()) {
            throw new RemoteMcpException("MCP JSON-RPC error " + error.path("code").asInt()
                    + ": " + error.path("message").asText("unknown error"));
        }
        JsonNode result = payload.path("result");
        if (result.isMissingNode() || result.isNull()) {
            result = mapper.createObjectNode();
        }
        String responseSessionId = response.headers().firstValue("Mcp-Session-Id").orElse(null);
        return new JsonRpcResponse(responseSessionId, result);
    }

    private void notification(String endpointUrl, String sessionId,
                              String authHeaderName, String authSecret, String method) {
        ObjectNode request = mapper.createObjectNode();
        request.put("jsonrpc", "2.0");
        request.put("method", method);
        request.set("params", mapper.createObjectNode());
        HttpResponse<String> response = exchange(endpointUrl, request, sessionId, authHeaderName, authSecret);
        ensureHttpSuccess(response, endpointUrl);
    }

    private HttpResponse<String> exchange(String endpointUrl, ObjectNode request, String sessionId,
                                          String authHeaderName, String authSecret) {
        if (endpointUrl == null || endpointUrl.isBlank()) {
            throw new IllegalArgumentException("remote MCP endpoint is required");
        }
        URI endpoint = OutboundUrlGuard.validate(endpointUrl, allowLoopbackUrls);
        HttpRequest.Builder builder = HttpRequest.newBuilder(endpoint)
                .timeout(REQUEST_TIMEOUT)
                .header("Content-Type", "application/json")
                .header("Accept", "application/json, text/event-stream")
                .POST(HttpRequest.BodyPublishers.ofString(writeJson(request)));
        if (sessionId != null && !sessionId.isBlank()) {
            builder.header("Mcp-Session-Id", sessionId);
        }
        if (authHeaderName != null && !authHeaderName.isBlank()
                && authSecret != null && !authSecret.isBlank()) {
            builder.header(authHeaderName, authSecret);
        }
        try {
            return http.send(builder.build(), HttpResponse.BodyHandlers.ofString());
        } catch (IOException e) {
            throw new RemoteMcpException("could not reach MCP server at " + endpointUrl + ": " + e.getMessage(), e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RemoteMcpException("interrupted while calling MCP server at " + endpointUrl, e);
        }
    }

    private static void ensureHttpSuccess(HttpResponse<String> response, String endpointUrl) {
        if (response.statusCode() < 200 || response.statusCode() >= 300) {
            throw new RemoteMcpException("MCP server returned HTTP " + response.statusCode()
                    + " for " + endpointUrl + ": " + abbreviate(response.body()));
        }
    }

    private JsonNode parsePayload(String body, String contentType, long requestId) {
        if (body == null || body.isBlank()) {
            return mapper.createObjectNode();
        }
        String trimmed = body.trim();
        if (contentType.toLowerCase(Locale.ROOT).contains("text/event-stream")
                || trimmed.startsWith("event:") || trimmed.startsWith("data:")) {
            return parseSse(trimmed, requestId);
        }
        try {
            return mapper.readTree(body);
        } catch (JsonProcessingException e) {
            throw new RemoteMcpException("MCP server returned invalid JSON: " + e.getOriginalMessage(), e);
        }
    }

    private JsonNode parseSse(String body, long requestId) {
        JsonNode matched = null;
        JsonNode last = null;
        String delimiter = body.contains("\r\n\r\n") ? "\r\n\r\n" : "\n\n";
        for (String event : body.split(Pattern.quote(delimiter))) {
            StringBuilder data = new StringBuilder();
            for (String line : event.split("\\r?\\n")) {
                if (!line.startsWith("data:")) {
                    continue;
                }
                String value = line.substring("data:".length());
                if (value.startsWith(" ")) {
                    value = value.substring(1);
                }
                if (!data.isEmpty()) {
                    data.append('\n');
                }
                data.append(value);
            }
            if (data.isEmpty()) {
                continue;
            }
            try {
                JsonNode node = mapper.readTree(data.toString());
                if (node == null || !node.isObject()) {
                    continue;
                }
                last = node;
                if (node.path("id").asLong(Long.MIN_VALUE) == requestId) {
                    matched = node;
                }
            } catch (JsonProcessingException ignored) {
                // A keep-alive or non-JSON event must not fail the call.
            }
        }
        JsonNode payload = matched != null ? matched : last;
        if (payload == null) {
            throw new RemoteMcpException("MCP SSE response contained no JSON-RPC payload");
        }
        return payload;
    }

    private String writeJson(Object value) {
        try {
            return mapper.writeValueAsString(value);
        } catch (JsonProcessingException e) {
            throw new RemoteMcpException("could not encode MCP request", e);
        }
    }

    private static String abbreviate(String body) {
        if (body == null || body.isBlank()) {
            return "<empty body>";
        }
        String redacted = CredentialRedactor.redact(body);
        return redacted.length() <= 500 ? redacted : redacted.substring(0, 500) + "...";
    }

    private record JsonRpcResponse(String sessionId, JsonNode result) {
    }
}
