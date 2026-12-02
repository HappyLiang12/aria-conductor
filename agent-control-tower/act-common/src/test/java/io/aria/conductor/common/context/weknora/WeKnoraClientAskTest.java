package io.aria.conductor.common.context.weknora;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;

class WeKnoraClientAskTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String TOKEN = "ask-unit-test-bearer-token";
    private static final String QUESTION = "Which Maven command runs the full unit test tier?";
    private static final String ANSWER = "Use the H2 profile command from the verified document.";
    private static final String EXCERPT = "verified reference excerpt";

    private HttpServer server;
    private String baseUrl;

    @BeforeEach
    void startServer() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.start();
        baseUrl = "http://127.0.0.1:" + server.getAddress().getPort();
    }

    @AfterEach
    void stopServer() {
        server.stop(0);
    }

    @Test
    void sendsAnAuthenticatedAskToolsCallWithOnlyTheQuestion() throws Exception {
        AtomicReference<Request> captured = new AtomicReference<>();
        server.createContext("/mcp/ask-verified", exchange -> {
            captured.set(capture(exchange));
            respond(exchange, 200, success("agent-1", ANSWER, "session-1"));
        });

        WeKnoraAskResult result = new WeKnoraClient().ask(new WeKnoraAskQuery(
                baseUrl + "/mcp/ask-verified", TOKEN, QUESTION, null, 1_000));

        assertThat(result.degradedReason()).isNull();
        assertThat(result.answer()).isNotNull();
        assertThat(result.answer().agentId()).isEqualTo("agent-1");
        assertThat(result.answer().answer()).isEqualTo(ANSWER);
        assertThat(result.answer().sessionId()).isEqualTo("session-1");
        assertThat(result.answer().references()).containsExactly(
                new WeKnoraReference("knowledge-1", "verified.md", "chunk-9", 0.71, EXCERPT));

        Request request = captured.get();
        assertThat(request).isNotNull();
        assertThat(request.method()).isEqualTo("POST");
        assertThat(request.path()).isEqualTo("/mcp/ask-verified");
        assertThat(request.authorization()).isEqualTo("Bearer " + TOKEN);
        assertThat(request.accept()).isEqualTo("application/json, text/event-stream");
        assertThat(request.contentType()).isEqualTo("application/json");

        JsonNode body = JSON.readTree(request.body());
        assertThat(body.path("jsonrpc").asText()).isEqualTo("2.0");
        assertThat(body.path("method").asText()).isEqualTo("tools/call");
        assertThat(body.path("params").path("name").asText()).isEqualTo("ask");
        assertThat(body.path("params").path("arguments").path("question").asText()).isEqualTo(QUESTION);
        assertThat(body.path("params").path("arguments").has("session_id")).isFalse();
        assertThat(body.path("params").path("arguments").has("knowledge_base_ids")).isFalse();
    }

    @Test
    void aFollowUpSendsTheSessionIdAndReturnsTheNewOne() throws Exception {
        AtomicReference<Request> captured = new AtomicReference<>();
        server.createContext("/mcp/ask-verified", exchange -> {
            captured.set(capture(exchange));
            respond(exchange, 200, success("agent-1", ANSWER, "session-2"));
        });

        WeKnoraAskResult result = new WeKnoraClient().ask(new WeKnoraAskQuery(
                baseUrl + "/mcp/ask-verified", TOKEN, QUESTION, "session-1", 1_000));

        assertThat(result.degradedReason()).isNull();
        assertThat(result.answer().sessionId()).isEqualTo("session-2");
        JsonNode arguments = JSON.readTree(captured.get().body())
                .path("params").path("arguments");
        assertThat(arguments.path("session_id").asText()).isEqualTo("session-1");
    }

    @Test
    void missingReferencesAndSessionMapToSafeEmptyValues() throws Exception {
        ObjectNode structured = JSON.createObjectNode();
        structured.put("agent_id", "agent-1");
        structured.put("answer", ANSWER);
        server.createContext("/mcp/ask-verified",
                exchange -> respond(exchange, 200, responseWith(structured)));

        WeKnoraAskResult result = new WeKnoraClient().ask(new WeKnoraAskQuery(
                baseUrl + "/mcp/ask-verified", TOKEN, QUESTION, null, 1_000));

        assertThat(result.degradedReason()).isNull();
        assertThat(result.answer().references()).isEmpty();
        assertThat(result.answer().sessionId()).isNull();
    }

    @Test
    void aReferenceWithoutATitleOrScoreIsStillAValidCitation() throws Exception {
        ObjectNode reference = JSON.createObjectNode();
        reference.put("knowledge_id", "knowledge-1");
        ObjectNode structured = JSON.createObjectNode();
        structured.put("agent_id", "agent-1");
        structured.put("answer", ANSWER);
        structured.putArray("references").add(reference);
        server.createContext("/mcp/ask-verified",
                exchange -> respond(exchange, 200, responseWith(structured)));

        WeKnoraAskResult result = new WeKnoraClient().ask(new WeKnoraAskQuery(
                baseUrl + "/mcp/ask-verified", TOKEN, QUESTION, null, 1_000));

        assertThat(result.degradedReason()).isNull();
        assertThat(result.answer().references()).containsExactly(
                new WeKnoraReference("knowledge-1", "", "", 0.0, ""));
    }

    @Test
    void theAnswerReferenceCountAndExcerptsAreCapped() throws Exception {
        ObjectNode structured = JSON.createObjectNode();
        structured.put("agent_id", "agent-1");
        structured.put("answer", "a".repeat(25_000));
        var references = structured.putArray("references");
        for (int i = 0; i < 30; i++) {
            ObjectNode reference = JSON.createObjectNode();
            reference.put("knowledge_id", "knowledge-" + i);
            reference.put("knowledge_title", "verified-" + i + ".md");
            reference.put("chunk_id", "chunk-" + i);
            reference.put("score", 0.5);
            reference.put("excerpt", "e".repeat(2_000));
            references.add(reference);
        }
        structured.put("session_id", "session-1");
        server.createContext("/mcp/ask-verified",
                exchange -> respond(exchange, 200, responseWith(structured)));

        WeKnoraAskResult result = new WeKnoraClient().ask(new WeKnoraAskQuery(
                baseUrl + "/mcp/ask-verified", TOKEN, QUESTION, null, 10_000));

        assertThat(result.degradedReason()).isNull();
        assertThat(result.answer().answer()).hasSize(20_000);
        assertThat(result.answer().references()).hasSize(20);
        assertThat(result.answer().references()).allSatisfy(reference ->
                assertThat(reference.excerpt()).hasSize(500));
    }

    @Test
    void resultIsErrorMapsToTheStableAskErrorWithoutLeakingTheUpstreamMessage() throws Exception {
        Logger logger = (Logger) LoggerFactory.getLogger(WeKnoraClient.class);
        Level previousLevel = logger.getLevel();
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        logger.setLevel(Level.ALL);
        appender.setName("weknora-ask-test-capture");
        try {
            String upstream = "failed to answer: upstream-detail-canary";
            server.createContext("/mcp/ask-verified", exchange -> respond(exchange, 200, """
                    {"jsonrpc":"2.0","id":1,"result":{
                      "content":[{"type":"text","text":"%s"}],"isError":true}}
                    """.formatted(upstream)));

            WeKnoraAskResult result = new WeKnoraClient().ask(new WeKnoraAskQuery(
                    baseUrl + "/mcp/ask-verified", TOKEN, QUESTION, null, 1_000));

            assertThat(result.answer()).isNull();
            assertThat(result.degradedReason()).isEqualTo("weknora-ask-error");
            assertThat(appender.list).allSatisfy(event -> {
                assertThat(event.getFormattedMessage()).doesNotContain(upstream, TOKEN, QUESTION);
                if (event.getThrowableProxy() != null) {
                    assertThat(event.getThrowableProxy().getMessage())
                            .doesNotContain(upstream, TOKEN, QUESTION);
                }
            });

            AtomicReference<WeKnoraAskResult> transportFailure = new AtomicReference<>();
            Throwable thrown = catchThrowable(() -> transportFailure.set(new WeKnoraClient().ask(
                    new WeKnoraAskQuery("http://127.0.0.1:" + TOKEN, TOKEN, QUESTION, null, 1_000))));
            assertThat(thrown).isNull();
            assertThat(transportFailure.get().answer()).isNull();
            assertThat(transportFailure.get().degradedReason()).isEqualTo("weknora-ask-error");
            assertThat(appender.list).allSatisfy(event -> {
                assertThat(event.getFormattedMessage()).doesNotContain(upstream, TOKEN, QUESTION);
                if (event.getThrowableProxy() != null) {
                    assertThat(event.getThrowableProxy().getMessage())
                            .doesNotContain(upstream, TOKEN, QUESTION);
                }
            });
        } finally {
            logger.setLevel(previousLevel);
            logger.detachAppender(appender.getName());
            appender.stop();
        }
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("malformedAskResponses")
    void malformedSuccessShapesDegradeAsAskResponse(String description, String body)
            throws Exception {
        server.createContext("/mcp/ask-verified", exchange -> respond(exchange, 200, body));

        WeKnoraAskResult result = new WeKnoraClient().ask(new WeKnoraAskQuery(
                baseUrl + "/mcp/ask-verified", TOKEN, QUESTION, null, 1_000));

        assertThat(result.answer()).as(description).isNull();
        assertThat(result.degradedReason()).as(description).isEqualTo("weknora-ask-response");
    }

    @ParameterizedTest
    @ValueSource(ints = {401, 503})
    void non2xxResponsesDegradeWithTheAskStatusPrefix(int status) throws Exception {
        server.createContext("/mcp/ask-verified", exchange -> respond(exchange, status, "unavailable"));

        WeKnoraAskResult result = new WeKnoraClient().ask(new WeKnoraAskQuery(
                baseUrl + "/mcp/ask-verified", TOKEN, QUESTION, null, 1_000));

        assertThat(result.answer()).isNull();
        assertThat(result.degradedReason()).isEqualTo("weknora-ask-http-" + status);
    }

    @Test
    void timeoutDegradesAsAskTimeout() throws Exception {
        server.createContext("/mcp/slow-ask", exchange -> {
            try {
                Thread.sleep(300);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            respond(exchange, 200, success("agent-1", ANSWER, "session-1"));
        });

        WeKnoraAskResult result = new WeKnoraClient().ask(new WeKnoraAskQuery(
                baseUrl + "/mcp/slow-ask", TOKEN, QUESTION, null, 50));

        assertThat(result.answer()).isNull();
        assertThat(result.degradedReason()).isEqualTo("weknora-ask-timeout");
    }

    @Test
    void interruptedAskRestoresTheInterruptFlagAndDegrades() throws Exception {
        Thread.currentThread().interrupt();
        try {
            WeKnoraAskResult result = new WeKnoraClient().ask(new WeKnoraAskQuery(
                    baseUrl + "/mcp/ask-verified", TOKEN, QUESTION, null, 1_000));

            assertThat(result.answer()).isNull();
            assertThat(result.degradedReason()).isEqualTo("weknora-ask-interrupted");
            assertThat(Thread.currentThread().isInterrupted()).isTrue();
        } finally {
            Thread.interrupted();
        }
    }

    @Test
    void oversizedAskResponseDegradesAndAbortsBeforeTheWholeBodyArrives() throws Exception {
        int totalBytes = 4_000_000;
        AtomicLong bytesWritten = new AtomicLong();
        AtomicBoolean pausedAtAbortPoint = new AtomicBoolean();
        CountDownLatch reachedAbortPoint = new CountDownLatch(1);
        CountDownLatch releaseHandler = new CountDownLatch(1);
        CountDownLatch handlerFinished = new CountDownLatch(1);
        server.createContext("/mcp/ask-verified", exchange -> {
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, 0);
            byte[] chunk = new byte[16_384];
            try (OutputStream body = exchange.getResponseBody()) {
                for (int sent = 0; sent < totalBytes; ) {
                    int length = Math.min(chunk.length, totalBytes - sent);
                    body.write(chunk, 0, length);
                    body.flush();
                    long written = bytesWritten.addAndGet(length);
                    sent += length;
                    // Pause once the client's 2 MB cap has certainly been crossed, so the
                    // assertion proves an early abort even when the OS loopback buffers absorb
                    // the whole response (observed deterministically on Windows).
                    if (written >= 2_000_000 && pausedAtAbortPoint.compareAndSet(false, true)) {
                        reachedAbortPoint.countDown();
                        releaseHandler.await(5, TimeUnit.SECONDS);
                    }
                }
            } catch (IOException expectedWhenClientCancels) {
                // The bounded subscriber should close an oversized response before the final write.
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            } finally {
                exchange.close();
                handlerFinished.countDown();
            }
        });

        WeKnoraAskResult result = new WeKnoraClient().ask(new WeKnoraAskQuery(
                baseUrl + "/mcp/ask-verified", TOKEN, QUESTION, null, 10_000));

        assertThat(reachedAbortPoint.await(5, TimeUnit.SECONDS)).isTrue();
        assertThat(result.answer()).isNull();
        assertThat(result.degradedReason()).isEqualTo("weknora-ask-response");
        assertThat(bytesWritten.get()).isLessThan((long) totalBytes);
        releaseHandler.countDown();
        assertThat(handlerFinished.await(5, TimeUnit.SECONDS)).isTrue();
    }

    @Test
    void malformedJsonDegradesAsAskError() throws Exception {
        server.createContext("/mcp/ask-verified", exchange -> respond(exchange, 200, "{\"result\":"));

        WeKnoraAskResult result = new WeKnoraClient().ask(new WeKnoraAskQuery(
                baseUrl + "/mcp/ask-verified", TOKEN, QUESTION, null, 1_000));

        assertThat(result.answer()).isNull();
        assertThat(result.degradedReason()).isEqualTo("weknora-ask-error");
    }

    @Test
    void blankConfigurationDegradesWithoutAnHttpCall() throws Exception {
        AtomicInteger calls = new AtomicInteger();
        server.createContext("/mcp/ask-verified", exchange -> {
            calls.incrementAndGet();
            respond(exchange, 200, success("agent-1", ANSWER, "session-1"));
        });
        List<WeKnoraAskQuery> queries = List.of(
                new WeKnoraAskQuery(null, TOKEN, QUESTION, null, 1_000),
                new WeKnoraAskQuery(" ", TOKEN, QUESTION, null, 1_000),
                new WeKnoraAskQuery(baseUrl + "/mcp/ask-verified", null, QUESTION, null, 1_000),
                new WeKnoraAskQuery(baseUrl + "/mcp/ask-verified", " ", QUESTION, null, 1_000),
                new WeKnoraAskQuery(baseUrl + "/mcp/ask-verified", TOKEN, null, null, 1_000),
                new WeKnoraAskQuery(baseUrl + "/mcp/ask-verified", TOKEN, " ", null, 1_000));

        assertThat(new WeKnoraClient().ask(null).degradedReason())
                .isEqualTo("weknora-ask-unconfigured");
        for (WeKnoraAskQuery query : queries) {
            WeKnoraAskResult result = new WeKnoraClient().ask(query);
            assertThat(result.answer()).isNull();
            assertThat(result.degradedReason()).isEqualTo("weknora-ask-unconfigured");
        }
        assertThat(calls).hasValue(0);
    }

    @Test
    void toStringNeverPrintsTheEndpointTokenQuestionAnswerSessionOrExcerpt() {
        WeKnoraAskQuery query = new WeKnoraAskQuery(
                "http://weknora.invalid/mcp?token=query-url-canary", "query-token-canary",
                "query-question-canary", "query-session-canary", 1_000);
        WeKnoraReference reference = new WeKnoraReference(
                "knowledge-1", "verified.md", "chunk-1", 0.5, "query-excerpt-canary");
        WeKnoraAnswer answer = new WeKnoraAnswer(
                "agent-1", "query-answer-canary", List.of(reference), "query-session-canary");
        WeKnoraAskResult result = new WeKnoraAskResult(answer, null);

        assertThat(query.toString()).doesNotContain("query-url-canary", "query-token-canary",
                "query-question-canary", "query-session-canary");
        assertThat(reference.toString()).doesNotContain("query-excerpt-canary");
        assertThat(answer.toString()).doesNotContain("query-answer-canary", "query-excerpt-canary");
        assertThat(result.toString()).doesNotContain("query-answer-canary", "query-excerpt-canary");
    }

    private static Stream<Arguments> malformedAskResponses() {
        ObjectNode missingAgent = structured();
        missingAgent.remove("agent_id");
        ObjectNode blankAgent = structured();
        blankAgent.put("agent_id", " \t");
        ObjectNode numericAgent = structured();
        numericAgent.put("agent_id", 7);
        ObjectNode missingAnswer = structured();
        missingAnswer.remove("answer");
        ObjectNode numericAnswer = structured();
        numericAnswer.put("answer", 7);
        ObjectNode objectReferences = structured();
        objectReferences.set("references", JSON.createObjectNode());
        ObjectNode nullReference = structured();
        nullReference.putArray("references").add(JSON.nullNode());
        ObjectNode arrayReference = structured();
        arrayReference.putArray("references").addArray();
        ObjectNode numericKnowledgeId = structured();
        firstReference(numericKnowledgeId).put("knowledge_id", 7);
        ObjectNode blankKnowledgeId = structured();
        firstReference(blankKnowledgeId).put("knowledge_id", " ");
        ObjectNode missingKnowledgeId = structured();
        firstReference(missingKnowledgeId).remove("knowledge_id");
        ObjectNode numericTitle = structured();
        firstReference(numericTitle).put("knowledge_title", 7);
        ObjectNode numericChunkId = structured();
        firstReference(numericChunkId).put("chunk_id", 7);
        ObjectNode textualScore = structured();
        firstReference(textualScore).put("score", "0.71");
        ObjectNode numericExcerpt = structured();
        firstReference(numericExcerpt).put("excerpt", 7);
        ObjectNode numericSession = structured();
        numericSession.put("session_id", 7);

        return Stream.of(
                Arguments.of("missing result", "{\"jsonrpc\":\"2.0\",\"id\":1}"),
                Arguments.of("result not an object",
                        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":[]}"),
                Arguments.of("missing structured content",
                        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"content\":[]}}"),
                Arguments.of("structured content not an object",
                        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"structuredContent\":[]}}"),
                Arguments.of("missing agent id", responseWith(missingAgent)),
                Arguments.of("blank agent id", responseWith(blankAgent)),
                Arguments.of("numeric agent id", responseWith(numericAgent)),
                Arguments.of("missing answer", responseWith(missingAnswer)),
                Arguments.of("numeric answer", responseWith(numericAnswer)),
                Arguments.of("references not an array", responseWith(objectReferences)),
                Arguments.of("null reference", responseWith(nullReference)),
                Arguments.of("array reference", responseWith(arrayReference)),
                Arguments.of("numeric knowledge id", responseWith(numericKnowledgeId)),
                Arguments.of("blank knowledge id", responseWith(blankKnowledgeId)),
                Arguments.of("missing knowledge id", responseWith(missingKnowledgeId)),
                Arguments.of("numeric knowledge title", responseWith(numericTitle)),
                Arguments.of("numeric chunk id", responseWith(numericChunkId)),
                Arguments.of("textual score", responseWith(textualScore)),
                Arguments.of("non-finite score",
                        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"structuredContent\":{"
                                + "\"agent_id\":\"agent-1\",\"answer\":\"a\",\"references\":[{"
                                + "\"knowledge_id\":\"knowledge-1\",\"score\":1e400}]}}}"),
                Arguments.of("numeric excerpt", responseWith(numericExcerpt)),
                Arguments.of("numeric session id", responseWith(numericSession)),
                Arguments.of("non-boolean isError",
                        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"isError\":\"yes\","
                                + "\"structuredContent\":{\"agent_id\":\"agent-1\","
                                + "\"answer\":\"a\"}}}"));
    }

    private static ObjectNode structured() {
        ObjectNode structured = JSON.createObjectNode();
        structured.put("agent_id", "agent-1");
        structured.put("answer", ANSWER);
        structured.putArray("references").add(reference("knowledge-1", "verified.md"));
        structured.put("session_id", "session-1");
        return structured;
    }

    private static ObjectNode reference(String knowledgeId, String title) {
        ObjectNode reference = JSON.createObjectNode();
        reference.put("knowledge_id", knowledgeId);
        reference.put("knowledge_title", title);
        reference.put("chunk_id", "chunk-9");
        reference.put("score", 0.71);
        reference.put("excerpt", EXCERPT);
        return reference;
    }

    private static ObjectNode firstReference(ObjectNode structured) {
        return (ObjectNode) structured.withArray("references").get(0);
    }

    private static String success(String agentId, String answer, String sessionId) {
        ObjectNode structured = JSON.createObjectNode();
        structured.put("agent_id", agentId);
        structured.put("answer", answer);
        structured.putArray("references").add(reference("knowledge-1", "verified.md"));
        structured.put("session_id", sessionId);
        return responseWith(structured);
    }

    private static String responseWith(ObjectNode structured) {
        ObjectNode root = JSON.createObjectNode();
        root.put("jsonrpc", "2.0");
        root.put("id", 1);
        ObjectNode result = root.putObject("result");
        result.putArray("content").addObject().put("type", "text").put("text", "answer text block");
        result.set("structuredContent", structured);
        return root.toString();
    }

    private static Request capture(com.sun.net.httpserver.HttpExchange exchange) throws IOException {
        return new Request(
                exchange.getRequestMethod(),
                exchange.getRequestURI().getPath(),
                exchange.getRequestHeaders().getFirst("Authorization"),
                exchange.getRequestHeaders().getFirst("Accept"),
                exchange.getRequestHeaders().getFirst("Content-Type"),
                new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
    }

    private record Request(String method, String path, String authorization, String accept,
                           String contentType, String body) {
    }

    private static void respond(com.sun.net.httpserver.HttpExchange exchange, int status, String body)
            throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().add("Content-Type", "application/json");
        exchange.sendResponseHeaders(status, bytes.length);
        exchange.getResponseBody().write(bytes);
        exchange.close();
    }
}
