package io.aria.conductor.execution.runtime.core;

import com.github.tomakehurst.wiremock.junit5.WireMockRuntimeInfo;
import com.github.tomakehurst.wiremock.junit5.WireMockTest;
import io.aria.conductor.agent.repository.LlmProviderRepository;
import io.aria.conductor.common.AriaConstants;
import io.aria.conductor.common.model.LlmProvider;
import io.aria.conductor.common.model.LlmProviderType;
import io.aria.conductor.common.model.ToolCall;
import io.aria.conductor.common.model.ToolCallStatus;
import io.aria.conductor.common.model.WorkflowNodeRun;
import io.aria.conductor.common.repository.WorkflowNodeRunRepository;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.execution.adk.TaskExecutionException;
import io.aria.conductor.execution.credential.CoreCredentialService;
import io.aria.conductor.execution.git.GitTokenSource;
import io.aria.conductor.execution.llm.LlmProperties;
import io.aria.conductor.execution.mcp.registry.RemoteMcpForwardingResolver;
import io.aria.conductor.execution.repository.ToolCallRepository;
import io.aria.conductor.execution.runtime.CoreEvent;
import io.aria.conductor.execution.runtime.CoreResult;
import io.aria.conductor.execution.runtime.CoreSession;
import io.aria.conductor.execution.runtime.CoreTask;
import io.aria.conductor.execution.runtime.RuntimeHandle;
import io.aria.conductor.execution.runtime.SecretBundle;
import io.aria.conductor.execution.telemetry.RunTelemetryService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletionException;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicReference;

import static com.github.tomakehurst.wiremock.client.WireMock.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@WireMockTest(httpPort = 0)
class OrcaCoreAdapterTest {

    private final LlmProviderRepository providers = mock(LlmProviderRepository.class);
    private final ToolCallRepository toolCalls = mock(ToolCallRepository.class);
    private final WorkflowNodeRunRepository workflowNodeRuns = mock(WorkflowNodeRunRepository.class);
    private final LlmProperties llmProperties = new LlmProperties();
    private final AtomicReference<String> token = new AtomicReference<>();
    private final GitTokenSource tokenSource = token::get;
    private OrcaProperties properties;
    private OrcaHttpClient client;
    private OrcaCoreAdapter adapter;

    @BeforeEach
    void setUp(WireMockRuntimeInfo wm) {
        properties = new OrcaProperties();
        properties.setEndpoint("http://localhost:" + wm.getHttpPort());
        properties.setMcpUrl("http://aria-backend:8080/mcp");
        properties.setHealthCacheTtl(Duration.ofSeconds(30));
        properties.setHealthTimeout(Duration.ofSeconds(1));
        properties.setRequestTimeout(Duration.ofSeconds(5));
        properties.setPollInterval(Duration.ofMillis(10));
        llmProperties.setBaseUrl("https://fallback.example/v1");
        llmProperties.setApiKey("sk-fallback-key-1234567890");
        llmProperties.setModel("fallback-model");
        client = new OrcaHttpClient(properties.getEndpoint(), "", properties.getRequestTimeout(),
                properties.getHealthTimeout());
        adapter = new OrcaCoreAdapter(client, properties, providers, llmProperties, tokenSource,
                toolCalls, workflowNodeRuns);
        when(providers.findByActiveTrue()).thenReturn(Optional.empty());
        when(toolCalls.findById(any())).thenReturn(Optional.empty());
        when(toolCalls.save(any(ToolCall.class))).thenAnswer(inv -> inv.getArgument(0));
        when(workflowNodeRuns.findFirstByAgentRunId(any())).thenReturn(Optional.empty());
    }

    @Test
    void serviceHealthyProbesHealthAndCachesTheResult() {
        stubFor(get(urlEqualTo("/health")).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"ok\":true,\"orcadReachable\":true,"
                        + "\"opencodeVersion\":\"1.0\",\"playwrightAvailable\":true}")));

        assertThat(adapter.serviceHealthy()).isTrue();
        assertThat(adapter.serviceHealthy()).isTrue();

        com.github.tomakehurst.wiremock.client.WireMock.verify(1,
                getRequestedFor(urlEqualTo("/health")));
    }

    @Test
    void serviceHealthyReportsFalseWhenTheRuntimeIsUnhealthy() {
        stubFor(get(urlEqualTo("/health")).willReturn(aResponse()
                .withStatus(500).withBody("broken")));

        assertThat(adapter.serviceHealthy()).isFalse();
    }

    @Test
    void promptInjectsActiveProviderAndFreshGitTokenAndPersistsToolCalls() {
        when(providers.findByActiveTrue()).thenReturn(Optional.of(LlmProvider.builder()
                .name("active")
                .type(LlmProviderType.OPENAI)
                .baseUrl("https://active.example/v1")
                .apiKey("sk-active-key-1234567890")
                .defaultModel("active-model")
                .active(true)
                .build()));
        token.set("ghp_first_token_1234567890");

        UUID runId = UUID.randomUUID();
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"RUNNING\"}")));
        stubFor(get(urlEqualTo("/api/v1/sessions/" + runId)).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"COMPLETED\","
                        + "\"outputText\":\"all done\","
                        + "\"toolCalls\":[{\"id\":\"call-1\",\"toolName\":\"bash\","
                        + "\"arguments\":{\"command\":\"echo hi\"},\"result\":\"hi\","
                        + "\"status\":\"COMPLETED\",\"createdAt\":\"2026-12-15T10:00:00Z\"}],"
                        + "\"tokenUsage\":{\"inputTokens\":12,\"outputTokens\":8,\"totalTokens\":20}}")));

        CoreSession session = adapter.open(handle(runId), spec(runId), new SecretBundle(null, Map.of()));
        List<CoreEvent> events = new CopyOnWriteArrayList<>();
        CoreResult result = session.prompt(new CoreTask("system rules", List.of(), "do the work"),
                events::add, Instant.now().plusSeconds(30)).toCompletableFuture().join();

        assertThat(session.sessionId()).isEqualTo("orca-" + runId);
        assertThat(result.finalOutput()).isEqualTo("all done");
        assertThat(result.cancelled()).isFalse();
        assertThat(result.usage().inputTokens()).isEqualTo(12L);
        assertThat(result.usage().outputTokens()).isEqualTo(8L);
        assertThat(result.usage().observedModel()).isEqualTo("active-model");

        com.github.tomakehurst.wiremock.client.WireMock.verify(postRequestedFor(urlEqualTo("/api/v1/sessions"))
                .withRequestBody(matchingJsonPath("$.runId", equalTo(runId.toString())))
                .withRequestBody(matchingJsonPath("$.prompt", equalTo("do the work")))
                .withRequestBody(matchingJsonPath("$.systemPrompt", equalTo("system rules")))
                .withRequestBody(matchingJsonPath("$.mcpUrl", equalTo("http://aria-backend:8080/mcp")))
                .withRequestBody(matchingJsonPath("$.apiUrl", equalTo("http://aria-backend:8080")))
                .withRequestBody(matchingJsonPath("$.llm.baseUrl", equalTo("https://active.example/v1")))
                .withRequestBody(matchingJsonPath("$.llm.apiKey", equalTo("sk-active-key-1234567890")))
                .withRequestBody(matchingJsonPath("$.llm.model", equalTo("active-model")))
                .withRequestBody(matchingJsonPath("$.env.GITHUB_TOKEN", equalTo("ghp_first_token_1234567890")))
                .withRequestBody(matchingJsonPath("$.env.GH_TOKEN", equalTo("ghp_first_token_1234567890"))));

        assertThat(events).extracting(CoreEvent::type)
                .contains("tool.call", "tool.result", "usage");
        assertThat(events.stream().filter(e -> "tool.call".equals(e.type())).findFirst().orElseThrow()
                .payloadJson()).contains("call-1").contains("bash").contains("echo hi");
        assertThat(events.stream().filter(e -> "tool.result".equals(e.type())).findFirst().orElseThrow()
                .payloadJson()).contains("call-1").contains("\"result\":\"hi\"");

        ArgumentCaptor<ToolCall> saved = ArgumentCaptor.forClass(ToolCall.class);
        verify(toolCalls).save(saved.capture());
        ToolCall row = saved.getValue();
        assertThat(row.getId()).isEqualTo(RunTelemetryService.toolCallRowId(runId, "call-1"));
        assertThat(row.getRunId()).isEqualTo(runId);
        assertThat(row.getToolName()).isEqualTo("bash");
        assertThat(row.getArguments()).contains("echo hi");
        assertThat(row.getResult()).isEqualTo("hi");
        assertThat(row.getStatus()).isEqualTo(ToolCallStatus.COMPLETED);
        assertThat(row.getCreatedAt()).isEqualTo(Instant.parse("2026-12-15T10:00:00Z"));

        // Per-launch credential resolution: the next launch carries the newly stored token.
        token.set("ghp_second_token_0987654321");
        UUID secondRun = UUID.randomUUID();
        stubFor(get(urlEqualTo("/api/v1/sessions/" + secondRun)).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + secondRun + "\",\"status\":\"COMPLETED\","
                        + "\"outputText\":\"second\"}")));
        CoreSession second = adapter.open(handle(secondRun), spec(secondRun), new SecretBundle(null, Map.of()));
        CoreResult secondResult = second.prompt(new CoreTask("", List.of(), "next"),
                event -> { }, Instant.now().plusSeconds(30)).toCompletableFuture().join();
        assertThat(secondResult.finalOutput()).isEqualTo("second");
        com.github.tomakehurst.wiremock.client.WireMock.verify(postRequestedFor(urlEqualTo("/api/v1/sessions"))
                .withRequestBody(matchingJsonPath("$.runId", equalTo(secondRun.toString())))
                .withRequestBody(matchingJsonPath("$.env.GITHUB_TOKEN", equalTo("ghp_second_token_0987654321"))));
    }

    @Test
    void ariaAgentUsesThePersistentFolderWhileOtherAgentsUseEphemeralRunWorkspaces() {
        UUID ariaRun = UUID.randomUUID();
        UUID workerRun = UUID.randomUUID();
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + ariaRun + "\",\"status\":\"RUNNING\"}")));
        stubFor(get(urlEqualTo("/api/v1/sessions/" + ariaRun)).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + ariaRun + "\",\"status\":\"COMPLETED\","
                        + "\"outputText\":\"aria\"}")));
        stubFor(get(urlEqualTo("/api/v1/sessions/" + workerRun)).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + workerRun + "\",\"status\":\"COMPLETED\","
                        + "\"outputText\":\"worker\"}")));

        CoreSession aria = adapter.open(handle(ariaRun),
                spec(ariaRun, AriaConstants.ARIA_AGENT_ID), new SecretBundle(null, Map.of()));
        CoreResult ariaResult = aria.prompt(new CoreTask("", List.of(), "hello"),
                event -> { }, Instant.now().plusSeconds(30)).toCompletableFuture().join();
        CoreSession worker = adapter.open(handle(workerRun),
                spec(workerRun, UUID.randomUUID()), new SecretBundle(null, Map.of()));
        CoreResult workerResult = worker.prompt(new CoreTask("", List.of(), "hello"),
                event -> { }, Instant.now().plusSeconds(30)).toCompletableFuture().join();

        assertThat(ariaResult.finalOutput()).isEqualTo("aria");
        assertThat(workerResult.finalOutput()).isEqualTo("worker");
        com.github.tomakehurst.wiremock.client.WireMock.verify(
                postRequestedFor(urlEqualTo("/api/v1/sessions"))
                        .withRequestBody(matchingJsonPath("$.runId", equalTo(ariaRun.toString())))
                        .withRequestBody(matchingJsonPath("$.persistentFolder",
                                equalTo(OrcaCoreAdapter.ARIA_PERSISTENT_FOLDER))));
        com.github.tomakehurst.wiremock.client.WireMock.verify(
                postRequestedFor(urlEqualTo("/api/v1/sessions"))
                        .withRequestBody(matchingJsonPath("$.runId", equalTo(workerRun.toString())))
                        .withRequestBody(notMatching("(?s).*\"persistentFolder\".*")));
    }

    @Test
    void failedRuntimeSessionSurfacesTheRuntimeErrorMessage() {
        UUID runId = UUID.randomUUID();
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"RUNNING\"}")));
        stubFor(get(urlEqualTo("/api/v1/sessions/" + runId)).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"FAILED\","
                        + "\"errorMessage\":\"model refused the request\"}")));

        CoreSession session = adapter.open(handle(runId), spec(runId), new SecretBundle(null, Map.of()));
        assertThatThrownBy(() -> session.prompt(new CoreTask(null, List.of(), "hello"),
                event -> { }, Instant.now().plusSeconds(30)).toCompletableFuture().join())
                .isInstanceOf(CompletionException.class)
                .hasCauseInstanceOf(TaskExecutionException.class)
                .hasMessageContaining("model refused the request");
    }

    @Test
    void promptForwardsOrcaRoutingFieldsFromTheExecutionSpecWhileKeepingLlm() {
        UUID runId = UUID.randomUUID();
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"RUNNING\"}")));
        stubFor(get(urlEqualTo("/api/v1/sessions/" + runId)).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"COMPLETED\","
                        + "\"outputText\":\"ok\"}")));
        io.aria.conductor.execution.runtime.ExecutionSpec routed =
                new io.aria.conductor.execution.runtime.ExecutionSpec(runId, UUID.randomUUID(),
                        "orca", ExecutionMode.HOST, null, null, null,
                        Instant.now().plusSeconds(3600),
                        "opencode", "oc-model-1", "high", "wt-1");

        CoreSession session = adapter.open(handle(runId), routed, new SecretBundle(null, Map.of()));
        session.prompt(new CoreTask("", List.of(), "work"), event -> { },
                Instant.now().plusSeconds(30)).toCompletableFuture().join();

        com.github.tomakehurst.wiremock.client.WireMock.verify(
                postRequestedFor(urlEqualTo("/api/v1/sessions"))
                        .withRequestBody(matchingJsonPath("$.orcaAgentId", equalTo("opencode")))
                        .withRequestBody(matchingJsonPath("$.orcaModelId", equalTo("oc-model-1")))
                        .withRequestBody(matchingJsonPath("$.orcaEffort", equalTo("high")))
                        .withRequestBody(matchingJsonPath("$.worktreeSelector", equalTo("wt-1")))
                        .withRequestBody(matchingJsonPath("$.llm.model", equalTo("fallback-model")))
                        .withRequestBody(matchingJsonPath("$.llm.baseUrl",
                                equalTo("https://fallback.example/v1"))));
    }

    @Test
    void promptPassesWorkflowContextAndConfiguredApiUrlToTheRuntime() {
        properties.setApiUrl("https://aria-api.example/");
        UUID runId = UUID.randomUUID();
        when(workflowNodeRuns.findFirstByAgentRunId(runId.toString())).thenReturn(Optional.of(
                WorkflowNodeRun.builder()
                        .id("node-run-1")
                        .workflowRunId("wf-run-1")
                        .nodeId("sandbox_dev")
                        .kind("AGENT")
                        .status("RUNNING")
                        .build()));
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"RUNNING\"}")));
        stubFor(get(urlEqualTo("/api/v1/sessions/" + runId)).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"COMPLETED\","
                        + "\"outputText\":\"ok\"}")));

        CoreSession session = adapter.open(handle(runId), spec(runId), new SecretBundle(null, Map.of()));
        session.prompt(new CoreTask("", List.of(), "work"), event -> { },
                Instant.now().plusSeconds(30)).toCompletableFuture().join();

        com.github.tomakehurst.wiremock.client.WireMock.verify(
                postRequestedFor(urlEqualTo("/api/v1/sessions"))
                        .withRequestBody(matchingJsonPath("$.apiUrl",
                                equalTo("https://aria-api.example")))
                        .withRequestBody(matchingJsonPath("$.workflowRunId",
                                equalTo("wf-run-1")))
                        .withRequestBody(matchingJsonPath("$.nodeRunId",
                                equalTo("node-run-1"))));
    }

    @Test
    void forwardsResolvedRemoteMcpServersToTheRuntime() {
        RemoteMcpForwardingResolver resolver = mock(RemoteMcpForwardingResolver.class);
        UUID runId = UUID.randomUUID();
        when(resolver.resolveForRun(any(), any())).thenReturn(List.of(
                new OrcaHttpClient.RemoteMcpServerConfig("tools", "https://tools.example/mcp",
                        Map.of("Authorization", "Bearer adp-secret-123456"))));
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"RUNNING\"}")));
        stubFor(get(urlEqualTo("/api/v1/sessions/" + runId)).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"COMPLETED\","
                        + "\"outputText\":\"ok\"}")));
        OrcaCoreAdapter withResolver = new OrcaCoreAdapter(client, properties, providers,
                llmProperties, tokenSource, toolCalls, workflowNodeRuns,
                java.time.Clock.systemUTC(), resolver);

        CoreSession session = withResolver.open(handle(runId), spec(runId),
                new SecretBundle(null, Map.of()));
        session.prompt(new CoreTask("", List.of(), "work"), event -> { },
                Instant.now().plusSeconds(30)).toCompletableFuture().join();

        com.github.tomakehurst.wiremock.client.WireMock.verify(
                postRequestedFor(urlEqualTo("/api/v1/sessions"))
                        .withRequestBody(matchingJsonPath("$.remoteMcpServers[0].name",
                                equalTo("tools")))
                        .withRequestBody(matchingJsonPath("$.remoteMcpServers[0].headers.Authorization",
                                equalTo("Bearer adp-secret-123456"))));
    }

    @Test
    void qoderLaunchPrefersThePersonalAccessTokenFromTheCredentialBundle() {
        CoreCredentialService credentialService = mock(CoreCredentialService.class);
        when(credentialService.tryResolveValue(CoreCredentialService.QODER_CORE_ID))
                .thenReturn(Optional.of("pat-from-service-1234"));
        OrcaCoreAdapter withCredentials = adapterWithCredentials(credentialService);
        UUID runId = UUID.randomUUID();
        stubCompletedSession(runId);

        CoreSession session = withCredentials.open(handle(runId), spec(runId, "qoder"),
                new SecretBundle("qoder:operator", Map.of(
                        CoreCredentialService.QODER_ENVIRONMENT_VARIABLE, "pat-from-bundle-1234")));
        session.prompt(new CoreTask("", List.of(), "work"), event -> { },
                Instant.now().plusSeconds(30)).toCompletableFuture().join();

        com.github.tomakehurst.wiremock.client.WireMock.verify(
                postRequestedFor(urlEqualTo("/api/v1/sessions"))
                        .withRequestBody(matchingJsonPath("$.env.QODER_PERSONAL_ACCESS_TOKEN",
                                equalTo("pat-from-bundle-1234"))));
        verify(credentialService, never()).tryResolveValue(any());
    }

    @Test
    void qoderLaunchFallsBackToTheCoreCredentialServiceWhenUnconfigured() {
        CoreCredentialService credentialService = mock(CoreCredentialService.class);
        when(credentialService.tryResolveValue(CoreCredentialService.QODER_CORE_ID))
                .thenReturn(Optional.of("pat-from-service-1234"));
        OrcaCoreAdapter withCredentials = adapterWithCredentials(credentialService);
        UUID runId = UUID.randomUUID();
        stubCompletedSession(runId);

        CoreSession session = withCredentials.open(handle(runId), spec(runId, "qoder"),
                new SecretBundle(null, Map.of()));
        session.prompt(new CoreTask("", List.of(), "work"), event -> { },
                Instant.now().plusSeconds(30)).toCompletableFuture().join();

        com.github.tomakehurst.wiremock.client.WireMock.verify(
                postRequestedFor(urlEqualTo("/api/v1/sessions"))
                        .withRequestBody(matchingJsonPath("$.env.QODER_PERSONAL_ACCESS_TOKEN",
                                equalTo("pat-from-service-1234"))));
    }

    @Test
    void qoderLaunchWithoutAConfiguredCredentialDoesNotThrowAndOmitsTheToken() {
        CoreCredentialService credentialService = mock(CoreCredentialService.class);
        when(credentialService.tryResolveValue(CoreCredentialService.QODER_CORE_ID))
                .thenReturn(Optional.empty());
        OrcaCoreAdapter withCredentials = adapterWithCredentials(credentialService);
        UUID runId = UUID.randomUUID();
        stubCompletedSession(runId);

        assertThatCode(() -> withCredentials.open(handle(runId), spec(runId, "qoder"),
                new SecretBundle(null, Map.of()))).doesNotThrowAnyException();
        CoreSession session = withCredentials.open(handle(runId), spec(runId, "qoder"),
                new SecretBundle(null, Map.of()));

        session.prompt(new CoreTask("", List.of(), "work"), event -> { },
                Instant.now().plusSeconds(30)).toCompletableFuture().join();

        com.github.tomakehurst.wiremock.client.WireMock.verify(
                postRequestedFor(urlEqualTo("/api/v1/sessions"))
                        .withRequestBody(notMatching("(?s).*QODER_PERSONAL_ACCESS_TOKEN.*")));
        assertThat(adapter.open(handle(UUID.randomUUID()), spec(runId, "qoder"), null)).isNotNull();
    }

    @Test
    void qoderTokenResolutionErrorsNeverBreakOpen() {
        CoreCredentialService credentialService = mock(CoreCredentialService.class);
        when(credentialService.tryResolveValue(CoreCredentialService.QODER_CORE_ID))
                .thenThrow(new IllegalStateException("credential read failed"));
        OrcaCoreAdapter withCredentials = adapterWithCredentials(credentialService);
        UUID runId = UUID.randomUUID();
        stubCompletedSession(runId);

        assertThatCode(() -> withCredentials.open(handle(runId), spec(runId, "qoder"),
                new SecretBundle(null, Map.of()))).doesNotThrowAnyException();
        CoreSession session = withCredentials.open(handle(runId), spec(runId, "qoder"),
                new SecretBundle(null, Map.of()));
        session.prompt(new CoreTask("", List.of(), "work"), event -> { },
                Instant.now().plusSeconds(30)).toCompletableFuture().join();

        com.github.tomakehurst.wiremock.client.WireMock.verify(
                postRequestedFor(urlEqualTo("/api/v1/sessions"))
                        .withRequestBody(notMatching("(?s).*QODER_PERSONAL_ACCESS_TOKEN.*")));
    }

    @Test
    void nonQoderAgentWithoutACredentialBundleDoesNotResolveOrForwardAToken() {
        CoreCredentialService credentialService = mock(CoreCredentialService.class);
        when(credentialService.tryResolveValue(CoreCredentialService.QODER_CORE_ID))
                .thenReturn(Optional.of("pat-should-not-be-used"));
        OrcaCoreAdapter withCredentials = adapterWithCredentials(credentialService);
        UUID runId = UUID.randomUUID();
        stubCompletedSession(runId);

        CoreSession session = withCredentials.open(handle(runId), spec(runId, "opencode"),
                new SecretBundle(null, Map.of()));
        session.prompt(new CoreTask("", List.of(), "work"), event -> { },
                Instant.now().plusSeconds(30)).toCompletableFuture().join();

        com.github.tomakehurst.wiremock.client.WireMock.verify(
                postRequestedFor(urlEqualTo("/api/v1/sessions"))
                        .withRequestBody(notMatching("(?s).*QODER_PERSONAL_ACCESS_TOKEN.*")));
        verify(credentialService, never()).tryResolveValue(any());
    }

    @Test
    void nonQoderAgentStillForwardsATokenProvidedInTheCredentialBundle() {
        CoreCredentialService credentialService = mock(CoreCredentialService.class);
        OrcaCoreAdapter withCredentials = adapterWithCredentials(credentialService);
        UUID runId = UUID.randomUUID();
        stubCompletedSession(runId);

        CoreSession session = withCredentials.open(handle(runId), spec(runId, "opencode"),
                new SecretBundle("qoder:operator", Map.of(
                        CoreCredentialService.QODER_ENVIRONMENT_VARIABLE, "pat-from-bundle-5678")));
        session.prompt(new CoreTask("", List.of(), "work"), event -> { },
                Instant.now().plusSeconds(30)).toCompletableFuture().join();

        com.github.tomakehurst.wiremock.client.WireMock.verify(
                postRequestedFor(urlEqualTo("/api/v1/sessions"))
                        .withRequestBody(matchingJsonPath("$.env.QODER_PERSONAL_ACCESS_TOKEN",
                                equalTo("pat-from-bundle-5678"))));
        verify(credentialService, never()).tryResolveValue(any());
    }

    private OrcaCoreAdapter adapterWithCredentials(CoreCredentialService credentialService) {
        return new OrcaCoreAdapter(client, properties, providers, llmProperties, tokenSource,
                toolCalls, workflowNodeRuns, java.time.Clock.systemUTC(), null, null,
                credentialService);
    }

    private void stubCompletedSession(UUID runId) {
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"RUNNING\"}")));
        stubFor(get(urlEqualTo("/api/v1/sessions/" + runId)).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"COMPLETED\","
                        + "\"outputText\":\"ok\"}")));
    }

    private static RuntimeHandle handle(UUID runId) {
        return new RuntimeHandle(runId, ExecutionMode.HOST, "orca-" + runId,
                "orca-" + runId, URI.create("http://localhost:19478"));
    }

    private static io.aria.conductor.execution.runtime.ExecutionSpec spec(UUID runId) {
        return spec(runId, UUID.randomUUID());
    }

    private static io.aria.conductor.execution.runtime.ExecutionSpec spec(UUID runId,
            UUID agentId) {
        return new io.aria.conductor.execution.runtime.ExecutionSpec(runId, agentId, "orca",
                ExecutionMode.HOST, null, null, null, Instant.now().plusSeconds(3600));
    }

    private static io.aria.conductor.execution.runtime.ExecutionSpec spec(UUID runId,
            String orcaAgentId) {
        return new io.aria.conductor.execution.runtime.ExecutionSpec(runId, UUID.randomUUID(),
                "orca", ExecutionMode.HOST, null, null, null,
                Instant.now().plusSeconds(3600), orcaAgentId, null, null, null);
    }
}
