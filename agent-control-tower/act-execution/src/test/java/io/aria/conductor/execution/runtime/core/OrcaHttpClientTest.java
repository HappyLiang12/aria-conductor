package io.aria.conductor.execution.runtime.core;

import com.fasterxml.jackson.databind.JsonNode;
import com.github.tomakehurst.wiremock.junit5.WireMockRuntimeInfo;
import com.github.tomakehurst.wiremock.junit5.WireMockTest;
import io.aria.conductor.execution.adk.TaskExecutionException;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;

import static com.github.tomakehurst.wiremock.client.WireMock.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@WireMockTest(httpPort = 0)
class OrcaHttpClientTest {

    private OrcaHttpClient client(WireMockRuntimeInfo wm, String token) {
        return new OrcaHttpClient("http://localhost:" + wm.getHttpPort(), token,
                Duration.ofSeconds(5), Duration.ofSeconds(2));
    }

    @Test
    void healthReadsRuntimeFlagsAndSendsBearerToken(WireMockRuntimeInfo wm) {
        stubFor(get(urlEqualTo("/health")).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"ok\":true,\"orcadReachable\":true,"
                        + "\"opencodeVersion\":\"1.2.3\",\"playwrightAvailable\":true}")));

        OrcaHttpClient.Health health = client(wm, "bridge-secret").health();

        assertThat(health.ok()).isTrue();
        assertThat(health.orcadReachable()).isTrue();
        assertThat(health.opencodeVersion()).isEqualTo("1.2.3");
        assertThat(health.playwrightAvailable()).isTrue();
        verify(getRequestedFor(urlEqualTo("/health"))
                .withHeader("Authorization", equalTo("Bearer bridge-secret")));
    }

    @Test
    void startSessionSendsLlmAndGitEnvAndParsesResult(WireMockRuntimeInfo wm) {
        String runId = "run-http-1";
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"RUNNING\"}")));

        OrcaHttpClient.LlmConfig llm = new OrcaHttpClient.LlmConfig(
                "https://llm.example/v1", "sk-http-secret-1234567890", "gpt-4o");
        OrcaHttpClient.SessionRequest request = new OrcaHttpClient.SessionRequest(
                runId, "aria-main", "https://github.com/example/repo.git", "main",
                "do the work", "system rules", "http://aria-backend:8080/mcp",
                llm, Map.of("GITHUB_TOKEN", "ghp_http_token_1234567890",
                        "GH_TOKEN", "ghp_http_token_1234567890"),
                "http://aria-backend:8080", "wf-run-1", "node-run-1");

        OrcaHttpClient.SessionResult result = client(wm, "").startSession(request);

        assertThat(result.runId()).isEqualTo(runId);
        assertThat(result.status()).isEqualTo("RUNNING");
        assertThat(result.terminal()).isFalse();
        verify(postRequestedFor(urlEqualTo("/api/v1/sessions"))
                .withRequestBody(matchingJsonPath("$.runId", equalTo(runId)))
                .withRequestBody(matchingJsonPath("$.persistentFolder", equalTo("aria-main")))
                .withRequestBody(matchingJsonPath("$.repoUrl", equalTo("https://github.com/example/repo.git")))
                .withRequestBody(matchingJsonPath("$.baseBranch", equalTo("main")))
                .withRequestBody(matchingJsonPath("$.prompt", equalTo("do the work")))
                .withRequestBody(matchingJsonPath("$.systemPrompt", equalTo("system rules")))
                .withRequestBody(matchingJsonPath("$.mcpUrl", equalTo("http://aria-backend:8080/mcp")))
                .withRequestBody(matchingJsonPath("$.apiUrl", equalTo("http://aria-backend:8080")))
                .withRequestBody(matchingJsonPath("$.workflowRunId", equalTo("wf-run-1")))
                .withRequestBody(matchingJsonPath("$.nodeRunId", equalTo("node-run-1")))
                .withRequestBody(matchingJsonPath("$.llm.baseUrl", equalTo("https://llm.example/v1")))
                .withRequestBody(matchingJsonPath("$.llm.apiKey", equalTo("sk-http-secret-1234567890")))
                .withRequestBody(matchingJsonPath("$.llm.model", equalTo("gpt-4o")))
                .withRequestBody(matchingJsonPath("$.env.GITHUB_TOKEN", equalTo("ghp_http_token_1234567890")))
                .withRequestBody(matchingJsonPath("$.env.GH_TOKEN", equalTo("ghp_http_token_1234567890"))));
        assertThat(request.toString()).doesNotContain("sk-http-secret-1234567890")
                .doesNotContain("ghp_http_token_1234567890");
        assertThat(llm.toString()).doesNotContain("sk-http-secret-1234567890");
    }

    @Test
    void startSessionParsesOrcaSessionIdHandle(WireMockRuntimeInfo wm) {
        String runId = "run-http-orca-handle";
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"orcaSessionId\":\"term_handle_42\","
                        + "\"status\":\"RUNNING\"}")));

        OrcaHttpClient.SessionRequest request = new OrcaHttpClient.SessionRequest(
                runId, null, null, null, "hi", null, null, null, Map.of());
        OrcaHttpClient.SessionResult result = client(wm, "").startSession(request);

        assertThat(result.orcaSessionId()).isEqualTo("term_handle_42");
    }

    @Test
    void startSessionSendsRemoteMcpServersAndRedactsHeadersInToString(WireMockRuntimeInfo wm) {
        String runId = "run-http-mcp";
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"RUNNING\"}")));
        OrcaHttpClient.RemoteMcpServerConfig secured = new OrcaHttpClient.RemoteMcpServerConfig(
                "tools", "https://tools.example/mcp",
                Map.of("Authorization", "Bearer remote-secret-123456"));
        OrcaHttpClient.RemoteMcpServerConfig plain = new OrcaHttpClient.RemoteMcpServerConfig(
                "homelab", "https://homelab.example/mcp", null);
        OrcaHttpClient.RemoteMcpServerConfig blank = new OrcaHttpClient.RemoteMcpServerConfig(
                " ", "https://skip.example/mcp", null);
        OrcaHttpClient.SessionRequest request = new OrcaHttpClient.SessionRequest(
                runId, null, null, null, "hi", null, "http://aria/mcp", null, Map.of(),
                null, null, null, List.of(secured, plain, blank));

        client(wm, "").startSession(request);

        verify(postRequestedFor(urlEqualTo("/api/v1/sessions"))
                .withRequestBody(matchingJsonPath("$.remoteMcpServers[0].name", equalTo("tools")))
                .withRequestBody(matchingJsonPath("$.remoteMcpServers[0].url",
                        equalTo("https://tools.example/mcp")))
                .withRequestBody(matchingJsonPath("$.remoteMcpServers[0].headers.Authorization",
                        equalTo("Bearer remote-secret-123456")))
                .withRequestBody(matchingJsonPath("$.remoteMcpServers[1].name", equalTo("homelab")))
                .withRequestBody(notMatching("(?s).*skip\\.example.*")));
        assertThat(request.toString()).doesNotContain("remote-secret-123456");
        assertThat(secured.toString()).doesNotContain("remote-secret-123456");
    }

    @Test
    void startSessionSendsAttachmentsAndRedactsTheirContentInToString(WireMockRuntimeInfo wm) {
        String runId = "run-http-attachments";
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"RUNNING\"}")));
        byte[] content = "secret attachment body".getBytes(StandardCharsets.UTF_8);
        String base64 = Base64.getEncoder().encodeToString(content);
        OrcaHttpClient.AttachmentPayload payload = new OrcaHttpClient.AttachmentPayload(
                "notes.txt", "text/plain", base64);
        OrcaHttpClient.SessionRequest request = new OrcaHttpClient.SessionRequest(
                runId, null, null, null, "hi", null, null, null, Map.of(),
                null, null, null, List.of(), List.of(payload),
                null, null, null, null);

        client(wm, "").startSession(request);

        verify(postRequestedFor(urlEqualTo("/api/v1/sessions"))
                .withRequestBody(matchingJsonPath("$.attachments[0].filename",
                        equalTo("notes.txt")))
                .withRequestBody(matchingJsonPath("$.attachments[0].mimeType",
                        equalTo("text/plain")))
                .withRequestBody(matchingJsonPath("$.attachments[0].contentBase64",
                        equalTo(base64))));
        assertThat(payload.toString()).contains("notes.txt").contains("text/plain")
                .contains("redacted").doesNotContain(base64);
        assertThat(request.toString()).doesNotContain(base64);
    }

    @Test
    void startSessionSendsOrcaRoutingFieldsWhileKeepingLlmPayload(WireMockRuntimeInfo wm) {
        String runId = "run-http-routed";
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"RUNNING\"}")));
        OrcaHttpClient.LlmConfig llm = new OrcaHttpClient.LlmConfig(
                "https://llm.example/v1", "sk-routed-secret-1234567890", "ds");
        OrcaHttpClient.SessionRequest request = new OrcaHttpClient.SessionRequest(
                runId, null, null, null, "hi", null, null, llm, Map.of(),
                null, null, null, List.of(), List.of(),
                "opencode", "oc-model-1", "high", "wt-1");

        client(wm, "").startSession(request);

        verify(postRequestedFor(urlEqualTo("/api/v1/sessions"))
                .withRequestBody(matchingJsonPath("$.orcaAgentId", equalTo("opencode")))
                .withRequestBody(matchingJsonPath("$.orcaModelId", equalTo("oc-model-1")))
                .withRequestBody(matchingJsonPath("$.orcaEffort", equalTo("high")))
                .withRequestBody(matchingJsonPath("$.worktreeSelector", equalTo("wt-1")))
                .withRequestBody(matchingJsonPath("$.llm.model", equalTo("ds")))
                .withRequestBody(matchingJsonPath("$.llm.apiKey", equalTo("sk-routed-secret-1234567890"))));
        assertThat(request.toString()).doesNotContain("sk-routed-secret-1234567890");
    }

    @Test
    void capabilitiesPairAndMonitorCallTheRuntimeEndpoints(WireMockRuntimeInfo wm) {
        stubFor(get(urlEqualTo("/capabilities")).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"ok\":true,\"orcaVersion\":\"1.4.318\",\"agents\":[],\"pairedDeviceCount\":1}")));
        stubFor(get(urlEqualTo("/capabilities?refresh=true")).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"ok\":true,\"orcaVersion\":\"1.4.318\",\"agents\":[],\"pairedDeviceCount\":2}")));
        stubFor(post(urlEqualTo("/pair")).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"ok\":true,\"endpoint\":\"100.122.154.65:19478\","
                        + "\"scope\":\"mobile\",\"url\":\"orca://pair/secret-code\",\"qr\":\"data:image/png;base64,AAA\"}")));
        stubFor(get(urlEqualTo("/monitor")).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"ok\":true,\"worktrees\":[],\"agents\":[],\"workers\":[],\"memory\":null}")));

        OrcaHttpClient client = client(wm, "bridge-secret");

        assertThat(client.getCapabilities(false).path("pairedDeviceCount").asInt()).isEqualTo(1);
        assertThat(client.getCapabilities(true).path("pairedDeviceCount").asInt()).isEqualTo(2);
        JsonNode pair = client.createPairing("100.122.154.65", true);
        assertThat(pair.path("ok").asBoolean()).isTrue();
        assertThat(pair.path("endpoint").asText()).isEqualTo("100.122.154.65:19478");
        assertThat(client.getMonitor().path("ok").asBoolean()).isTrue();

        verify(getRequestedFor(urlEqualTo("/capabilities"))
                .withHeader("Authorization", equalTo("Bearer bridge-secret")));
        verify(postRequestedFor(urlEqualTo("/pair"))
                .withRequestBody(matchingJsonPath("$.address", equalTo("100.122.154.65")))
                .withRequestBody(matchingJsonPath("$.mobile", equalToJson("true"))));
        verify(getRequestedFor(urlEqualTo("/monitor")));
    }

    @Test
    void getSessionParsesToolCallsAndTokenUsage(WireMockRuntimeInfo wm) {
        String runId = "run-http-2";
        stubFor(get(urlEqualTo("/api/v1/sessions/" + runId)).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"completed\","
                        + "\"outputText\":\"finished\",\"errorMessage\":null,"
                        + "\"toolCalls\":[{\"id\":\"call-1\",\"toolName\":\"bash\","
                        + "\"arguments\":{\"command\":\"ls\"},\"result\":\"ok\","
                        + "\"status\":\"completed\",\"createdAt\":\"2026-12-15T10:00:00Z\"}],"
                        + "\"tokenUsage\":{\"inputTokens\":11,\"outputTokens\":7,\"totalTokens\":18}}")));

        OrcaHttpClient.SessionResult result = client(wm, "").getSession(runId);

        assertThat(result.status()).isEqualTo("COMPLETED");
        assertThat(result.completed()).isTrue();
        assertThat(result.outputText()).isEqualTo("finished");
        assertThat(result.toolCalls()).singleElement().satisfies(call -> {
            assertThat(call.id()).isEqualTo("call-1");
            assertThat(call.toolName()).isEqualTo("bash");
            assertThat(call.arguments()).contains("\"command\":\"ls\"");
            assertThat(call.result()).isEqualTo("ok");
            assertThat(call.status()).isEqualTo("COMPLETED");
            assertThat(call.createdAt()).isEqualTo(Instant.parse("2026-12-15T10:00:00Z"));
        });
        assertThat(result.tokenUsage().inputTokens()).isEqualTo(11L);
        assertThat(result.tokenUsage().outputTokens()).isEqualTo(7L);
        assertThat(result.tokenUsage().totalTokens()).isEqualTo(18L);
    }

    @Test
    void stopAndDeleteCallTheRuntimeEndpoints(WireMockRuntimeInfo wm) {
        String runId = "run-http-3";
        stubFor(post(urlEqualTo("/api/v1/sessions/" + runId + "/stop")).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"stopped\":true}")));
        stubFor(delete(urlEqualTo("/api/v1/sessions/" + runId)).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"deleted\":true}")));

        OrcaHttpClient client = client(wm, "");
        assertThat(client.stopSession(runId)).isTrue();
        client.deleteSession(runId);

        verify(postRequestedFor(urlEqualTo("/api/v1/sessions/" + runId + "/stop")));
        verify(deleteRequestedFor(urlEqualTo("/api/v1/sessions/" + runId)));
    }

    @Test
    void stopSessionReturnsFalseOnMalformedHttp200Body(WireMockRuntimeInfo wm) {
        String runId = "run-http-malformed-stop";
        stubFor(post(urlEqualTo("/api/v1/sessions/" + runId + "/stop")).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("not-json")));

        assertThat(client(wm, "").stopSession(runId)).isFalse();
    }

    @Test
    void malformedRuntimeBaseUrlMapsToTaskExecutionException(WireMockRuntimeInfo wm) {
        OrcaHttpClient client = new OrcaHttpClient("http://bad host", "", Duration.ofSeconds(1),
                Duration.ofMillis(200));

        assertThatThrownBy(client::health)
                .isInstanceOf(TaskExecutionException.class);
    }

    @Test
    void non2xxResponseMapsToProviderErrorWithoutLeakingSecrets(WireMockRuntimeInfo wm) {
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(500).withHeader("Content-Type", "application/json")
                .withBody("{\"error\":\"provider failed for key sk-http-secret-1234567890\"}")));
        OrcaHttpClient.SessionRequest request = new OrcaHttpClient.SessionRequest(
                "run-http-4", null, null, null, "hello", null, null,
                new OrcaHttpClient.LlmConfig("https://llm.example/v1",
                        "sk-http-secret-1234567890", "gpt-4o"),
                Map.of());

        assertThatThrownBy(() -> client(wm, "").startSession(request))
                .isInstanceOf(TaskExecutionException.class)
                .hasMessageContaining("HTTP 500")
                .hasMessageNotContaining("sk-http-secret-1234567890");
    }

    @Test
    void syncQoderCredentialSendsTokenAndParsesResult(WireMockRuntimeInfo wm) {
        stubFor(put(urlEqualTo("/api/v1/qoder/credential")).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"ok\":true,\"synced\":true,\"modelCount\":2,"
                        + "\"models\":[{\"id\":\"m1\"},{\"id\":\"m2\"}]}")));

        OrcaHttpClient.QoderSyncResult result = client(wm, "bridge-secret")
                .syncQoderCredential("pat-qoder-secret-1234");

        assertThat(result.synced()).isTrue();
        assertThat(result.modelCount()).isEqualTo(2);
        assertThat(result.error()).isNull();
        verify(putRequestedFor(urlEqualTo("/api/v1/qoder/credential"))
                .withHeader("Authorization", equalTo("Bearer bridge-secret"))
                .withRequestBody(matchingJsonPath("$.token", equalTo("pat-qoder-secret-1234"))));
    }

    @Test
    void syncQoderCredentialDefaultsMissingFields(WireMockRuntimeInfo wm) {
        stubFor(put(urlEqualTo("/api/v1/qoder/credential")).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"ok\":true}")));

        OrcaHttpClient.QoderSyncResult result = client(wm, "").syncQoderCredential("pat-defaults");

        assertThat(result.synced()).isTrue();
        assertThat(result.modelCount()).isZero();
        assertThat(result.error()).isNull();
    }

    @Test
    void syncQoderCredentialMapsFailuresWithoutLeakingToken(WireMockRuntimeInfo wm) {
        String token = "pat-qoder-secret-9876543210";
        stubFor(put(urlEqualTo("/api/v1/qoder/credential")).willReturn(aResponse()
                .withStatus(500).withHeader("Content-Type", "application/json")
                .withBody("{\"error\":\"could not persist token " + token + "\"}")));

        assertThatThrownBy(() -> client(wm, "").syncQoderCredential(token))
                .isInstanceOf(TaskExecutionException.class)
                .hasMessageContaining("HTTP 500")
                .hasMessageNotContaining(token);
    }

    @Test
    void deleteQoderCredentialCallsTheRuntimeEndpoint(WireMockRuntimeInfo wm) {
        stubFor(delete(urlEqualTo("/api/v1/qoder/credential")).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"ok\":true,\"deleted\":true}")));

        client(wm, "bridge-secret").deleteQoderCredential();

        verify(deleteRequestedFor(urlEqualTo("/api/v1/qoder/credential"))
                .withHeader("Authorization", equalTo("Bearer bridge-secret")));
    }

    @Test
    void deleteQoderCredentialToleratesNotFound(WireMockRuntimeInfo wm) {
        stubFor(delete(urlEqualTo("/api/v1/qoder/credential")).willReturn(aResponse()
                .withStatus(404).withHeader("Content-Type", "application/json")
                .withBody("{\"error\":\"not found\"}")));

        client(wm, "").deleteQoderCredential();

        verify(deleteRequestedFor(urlEqualTo("/api/v1/qoder/credential")));
    }

    @Test
    void unreachableRuntimeMapsToProviderError(WireMockRuntimeInfo wm) {
        int port = wm.getHttpPort();
        OrcaHttpClient client = new OrcaHttpClient("http://localhost:" + (port + 1), "",
                Duration.ofSeconds(1), Duration.ofMillis(200));

        assertThatThrownBy(client::health)
                .isInstanceOf(TaskExecutionException.class)
                .hasMessageContaining("Orca runtime is unreachable");
    }
}
