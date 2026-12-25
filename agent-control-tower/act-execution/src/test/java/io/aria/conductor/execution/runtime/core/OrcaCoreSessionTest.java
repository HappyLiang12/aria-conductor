package io.aria.conductor.execution.runtime.core;

import com.github.tomakehurst.wiremock.junit5.WireMockRuntimeInfo;
import com.github.tomakehurst.wiremock.junit5.WireMockTest;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.execution.adk.TaskExecutionException;
import io.aria.conductor.execution.runtime.CoreAttachment;
import io.aria.conductor.execution.runtime.CoreSession;
import io.aria.conductor.execution.runtime.CoreTask;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletionException;

import static com.github.tomakehurst.wiremock.client.WireMock.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;

@WireMockTest(httpPort = 0)
class OrcaCoreSessionTest {

    private OrcaCoreSession session(WireMockRuntimeInfo wm, UUID runId) {
        OrcaProperties properties = new OrcaProperties();
        properties.setEndpoint("http://localhost:" + wm.getHttpPort());
        properties.setRequestTimeout(Duration.ofSeconds(5));
        properties.setPollInterval(Duration.ofMillis(10));
        OrcaHttpClient client = new OrcaHttpClient(properties.getEndpoint(), "",
                properties.getRequestTimeout(), Duration.ofSeconds(2));
        return new OrcaCoreSession("orca-" + runId, runId, client, properties, null, Map.of(),
                null, null, null, null);
    }

    private void stubCompleted(WireMockRuntimeInfo wm, UUID runId) {
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"COMPLETED\","
                        + "\"outputText\":\"ok\"}")));
    }

    @Test
    void startSessionPersistsTheRuntimeOrcaSessionIdOntoTheRun(WireMockRuntimeInfo wm) {
        UUID runId = UUID.randomUUID();
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"orcaSessionId\":\"term_handle_42\","
                        + "\"status\":\"COMPLETED\",\"outputText\":\"ok\"}")));
        OrcaProperties properties = new OrcaProperties();
        properties.setEndpoint("http://localhost:" + wm.getHttpPort());
        properties.setRequestTimeout(Duration.ofSeconds(5));
        properties.setPollInterval(Duration.ofMillis(10));
        OrcaHttpClient client = new OrcaHttpClient(properties.getEndpoint(), "",
                properties.getRequestTimeout(), Duration.ofSeconds(2));
        RunRepository runs = mock(RunRepository.class);

        OrcaCoreSession session = new OrcaCoreSession("orca-" + runId, runId, client, properties,
                null, Map.of(), null, null, null, null, null, null, null, List.of(),
                null, null, null, null, runs);
        session.prompt(new CoreTask(null, List.of(), "hello"), event -> { },
                Instant.now().plusSeconds(10)).toCompletableFuture().join();

        org.mockito.Mockito.verify(runs).updateOrcaSessionId(eq(runId), eq("term_handle_42"), any(Instant.class));
    }

    @Test
    void textAttachmentContentIsInlinedInPromptAndForwardedAsPayload(WireMockRuntimeInfo wm) {
        UUID runId = UUID.randomUUID();
        stubCompleted(wm, runId);
        String text = "order notes for Acme";
        CoreAttachment attachment = new CoreAttachment("text/plain",
                text.getBytes(StandardCharsets.UTF_8), "notes.txt");
        CoreTask task = new CoreTask("system rules", List.of(), "summarize",
                List.of(attachment));

        CoreSession session = session(wm, runId);
        session.prompt(task, event -> { }, Instant.now().plusSeconds(10))
                .toCompletableFuture().join();

        String expectedBase64 = Base64.getEncoder()
                .encodeToString(text.getBytes(StandardCharsets.UTF_8));
        verify(postRequestedFor(urlEqualTo("/api/v1/sessions"))
                .withRequestBody(matchingJsonPath("$.prompt",
                        containing("[Attachment: notes.txt (text/plain)]")))
                .withRequestBody(matchingJsonPath("$.prompt", containing(text)))
                .withRequestBody(matchingJsonPath("$.prompt", containing("[/Attachment]")))
                .withRequestBody(matchingJsonPath("$.attachments[0].filename",
                        equalTo("notes.txt")))
                .withRequestBody(matchingJsonPath("$.attachments[0].mimeType",
                        equalTo("text/plain")))
                .withRequestBody(matchingJsonPath("$.attachments[0].contentBase64",
                        equalTo(expectedBase64))));
    }

    @Test
    void binaryAttachmentIsForwardedAndReferencedByWorkspacePath(WireMockRuntimeInfo wm) {
        UUID runId = UUID.randomUUID();
        stubCompleted(wm, runId);
        byte[] png = new byte[] {
                (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A
        };
        CoreAttachment attachment = new CoreAttachment("image/png", png, "shot.png");
        CoreTask task = new CoreTask("", List.of(), "look at this", List.of(attachment));

        CoreSession session = session(wm, runId);
        session.prompt(task, event -> { }, Instant.now().plusSeconds(10))
                .toCompletableFuture().join();

        String expectedBase64 = Base64.getEncoder().encodeToString(png);
        verify(postRequestedFor(urlEqualTo("/api/v1/sessions"))
                .withRequestBody(matchingJsonPath("$.prompt", containing(
                        "[Attachment: shot.png (image/png, 8 bytes) — saved in workspace "
                                + ".aria-attachments/shot.png]")))
                .withRequestBody(matchingJsonPath("$.prompt", notMatching("(?s).*\\[/Attachment\\].*")))
                .withRequestBody(matchingJsonPath("$.attachments[0].filename",
                        equalTo("shot.png")))
                .withRequestBody(matchingJsonPath("$.attachments[0].mimeType",
                        equalTo("image/png")))
                .withRequestBody(matchingJsonPath("$.attachments[0].contentBase64",
                        equalTo(expectedBase64))));
    }

    @Test
    void oversizedTextAttachmentIsTruncatedWithNotice(WireMockRuntimeInfo wm) {
        UUID runId = UUID.randomUUID();
        stubCompleted(wm, runId);
        byte[] large = new byte[64 * 1024 + 17];
        Arrays.fill(large, (byte) 'a');
        CoreAttachment attachment = new CoreAttachment("text/plain", large, "big.txt");
        CoreTask task = new CoreTask("", List.of(), "read", List.of(attachment));

        CoreSession session = session(wm, runId);
        session.prompt(task, event -> { }, Instant.now().plusSeconds(10))
                .toCompletableFuture().join();

        verify(postRequestedFor(urlEqualTo("/api/v1/sessions"))
                .withRequestBody(matchingJsonPath("$.prompt",
                        containing("[Attachment: big.txt (text/plain)]")))
                .withRequestBody(matchingJsonPath("$.prompt", containing("[/Attachment]")))
                .withRequestBody(matchingJsonPath("$.prompt", containing("truncated"))));
    }

    @Test
    @org.junit.jupiter.api.Timeout(5)
    void aTimedOutStartSessionAttemptsBestEffortCleanup(WireMockRuntimeInfo wm) {
        UUID runId = UUID.randomUUID();
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withFixedDelay(500).withStatus(202)
                .withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"RUNNING\"}")));
        stubFor(post(urlEqualTo("/api/v1/sessions/" + runId + "/stop"))
                .willReturn(aResponse().withStatus(200)));
        stubFor(delete(urlEqualTo("/api/v1/sessions/" + runId))
                .willReturn(aResponse().withStatus(204)));

        OrcaProperties properties = new OrcaProperties();
        properties.setEndpoint("http://localhost:" + wm.getHttpPort());
        properties.setRequestTimeout(Duration.ofMillis(100));
        properties.setPollInterval(Duration.ofMillis(10));
        OrcaHttpClient client = new OrcaHttpClient(properties.getEndpoint(), "",
                properties.getRequestTimeout(), Duration.ofSeconds(2));
        OrcaCoreSession session = new OrcaCoreSession("orca-" + runId, runId, client, properties,
                null, Map.of(), null, null, null, null);

        Throwable failure = catchThrowable(() -> session.prompt(
                new CoreTask("", List.of(), "hello"), event -> { }, null)
                .toCompletableFuture().join());

        assertThat(failure).isNotNull();
        Throwable cause = failure instanceof CompletionException && failure.getCause() != null
                ? failure.getCause() : failure;
        assertThat(cause).isInstanceOf(TaskExecutionException.class);
        assertThat(((TaskExecutionException) cause).cause()).isEqualTo(TaskExecutionException.Cause.TIMEOUT);
        verify(postRequestedFor(urlEqualTo("/api/v1/sessions/" + runId + "/stop")));
        verify(deleteRequestedFor(urlEqualTo("/api/v1/sessions/" + runId)));
    }

    @Test
    @org.junit.jupiter.api.Timeout(10)
    void anUnboundedTurnWithoutADeadlineStopsAfterTheFallbackPollCeiling(WireMockRuntimeInfo wm) {
        UUID runId = UUID.randomUUID();
        stubFor(post(urlEqualTo("/api/v1/sessions")).willReturn(aResponse()
                .withStatus(202).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"RUNNING\"}")));
        stubFor(get(urlPathEqualTo("/api/v1/sessions/" + runId)).willReturn(aResponse()
                .withStatus(200).withHeader("Content-Type", "application/json")
                .withBody("{\"runId\":\"" + runId + "\",\"status\":\"RUNNING\"}")));
        stubFor(post(urlEqualTo("/api/v1/sessions/" + runId + "/stop"))
                .willReturn(aResponse().withStatus(200)));

        OrcaProperties properties = new OrcaProperties();
        properties.setEndpoint("http://localhost:" + wm.getHttpPort());
        properties.setRequestTimeout(Duration.ofSeconds(5));
        properties.setPollInterval(Duration.ofMillis(1));
        OrcaHttpClient client = new OrcaHttpClient(properties.getEndpoint(), "",
                properties.getRequestTimeout(), Duration.ofSeconds(2));
        OrcaCoreSession session = new OrcaCoreSession("orca-" + runId, runId, client, properties,
                null, Map.of(), null, null, null, null);

        Throwable failure = catchThrowable(() -> session.prompt(
                new CoreTask("", List.of(), "hello"), event -> { }, null)
                .toCompletableFuture().join());

        assertThat(failure).isNotNull();
        Throwable cause = failure instanceof CompletionException && failure.getCause() != null
                ? failure.getCause() : failure;
        assertThat(cause).isInstanceOf(TaskExecutionException.class);
        assertThat(((TaskExecutionException) cause).cause()).isEqualTo(TaskExecutionException.Cause.TIMEOUT);
        verify(postRequestedFor(urlEqualTo("/api/v1/sessions/" + runId + "/stop")));
    }
}
