package io.aria.conductor.execution.runtime.core;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.aria.conductor.execution.adk.TaskExecutionException;
import io.aria.conductor.execution.security.CredentialRedactor;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Dependency-free HTTP client for the split orca-runtime control server.
 *
 * <p>The runtime is an independent service (default
 * {@code http://localhost:19478}); this client only speaks JSON over HTTP and
 * never logs request bodies, provider keys or GitHub tokens. Errors are mapped
 * to {@link TaskExecutionException} with a redacted message that never carries
 * a credential.
 */
public class OrcaHttpClient implements AutoCloseable {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);

    private final String baseUrl;
    private final String bridgeToken;
    private final Duration requestTimeout;
    private final Duration healthTimeout;
    private final HttpClient httpClient;

    public OrcaHttpClient(String baseUrl, String bridgeToken,
            Duration requestTimeout, Duration healthTimeout) {
        String normalized = baseUrl == null || baseUrl.isBlank()
                ? "http://localhost:19478" : baseUrl.trim();
        while (normalized.endsWith("/")) {
            normalized = normalized.substring(0, normalized.length() - 1);
        }
        this.baseUrl = normalized;
        this.bridgeToken = bridgeToken == null ? "" : bridgeToken.trim();
        this.requestTimeout = requestTimeout == null ? Duration.ofSeconds(180) : requestTimeout;
        this.healthTimeout = healthTimeout == null ? Duration.ofSeconds(2) : healthTimeout;
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(CONNECT_TIMEOUT)
                .version(HttpClient.Version.HTTP_1_1)
                .build();
    }

    public OrcaHttpClient(String baseUrl) {
        this(baseUrl, "", Duration.ofSeconds(180), Duration.ofSeconds(2));
    }

    public String baseUrl() {
        return baseUrl;
    }

    @Override
    public void close() {
        httpClient.close();
    }

    // ------------------------------------------------------------------ API

    public Health health() {
        HttpResponse<String> response = send("GET", "/health", null, healthTimeout);
        requireSuccess("GET", "/health", response);
        JsonNode node = parseBody(response.body(), "GET", "/health");
        return new Health(
                node.has("ok") ? node.path("ok").asBoolean(false) : true,
                node.path("orcadReachable").asBoolean(false),
                textOrNull(node, "opencodeVersion"),
                node.path("playwrightAvailable").asBoolean(false));
    }

    public JsonNode getCapabilities(boolean refresh) {
        String path = refresh ? "/capabilities?refresh=true" : "/capabilities";
        HttpResponse<String> response = send("GET", path, null, requestTimeout);
        requireSuccess("GET", "/capabilities", response);
        return parseBody(response.body(), "GET", "/capabilities");
    }

    /** Requests a pairing payload; the returned URL/QR is never logged by this client. */
    public JsonNode createPairing(String address, boolean mobile) {
        ObjectNode body = MAPPER.createObjectNode();
        if (address != null && !address.isBlank()) {
            body.put("address", address.trim());
        }
        body.put("mobile", mobile);
        HttpResponse<String> response = send("POST", "/pair", toJson(body), requestTimeout);
        requireSuccess("POST", "/pair", response);
        return parseBody(response.body(), "POST", "/pair");
    }

    public JsonNode getMonitor() {
        HttpResponse<String> response = send("GET", "/monitor", null, requestTimeout);
        requireSuccess("GET", "/monitor", response);
        return parseBody(response.body(), "GET", "/monitor");
    }

    public SessionResult startSession(SessionRequest request) {
        String body = toJson(buildSessionBody(request));
        HttpResponse<String> response = send("POST", "/api/v1/sessions", body, requestTimeout);
        requireSuccess("POST", "/api/v1/sessions", response);
        return parseSession(parseBody(response.body(), "POST", "/api/v1/sessions"));
    }

    public SessionResult getSession(String runId) {
        String path = "/api/v1/sessions/" + encodeSegment(runId);
        HttpResponse<String> response = send("GET", path, null, requestTimeout);
        requireSuccess("GET", "/api/v1/sessions/{runId}", response);
        return parseSession(parseBody(response.body(), "GET", "/api/v1/sessions/{runId}"));
    }

    public boolean stopSession(String runId) {
        String path = "/api/v1/sessions/" + encodeSegment(runId) + "/stop";
        HttpResponse<String> response = send("POST", path, null, requestTimeout);
        requireSuccess("POST", "/api/v1/sessions/{runId}/stop", response);
        if (response.body() == null || response.body().isBlank()) {
            return true;
        }
        try {
            JsonNode node = MAPPER.readTree(response.body());
            return !node.has("stopped") || node.path("stopped").asBoolean(true);
        } catch (IOException e) {
            return false;
        }
    }

    public void deleteSession(String runId) {
        String path = "/api/v1/sessions/" + encodeSegment(runId);
        HttpResponse<String> response = send("DELETE", path, null, requestTimeout);
        int status = response.statusCode();
        if (status == 404 || status / 100 == 2) {
            return;
        }
        requireSuccess("DELETE", "/api/v1/sessions/{runId}", response);
    }

    public QoderSyncResult syncQoderCredential(String token) {
        String secret = token == null ? "" : token;
        ObjectNode body = MAPPER.createObjectNode();
        body.put("token", secret);
        HttpResponse<String> response = send("PUT", "/api/v1/qoder/credential",
                toJson(body), requestTimeout);
        requireSuccessRedacting("PUT", "/api/v1/qoder/credential", response, secret);
        JsonNode node = parseBody(response.body(), "PUT", "/api/v1/qoder/credential");
        return new QoderSyncResult(
                node.path("synced").asBoolean(true),
                node.path("modelCount").asInt(0),
                textOrNull(node, "error"));
    }

    public void deleteQoderCredential() {
        HttpResponse<String> response = send("DELETE", "/api/v1/qoder/credential",
                null, requestTimeout);
        int status = response.statusCode();
        if (status == 404 || status / 100 == 2) {
            return;
        }
        requireSuccess("DELETE", "/api/v1/qoder/credential", response);
    }

    // ------------------------------------------------------------------ request encoding

    private ObjectNode buildSessionBody(SessionRequest request) {
        ObjectNode body = MAPPER.createObjectNode();
        putIfPresent(body, "runId", request.runId());
        putIfPresent(body, "persistentFolder", request.persistentFolder());
        putIfPresent(body, "repoUrl", request.repoUrl());
        putIfPresent(body, "baseBranch", request.baseBranch());
        putIfPresent(body, "prompt", request.prompt());
        putIfPresent(body, "systemPrompt", request.systemPrompt());
        putIfPresent(body, "mcpUrl", request.mcpUrl());
        putIfPresent(body, "apiUrl", request.apiUrl());
        putIfPresent(body, "workflowRunId", request.workflowRunId());
        putIfPresent(body, "nodeRunId", request.nodeRunId());
        putIfPresent(body, "orcaAgentId", request.orcaAgentId());
        putIfPresent(body, "orcaModelId", request.orcaModelId());
        putIfPresent(body, "orcaEffort", request.orcaEffort());
        putIfPresent(body, "worktreeSelector", request.worktreeSelector());
        if (request.remoteMcpServers() != null && !request.remoteMcpServers().isEmpty()) {
            var servers = body.putArray("remoteMcpServers");
            for (RemoteMcpServerConfig server : request.remoteMcpServers()) {
                if (server == null || server.name() == null || server.name().isBlank()
                        || server.url() == null || server.url().isBlank()) {
                    continue;
                }
                ObjectNode item = servers.addObject();
                item.put("name", server.name().trim());
                item.put("url", server.url().trim());
                if (!server.headers().isEmpty()) {
                    ObjectNode headers = item.putObject("headers");
                    for (Map.Entry<String, String> header : server.headers().entrySet()) {
                        if (header.getKey() != null && !header.getKey().isBlank()
                                && header.getValue() != null && !header.getValue().isBlank()) {
                            headers.put(header.getKey(), header.getValue());
                        }
                    }
                }
            }
            if (servers.isEmpty()) {
                body.remove("remoteMcpServers");
            }
        }
        if (request.attachments() != null && !request.attachments().isEmpty()) {
            var attachments = body.putArray("attachments");
            for (AttachmentPayload attachment : request.attachments()) {
                if (attachment == null) {
                    continue;
                }
                ObjectNode item = attachments.addObject();
                putIfPresent(item, "filename", attachment.filename());
                putIfPresent(item, "mimeType", attachment.mimeType());
                if (attachment.contentBase64() != null) {
                    item.put("contentBase64", attachment.contentBase64());
                }
            }
            if (attachments.isEmpty()) {
                body.remove("attachments");
            }
        }
        if (request.llm() != null) {
            ObjectNode llm = body.putObject("llm");
            putIfPresent(llm, "baseUrl", request.llm().baseUrl());
            putIfPresent(llm, "apiKey", request.llm().apiKey());
            putIfPresent(llm, "model", request.llm().model());
        }
        if (request.env() != null && !request.env().isEmpty()) {
            ObjectNode env = body.putObject("env");
            for (Map.Entry<String, String> entry : request.env().entrySet()) {
                if (entry.getKey() != null && !entry.getKey().isBlank()
                        && entry.getValue() != null && !entry.getValue().isBlank()) {
                    env.put(entry.getKey(), entry.getValue());
                }
            }
        }
        return body;
    }

    private static void putIfPresent(ObjectNode node, String field, String value) {
        if (value != null && !value.isBlank()) {
            node.put(field, value);
        }
    }

    // ------------------------------------------------------------------ response parsing

    private SessionResult parseSession(JsonNode node) {
        String runId = textOrNull(node, "runId");
        String rawStatus = textOrNull(node, "status");
        String status = rawStatus == null || rawStatus.isBlank()
                ? "RUNNING" : rawStatus.trim().toUpperCase(Locale.ROOT);
        String outputText = textOrNull(node, "outputText");
        if (outputText == null) {
            outputText = textOrNull(node, "output");
        }
        String errorMessage = textOrNull(node, "errorMessage");
        if (errorMessage == null) {
            errorMessage = textOrNull(node, "error");
        }
        String orcaSessionId = textOrNull(node, "orcaSessionId");
        if (orcaSessionId == null) {
            orcaSessionId = textOrNull(node, "orca_session_id");
        }
        List<ToolCallData> toolCalls = parseToolCalls(node.get("toolCalls"));
        TokenUsage usage = parseUsage(node.get("tokenUsage"));
        if (usage == null) {
            usage = parseUsage(node.get("usage"));
        }
        return new SessionResult(runId, orcaSessionId, status, outputText, errorMessage, toolCalls, usage);
    }

    private List<ToolCallData> parseToolCalls(JsonNode array) {
        if (array == null || !array.isArray()) {
            return List.of();
        }
        List<ToolCallData> calls = new ArrayList<>();
        int index = 0;
        for (JsonNode item : array) {
            if (item == null || !item.isObject()) {
                index++;
                continue;
            }
            String id = firstText(item, "id", "toolCallId", "callId", "callID");
            if (id == null || id.isBlank()) {
                id = "call-" + (index + 1);
            }
            String toolName = firstText(item, "toolName", "tool", "name");
            if (toolName == null || toolName.isBlank()) {
                toolName = "unknown";
            }
            String arguments = valueAsText(firstNode(item, "arguments", "input", "args"));
            String result = valueAsText(firstNode(item, "result", "output"));
            String rawStatus = firstText(item, "status");
            String status = rawStatus == null || rawStatus.isBlank()
                    ? (result == null || result.isBlank() ? "RUNNING" : "COMPLETED")
                    : rawStatus.trim().toUpperCase(Locale.ROOT);
            Instant createdAt = parseInstant(firstText(item, "createdAt"));
            calls.add(new ToolCallData(id, toolName, arguments, result, status, createdAt));
            index++;
        }
        return calls;
    }

    private TokenUsage parseUsage(JsonNode node) {
        if (node == null || !node.isObject()) {
            return null;
        }
        Long input = firstLong(node, "inputTokens", "input_tokens", "input", "prompt_tokens", "promptTokens");
        Long output = firstLong(node, "outputTokens", "output_tokens", "output", "completion_tokens", "completionTokens");
        Long total = firstLong(node, "totalTokens", "total_tokens", "total");
        String model = firstText(node, "model", "observedModel");
        if (input == null && output == null && total == null && model == null) {
            return null;
        }
        return new TokenUsage(input, output, total, model);
    }

    private static String firstText(JsonNode node, String... fields) {
        for (String field : fields) {
            JsonNode value = node.get(field);
            if (value != null && value.isTextual() && !value.asText().isBlank()) {
                return value.asText();
            }
        }
        return null;
    }

    private static JsonNode firstNode(JsonNode node, String... fields) {
        for (String field : fields) {
            JsonNode value = node.get(field);
            if (value != null && !value.isNull()) {
                return value;
            }
        }
        return null;
    }

    private static String valueAsText(JsonNode value) {
        if (value == null || value.isNull()) {
            return null;
        }
        if (value.isTextual()) {
            return value.asText();
        }
        try {
            return MAPPER.writeValueAsString(value);
        } catch (IOException e) {
            return value.toString();
        }
    }

    private static Long firstLong(JsonNode node, String... fields) {
        for (String field : fields) {
            JsonNode value = node.get(field);
            if (value == null || value.isNull()) {
                continue;
            }
            if (value.isIntegralNumber()) {
                long number = value.asLong();
                if (number >= 0) {
                    return number;
                }
            } else if (value.isTextual() && !value.asText().isBlank()) {
                try {
                    long number = Long.parseLong(value.asText().trim());
                    if (number >= 0) {
                        return number;
                    }
                } catch (NumberFormatException ignored) {
                    // not a counter
                }
            }
        }
        return null;
    }

    private static Instant parseInstant(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            return Instant.parse(value.trim());
        } catch (RuntimeException e) {
            return null;
        }
    }

    private static String textOrNull(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value != null && value.isTextual() ? value.asText() : null;
    }

    // ------------------------------------------------------------------ transport

    private JsonNode parseBody(String body, String method, String path) {
        try {
            JsonNode node = MAPPER.readTree(body == null || body.isBlank() ? "{}" : body);
            if (node == null || !node.isObject()) {
                throw new TaskExecutionException(TaskExecutionException.Cause.PROVIDER_ERROR,
                        "Orca runtime " + method + " " + path + " returned a non-object JSON body");
            }
            return node;
        } catch (IOException e) {
            throw new TaskExecutionException(TaskExecutionException.Cause.PROVIDER_ERROR,
                    "Orca runtime " + method + " " + path + " returned an unreadable JSON body");
        }
    }

    private String toJson(JsonNode node) {
        try {
            return MAPPER.writeValueAsString(node);
        } catch (IOException e) {
            throw new TaskExecutionException(TaskExecutionException.Cause.PROVIDER_ERROR,
                    "Could not serialize the Orca session request");
        }
    }

    private HttpResponse<String> send(String method, String path, String body, Duration timeout) {
        HttpRequest.Builder builder;
        try {
            builder = HttpRequest.newBuilder(URI.create(baseUrl + path))
                    .timeout(timeout)
                    .header("Accept", "application/json");
        } catch (IllegalArgumentException e) {
            throw new TaskExecutionException(TaskExecutionException.Cause.PROVIDER_ERROR,
                    "Orca runtime URL is invalid for " + method + " " + path);
        }
        if (!bridgeToken.isEmpty()) {
            builder.header("Authorization", "Bearer " + bridgeToken);
        }
        if (body == null) {
            builder.method(method, HttpRequest.BodyPublishers.noBody());
        } else {
            builder.header("Content-Type", "application/json");
            builder.method(method, HttpRequest.BodyPublishers.ofString(body));
        }
        try {
            return httpClient.send(builder.build(), HttpResponse.BodyHandlers.ofString());
        } catch (HttpTimeoutException e) {
            throw new TaskExecutionException(TaskExecutionException.Cause.TIMEOUT,
                    "Orca runtime " + method + " " + path + " timed out after " + timeout.toMillis() + "ms");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new TaskExecutionException(TaskExecutionException.Cause.ABORTED,
                    "Orca runtime " + method + " " + path + " was interrupted");
        } catch (IOException e) {
            throw new TaskExecutionException(TaskExecutionException.Cause.PROVIDER_ERROR,
                    "Orca runtime is unreachable at " + baseUrl + " (" + method + " " + path + ": "
                            + e.getClass().getSimpleName() + ")");
        }
    }

    private static void requireSuccess(String method, String path, HttpResponse<String> response) {
        int status = response.statusCode();
        if (status / 100 == 2) {
            return;
        }
        String detail = response.body() == null ? "" : CredentialRedactor.redact(response.body());
        if (detail.length() > 400) {
            detail = detail.substring(0, 400) + "...";
        }
        detail = detail.replace('\n', ' ').replace('\r', ' ').trim();
        throw new TaskExecutionException(TaskExecutionException.Cause.PROVIDER_ERROR,
                "Orca runtime " + method + " " + path + " returned HTTP " + status
                        + (detail.isEmpty() ? "" : ": " + detail));
    }

    private static void requireSuccessRedacting(String method, String path,
            HttpResponse<String> response, String secret) {
        try {
            requireSuccess(method, path, response);
        } catch (TaskExecutionException e) {
            String message = e.getMessage();
            if (message != null && secret != null && !secret.isEmpty()
                    && message.contains(secret)) {
                message = message.replace(secret, CredentialRedactor.MASK);
                throw new TaskExecutionException(e.cause(), message);
            }
            throw e;
        }
    }

    private static String encodeSegment(String value) {
        return URLEncoder.encode(value == null ? "" : value, StandardCharsets.UTF_8)
                .replace("+", "%20");
    }

    // ------------------------------------------------------------------ wire types

    public record Health(boolean ok, boolean orcadReachable, String opencodeVersion,
            boolean playwrightAvailable) {
    }

    public record QoderSyncResult(boolean synced, int modelCount, String error) {
    }

    public record LlmConfig(String baseUrl, String apiKey, String model) {
        @Override
        public String toString() {
            return "LlmConfig[baseUrl=" + baseUrl + ", model=" + model + ", apiKey=redacted]";
        }
    }

    public record RemoteMcpServerConfig(String name, String url, Map<String, String> headers) {

        public RemoteMcpServerConfig {
            headers = headers == null ? Map.of() : Map.copyOf(headers);
        }

        @Override
        public String toString() {
            return "RemoteMcpServerConfig[name=" + name + ", url=" + url + ", headers=redacted]";
        }
    }

    public record AttachmentPayload(String filename, String mimeType, String contentBase64) {
        @Override
        public String toString() {
            return "AttachmentPayload[filename=" + filename + ", mimeType=" + mimeType
                    + ", contentBase64=redacted]";
        }
    }

    public record SessionRequest(String runId, String persistentFolder, String repoUrl,
            String baseBranch, String prompt, String systemPrompt, String mcpUrl,
            LlmConfig llm, Map<String, String> env, String apiUrl,
            String workflowRunId, String nodeRunId,
            List<RemoteMcpServerConfig> remoteMcpServers,
            List<AttachmentPayload> attachments,
            String orcaAgentId, String orcaModelId, String orcaEffort,
            String worktreeSelector) {

        public SessionRequest {
            env = env == null ? Map.of() : Map.copyOf(env);
            remoteMcpServers = remoteMcpServers == null ? List.of() : List.copyOf(remoteMcpServers);
            attachments = attachments == null ? List.of() : List.copyOf(attachments);
        }

        public SessionRequest(String runId, String persistentFolder, String repoUrl,
                String baseBranch, String prompt, String systemPrompt, String mcpUrl,
                LlmConfig llm, Map<String, String> env, String apiUrl,
                String workflowRunId, String nodeRunId,
                List<RemoteMcpServerConfig> remoteMcpServers) {
            this(runId, persistentFolder, repoUrl, baseBranch, prompt, systemPrompt, mcpUrl,
                    llm, env, apiUrl, workflowRunId, nodeRunId, remoteMcpServers,
                    List.of(), null, null, null, null);
        }

        public SessionRequest(String runId, String persistentFolder, String repoUrl,
                String baseBranch, String prompt, String systemPrompt, String mcpUrl,
                LlmConfig llm, Map<String, String> env) {
            this(runId, persistentFolder, repoUrl, baseBranch, prompt, systemPrompt, mcpUrl,
                    llm, env, null, null, null, List.of(), List.of(), null, null, null, null);
        }

        public SessionRequest(String runId, String persistentFolder, String repoUrl,
                String baseBranch, String prompt, String systemPrompt, String mcpUrl,
                LlmConfig llm, Map<String, String> env, String apiUrl,
                String workflowRunId, String nodeRunId) {
            this(runId, persistentFolder, repoUrl, baseBranch, prompt, systemPrompt, mcpUrl,
                    llm, env, apiUrl, workflowRunId, nodeRunId, List.of(), List.of(),
                    null, null, null, null);
        }

        @Override
        public String toString() {
            return "SessionRequest[runId=" + runId + ", persistentFolder=" + persistentFolder
                    + ", mcpUrl=" + mcpUrl + ", apiUrl=" + apiUrl
                    + ", workflowRunId=" + workflowRunId + ", nodeRunId=" + nodeRunId
                    + ", remoteMcpServers=" + remoteMcpServers.size()
                    + ", attachments=" + attachments.size()
                    + ", orcaAgentId=" + orcaAgentId + ", orcaModelId=" + orcaModelId
                    + ", orcaEffort=" + orcaEffort + ", worktreeSelector=" + worktreeSelector
                    + ", llm=" + llm + ", env=redacted]";
        }
    }

    public record ToolCallData(String id, String toolName, String arguments, String result,
            String status, Instant createdAt) {
    }

    public record TokenUsage(Long inputTokens, Long outputTokens, Long totalTokens, String model) {

        public boolean reported() {
            return inputTokens != null || outputTokens != null || totalTokens != null;
        }
    }

    public record SessionResult(String runId, String orcaSessionId, String status,
            String outputText, String errorMessage, List<ToolCallData> toolCalls,
            TokenUsage tokenUsage) {

        public SessionResult {
            toolCalls = toolCalls == null ? List.of() : List.copyOf(toolCalls);
        }

        public boolean terminal() {
            return "COMPLETED".equals(status) || "FAILED".equals(status) || "CANCELLED".equals(status);
        }

        public boolean failed() {
            return "FAILED".equals(status);
        }

        public boolean cancelled() {
            return "CANCELLED".equals(status);
        }

        public boolean completed() {
            return "COMPLETED".equals(status);
        }
    }

    /** Convenience builder for a request env map with an optional GitHub token. */
    public static Map<String, String> gitEnv(String token) {
        if (token == null || token.isBlank()) {
            return Map.of();
        }
        Map<String, String> env = new LinkedHashMap<>();
        env.put("GITHUB_TOKEN", token);
        env.put("GH_TOKEN", token);
        return Map.copyOf(env);
    }
}
