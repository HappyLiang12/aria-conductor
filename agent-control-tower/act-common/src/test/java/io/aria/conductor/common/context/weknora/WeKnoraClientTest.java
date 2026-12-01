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
import java.util.ArrayList;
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

class WeKnoraClientTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final String TOKEN = "unit-test-bearer-token";
    private static final String QUERY = "How do I run the unit tests?";
    private static final String CONTENT = "private retrieved content";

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
    void sendsAnAuthenticatedJsonRpcToolsCallToTheFullEndpointUrl() throws Exception {
        AtomicReference<Request> captured = new AtomicReference<>();
        server.createContext("/mcp/endpoint-123", exchange -> {
            captured.set(new Request(
                    exchange.getRequestMethod(),
                    exchange.getRequestURI().getPath(),
                    exchange.getRequestHeaders().getFirst("Authorization"),
                    exchange.getRequestHeaders().getFirst("Accept"),
                    exchange.getRequestHeaders().getFirst("Content-Type"),
                    new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)));
            respond(exchange, 200, """
                    {"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"results":[]}}}
                    """);
        });

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/endpoint-123", TOKEN, QUERY, 3, 1_000));

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isNull();
        Request request = captured.get();
        assertThat(request).isNotNull();
        assertThat(request.method()).isEqualTo("POST");
        assertThat(request.path()).isEqualTo("/mcp/endpoint-123");
        assertThat(request.authorization()).isEqualTo("Bearer " + TOKEN);
        assertThat(request.accept()).isEqualTo("application/json, text/event-stream");
        assertThat(request.contentType()).isEqualTo("application/json");

        JsonNode body = JSON.readTree(request.body());
        assertThat(body.path("jsonrpc").asText()).isEqualTo("2.0");
        assertThat(body.path("id").isMissingNode()).isFalse();
        assertThat(body.path("id").isNull()).isFalse();
        assertThat(body.path("method").asText()).isEqualTo("tools/call");
        assertThat(body.path("params").path("name").asText()).isEqualTo("search_knowledge");
        assertThat(body.path("params").path("arguments").path("query").asText()).isEqualTo(QUERY);
        assertThat(body.path("params").path("arguments").path("limit").asInt()).isEqualTo(3);
    }

    @Test
    void mapsStructuredContentResultsInRankOrderWithoutParsingTheTextBlock() throws Exception {
        server.createContext("/mcp/verified", exchange -> respond(exchange, 200, """
                {"jsonrpc":"2.0","id":1,"result":{
                  "content":[{"type":"text","text":"<search_results><chunk>not & valid XML"}],
                  "structuredContent":{"count":2,"display_type":"search_results","mode":"hybrid","results":[
                    {"chunk_id":"chunk-1","chunk_index":2,"chunk_type":"text",
                     "content":"first body","knowledge_base_id":"kb-1","knowledge_base_type":"document",
                     "knowledge_id":"knowledge-1","knowledge_metadata":"","knowledge_title":"First title",
                     "match_snippet":"first snippet","match_type":0,"query_type":"hybrid","result_index":1,
                     "score":0.91,"source_query":"How do I run the unit tests?"},
                    {"chunk_id":"chunk-2","chunk_index":5,"chunk_type":"text",
                     "content":"second body","knowledge_base_id":"kb-2","knowledge_base_type":"document",
                     "knowledge_id":"knowledge-2","knowledge_metadata":"","knowledge_title":"Second title",
                     "match_snippet":"second snippet","match_type":0,"query_type":"hybrid","result_index":2,
                     "score":0.72,"source_query":"How do I run the unit tests?"}
                  ]}
                }}
                """));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

        assertThat(result.degradedReason()).isNull();
        assertThat(result.hits()).containsExactly(
                new WeKnoraHit("knowledge-1", "kb-1", "First title", "first body", 0.91, 2, "text"),
                new WeKnoraHit("knowledge-2", "kb-2", "Second title", "second body", 0.72, 5, "text"));
    }

    @Test
    void liveShapedSearchReturnsOnlySourceTextHitsAndPreservesChunkType() throws Exception {
        ObjectNode first = liveShapedHit(
                "8716eef9-98af-4361-9f7c-15f45ca721bc", 2, "text", "Maven build commands",
                1, 0.6819523382182987);
        ObjectNode second = liveShapedHit(
                "cb7df724-b631-4a04-a676-d9a5a4c272b1", 1, "text", "Project metadata",
                2, 0.6642927574873752);
        ObjectNode third = liveShapedHit(
                "4d28dd58-61a7-4edf-9208-4a3a7f26d4db", 0, "text", "Verified front matter",
                3, 0.5899795364100755);
        ObjectNode summary = liveShapedHit(
                "0ca6d82e-7f39-4a28-b081-7e7491c2a79d", 3, "summary", "# Summary\nGenerated text",
                4, 0.5792266195562339);
        ObjectNode root = JSON.createObjectNode();
        root.put("jsonrpc", "2.0");
        root.put("id", "a9b6e2a39eee48f8afcfe4ee21125127");
        ObjectNode result = root.putObject("result");
        result.putArray("content").addObject().put("type", "text")
                .put("text", "<search_results count=\"4\" mode=\"hybrid\">not strict XML</search_results>");
        ObjectNode structured = result.putObject("structuredContent");
        structured.put("count", 4);
        structured.put("display_type", "search_results");
        structured.put("mode", "hybrid");
        structured.putArray("results").addAll(List.of(first, second, third, summary));
        server.createContext("/mcp/verified", exchange -> respond(exchange, 200, root.toString()));

        WeKnoraResult searchResult = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 4, 1_000));

        assertThat(searchResult.degradedReason()).isNull();
        assertThat(searchResult.hits()).hasSize(3);
        assertThat(searchResult.hits()).extracting(WeKnoraHit::chunkIndex).containsExactly(2, 1, 0);
        assertThat(searchResult.hits()).extracting(WeKnoraHit::chunkType)
                .containsExactly("text", "text", "text");
        assertThat(searchResult.hits()).extracting(WeKnoraHit::content)
                .doesNotContain("# Summary\nGenerated text");
    }

    @Test
    void summaryOnlySearchIsACleanEmptyPrimary() throws Exception {
        ObjectNode summary = liveShapedHit(
                "0ca6d82e-7f39-4a28-b081-7e7491c2a79d", 3, "summary", "# Summary\nGenerated text",
                4, 0.5792266195562339);
        server.createContext("/mcp/verified",
                exchange -> respond(exchange, 200, structuredResults(summary.toString())));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isNull();
    }

    @ParameterizedTest
    @ValueSource(strings = {"wiki", "TEXT", ""})
    void otherStringChunkTypesAreDroppedWithoutDegrading(String chunkType) throws Exception {
        ObjectNode generated = liveShapedHit("generated-1", 7, chunkType, "Generated content");
        server.createContext("/mcp/verified",
                exchange -> respond(exchange, 200, structuredResults(generated.toString())));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isNull();
    }

    @Test
    void nonTextChunksAreDroppedBeforeTextHitFieldsAreValidated() throws Exception {
        server.createContext("/mcp/verified", exchange -> respond(exchange, 200,
                structuredResults(validHit().toString(), "{\"chunk_type\":\"summary\"}")));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

        assertThat(result.degradedReason()).isNull();
        assertThat(result.hits()).singleElement().satisfies(hit -> {
            assertThat(hit.knowledgeId()).isEqualTo("knowledge-1");
            assertThat(hit.knowledgeBaseId()).isEqualTo("kb-1");
            assertThat(hit.title()).isEqualTo("Title");
            assertThat(hit.content()).isEqualTo("body");
            assertThat(hit.score()).isEqualTo(0.91);
            assertThat(hit.chunkIndex()).isEqualTo(2);
            assertThat(hit.chunkType()).isEqualTo("text");
        });
    }

    @Test
    void aMalformedChunkTypeDiscardsEarlierValidTextHits() throws Exception {
        ObjectNode malformed = liveShapedHit("summary-1", 3, "summary", "# Summary");
        malformed.put("chunk_type", 7);
        server.createContext("/mcp/verified", exchange -> respond(exchange, 200,
                structuredResults(validHit().toString(), malformed.toString())));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isEqualTo("weknora-response");
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("untrustedResultElements")
    void malformedResultElementsDegradeTheWholeResponse(String description, String element) throws Exception {
        server.createContext("/mcp/verified",
                exchange -> respond(exchange, 200, structuredResults(element)));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

        assertThat(result.hits()).as(description).isEmpty();
        assertThat(result.degradedReason()).as(description).isEqualTo("weknora-response");
    }

    @Test
    void aMalformedLaterElementDiscardsEarlierValidHits() throws Exception {
        server.createContext("/mcp/verified", exchange -> respond(exchange, 200,
                structuredResults(validHit().toString(), "{}")));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isEqualTo("weknora-response");
    }

    @ParameterizedTest(name = "chunk_index={0}")
    @ValueSource(strings = {"2.0000000000000001", "-1e-400", "2147483647.0000001"})
    void chunkIndexValuesThatLosePrecisionAsDoubleDegradeTheWholeResponse(String chunkIndex)
            throws Exception {
        String precisionLosingHit = """
                {"knowledge_id":"knowledge-2","knowledge_base_id":"kb-2",
                 "knowledge_title":"Title","content":"body","score":0.5,"chunk_index":%s,
                 "chunk_type":"text"}
                """.formatted(chunkIndex);
        server.createContext("/mcp/verified", exchange -> respond(exchange, 200,
                structuredResults(validHit().toString(), precisionLosingHit)));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

        assertThat(result.hits()).as("chunk_index=%s", chunkIndex).isEmpty();
        assertThat(result.degradedReason()).as("chunk_index=%s", chunkIndex)
                .isEqualTo("weknora-response");
    }

    @Test
    void textualBlankTitleAndContentWithZeroScoreAndChunkAreValid() throws Exception {
        ObjectNode hit = validHit();
        hit.put("knowledge_title", "");
        hit.put("content", " ");
        hit.put("score", 0);
        hit.put("chunk_index", 0);
        server.createContext("/mcp/verified",
                exchange -> respond(exchange, 200, structuredResults(hit.toString())));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

        assertThat(result.degradedReason()).isNull();
        assertThat(result.hits()).containsExactly(
                new WeKnoraHit("knowledge-1", "kb-1", "", " ", 0.0, 0, "text"));
    }

    @Test
    void oversizedChunkedResponseDegradesAndAbortsBeforeTheWholeBodyArrives() throws Exception {
        int totalBytes = 4_000_000;
        AtomicLong bytesWritten = new AtomicLong();
        AtomicBoolean pausedAtAbortPoint = new AtomicBoolean();
        CountDownLatch reachedAbortPoint = new CountDownLatch(1);
        CountDownLatch releaseHandler = new CountDownLatch(1);
        CountDownLatch handlerFinished = new CountDownLatch(1);
        server.createContext("/mcp/verified", exchange -> {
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
                    // Pause the producer as soon as the client's 2 MB cap has certainly
                    // been crossed, so the assertion proves the client aborted while
                    // the server still had bytes left, independent of socket buffering.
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

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 10_000));

        assertThat(reachedAbortPoint.await(5, TimeUnit.SECONDS)).isTrue();
        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isEqualTo("weknora-response");
        assertThat(bytesWritten.get()).isLessThan((long) totalBytes);
        releaseHandler.countDown();
        assertThat(handlerFinished.await(5, TimeUnit.SECONDS)).isTrue();
    }

    @Test
    void aResponseExactlyAtTheByteCeilingIsAccepted() throws Exception {
        String prefix = structuredResults();
        String body = prefix + " ".repeat(2_000_000 - prefix.getBytes(StandardCharsets.UTF_8).length);
        server.createContext("/mcp/verified", exchange -> respond(exchange, 200, body));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 10_000));

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isNull();
    }

    @Test
    void fiftyHitsWithTwentyThousandContentCharactersEachAreAccepted() throws Exception {
        server.createContext("/mcp/verified",
                exchange -> respond(exchange, 200, structuredResults(50, 20_000)));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 50, 10_000));

        assertThat(result.degradedReason()).isNull();
        assertThat(result.hits()).hasSize(50).allSatisfy(hit -> {
            assertThat(hit.content()).hasSize(20_000);
            assertThat(hit.score()).isEqualTo(0.5);
        });
        assertThat(result.hits().getFirst().knowledgeId()).isEqualTo("knowledge-0");
        assertThat(result.hits().getLast().knowledgeId()).isEqualTo("knowledge-49");
    }

    @Test
    void moreThanFiftyHitsDegradeTheWholeResponse() throws Exception {
        server.createContext("/mcp/verified",
                exchange -> respond(exchange, 200, structuredResults(51, 4)));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 51, 10_000));

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isEqualTo("weknora-response");
    }

    @Test
    void contentOverTwentyThousandCharactersDegradesBeforeConstructingHits() throws Exception {
        server.createContext("/mcp/verified",
                exchange -> respond(exchange, 200, structuredResults(1, 20_001)));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 1, 10_000));

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isEqualTo("weknora-response");
    }

    @Test
    void missingStructuredContentDegradesAsResponseInsteadOfParsingTextAsXml() throws Exception {
        server.createContext("/mcp/verified", exchange -> respond(exchange, 200, """
                {"jsonrpc":"2.0","id":1,"result":{"content":[
                  {"type":"text","text":"<search_results><chunk>not & valid XML</chunk></search_results>"}
                ]}}
                """));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isEqualTo("weknora-response");
    }

    @Test
    void emptyStructuredResultsAreACleanEmptyResult() throws Exception {
        server.createContext("/mcp/verified", exchange -> respond(exchange, 200, """
                {"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"results":[]}}}
                """));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isNull();
    }

    @ParameterizedTest
    @ValueSource(ints = {401, 503})
    void non2xxResponsesDegradeWithTheirStatus(int status) throws Exception {
        server.createContext("/mcp/verified", exchange -> respond(exchange, status, "unavailable"));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isEqualTo("weknora-http-" + status);
    }

    @Test
    void interruptedSearchRestoresTheInterruptFlagAndDegrades() throws Exception {
        Thread.currentThread().interrupt();
        try {
            WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                    baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

            assertThat(result.hits()).isEmpty();
            assertThat(result.degradedReason()).isEqualTo("weknora-interrupted");
            assertThat(Thread.currentThread().isInterrupted()).isTrue();
        } finally {
            Thread.interrupted();
        }
    }

    @Test
    void timeoutDegradesWithoutThrowing() throws Exception {
        server.createContext("/mcp/slow", exchange -> {
            try {
                Thread.sleep(300);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            respond(exchange, 200, """
                    {"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"results":[]}}}
                    """);
        });

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/slow", TOKEN, QUERY, 2, 50));

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isEqualTo("weknora-timeout");
    }

    @Test
    void malformedJsonDegradesAsError() throws Exception {
        server.createContext("/mcp/verified", exchange -> respond(exchange, 200, "{\"result\":"));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isEqualTo("weknora-error");
    }

    @Test
    void validJsonFollowedByTrailingJunkDegradesAsError() throws Exception {
        server.createContext("/mcp/verified", exchange -> respond(exchange, 200,
                "{\"result\":{\"structuredContent\":{\"results\":[]}}} trailing-junk"));

        WeKnoraResult result = new WeKnoraClient().search(new WeKnoraQuery(
                baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isEqualTo("weknora-error");
    }

    @Test
    void blankConfigurationDegradesWithoutAnHttpCall() {
        AtomicInteger calls = new AtomicInteger();
        server.createContext("/mcp/verified", exchange -> {
            calls.incrementAndGet();
            respond(exchange, 200, """
                    {"jsonrpc":"2.0","id":1,"result":{"structuredContent":{"results":[]}}}
                    """);
        });
        List<WeKnoraQuery> queries = new ArrayList<>();
        queries.add(null);
        queries.add(new WeKnoraQuery(null, TOKEN, QUERY, 2, 1_000));
        queries.add(new WeKnoraQuery(" ", TOKEN, QUERY, 2, 1_000));
        queries.add(new WeKnoraQuery(baseUrl + "/mcp/verified", null, QUERY, 2, 1_000));
        queries.add(new WeKnoraQuery(baseUrl + "/mcp/verified", " ", QUERY, 2, 1_000));
        queries.add(new WeKnoraQuery(baseUrl + "/mcp/verified", TOKEN, null, 2, 1_000));
        queries.add(new WeKnoraQuery(baseUrl + "/mcp/verified", TOKEN, " ", 2, 1_000));

        for (WeKnoraQuery query : queries) {
            WeKnoraResult result = new WeKnoraClient().search(query);
            assertThat(result.hits()).isEmpty();
            assertThat(result.degradedReason()).isEqualTo("weknora-unconfigured");
        }
        assertThat(calls).hasValue(0);
    }

    @Test
    void credentialsQueriesAndReturnedContentNeverReachLogsOrEscapingExceptions() throws Exception {
        Logger logger = (Logger) LoggerFactory.getLogger(WeKnoraClient.class);
        Level previousLevel = logger.getLevel();
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        logger.setLevel(Level.ALL);
        appender.setName("weknora-test-capture");
        try {
            server.createContext("/mcp/verified", exchange -> respond(exchange, 200,
                    "{\"token\":\"" + TOKEN + "\",\"query\":\"" + QUERY
                            + "\",\"content\":\"" + CONTENT + "\""));
            WeKnoraClient client = new WeKnoraClient();

            WeKnoraResult malformed = client.search(new WeKnoraQuery(
                    baseUrl + "/mcp/verified", TOKEN, QUERY, 2, 1_000));
            assertThat(malformed.degradedReason()).isEqualTo("weknora-error");

            AtomicReference<WeKnoraResult> runtimeFailure = new AtomicReference<>();
            Throwable thrown = catchThrowable(() -> runtimeFailure.set(client.search(new WeKnoraQuery(
                    "http://127.0.0.1:" + TOKEN, TOKEN, QUERY, 2, 1_000))));
            assertThat(thrown).isNull();
            assertThat(runtimeFailure.get().degradedReason()).isEqualTo("weknora-error");

            assertThat(appender.list).allSatisfy(event -> {
                assertThat(event.getFormattedMessage()).doesNotContain(TOKEN, QUERY, CONTENT);
                if (event.getThrowableProxy() != null) {
                    assertThat(event.getThrowableProxy().getMessage()).doesNotContain(TOKEN, QUERY, CONTENT);
                }
            });
        } finally {
            logger.setLevel(previousLevel);
            logger.detachAppender(appender.getName());
            appender.stop();
        }
    }

    private static Stream<Arguments> untrustedResultElements() {
        ObjectNode blankKnowledgeId = validHit();
        blankKnowledgeId.put("knowledge_id", " \t");
        ObjectNode blankKnowledgeBaseId = validHit();
        blankKnowledgeBaseId.put("knowledge_base_id", " ");
        ObjectNode numericKnowledgeId = validHit();
        numericKnowledgeId.put("knowledge_id", 7);
        ObjectNode nullKnowledgeBaseId = validHit();
        nullKnowledgeBaseId.putNull("knowledge_base_id");
        ObjectNode missingKnowledgeId = validHit();
        missingKnowledgeId.remove("knowledge_id");
        ObjectNode missingKnowledgeBaseId = validHit();
        missingKnowledgeBaseId.remove("knowledge_base_id");
        ObjectNode missingTitle = validHit();
        missingTitle.remove("knowledge_title");
        ObjectNode nullTitle = validHit();
        nullTitle.putNull("knowledge_title");
        ObjectNode objectTitle = validHit();
        objectTitle.set("knowledge_title", JSON.createObjectNode());
        ObjectNode missingContent = validHit();
        missingContent.remove("content");
        ObjectNode numericContent = validHit();
        numericContent.put("content", 42);
        ObjectNode missingScore = validHit();
        missingScore.remove("score");
        ObjectNode textualScore = validHit();
        textualScore.put("score", "0.91");
        ObjectNode nullScore = validHit();
        nullScore.putNull("score");
        ObjectNode missingChunkIndex = validHit();
        missingChunkIndex.remove("chunk_index");
        ObjectNode textualChunkIndex = validHit();
        textualChunkIndex.put("chunk_index", "2");
        ObjectNode negativeChunkIndex = validHit();
        negativeChunkIndex.put("chunk_index", -1);
        ObjectNode fractionalChunkIndex = validHit();
        fractionalChunkIndex.put("chunk_index", 2.5);
        ObjectNode outOfRangeChunkIndex = validHit();
        outOfRangeChunkIndex.put("chunk_index", 2_147_483_648L);
        ObjectNode missingChunkType = validHit();
        missingChunkType.remove("chunk_type");
        ObjectNode nullChunkType = validHit();
        nullChunkType.putNull("chunk_type");
        ObjectNode numericChunkType = validHit();
        numericChunkType.put("chunk_type", 7);
        ObjectNode objectChunkType = validHit();
        objectChunkType.set("chunk_type", JSON.createObjectNode().put("type", "text"));

        return Stream.of(
                Arguments.of("null element", JSON.nullNode().toString()),
                Arguments.of("array element", JSON.createArrayNode().toString()),
                Arguments.of("numeric element", "7"),
                Arguments.of("textual element", "\"hit\""),
                Arguments.of("empty object", "{}"),
                Arguments.of("blank knowledge id", blankKnowledgeId.toString()),
                Arguments.of("blank knowledge base id", blankKnowledgeBaseId.toString()),
                Arguments.of("numeric knowledge id", numericKnowledgeId.toString()),
                Arguments.of("null knowledge base id", nullKnowledgeBaseId.toString()),
                Arguments.of("missing knowledge id", missingKnowledgeId.toString()),
                Arguments.of("missing knowledge base id", missingKnowledgeBaseId.toString()),
                Arguments.of("missing title", missingTitle.toString()),
                Arguments.of("null title", nullTitle.toString()),
                Arguments.of("object title", objectTitle.toString()),
                Arguments.of("missing content", missingContent.toString()),
                Arguments.of("numeric content", numericContent.toString()),
                Arguments.of("missing score", missingScore.toString()),
                Arguments.of("textual score", textualScore.toString()),
                Arguments.of("null score", nullScore.toString()),
                Arguments.of("non-finite score", "{\"knowledge_id\":\"knowledge-1\","
                        + "\"knowledge_base_id\":\"kb-1\",\"knowledge_title\":\"Title\","
                        + "\"content\":\"body\",\"score\":1e400,\"chunk_index\":2,"
                        + "\"chunk_type\":\"text\"}"),
                Arguments.of("missing chunk index", missingChunkIndex.toString()),
                Arguments.of("textual chunk index", textualChunkIndex.toString()),
                Arguments.of("negative chunk index", negativeChunkIndex.toString()),
                Arguments.of("fractional chunk index", fractionalChunkIndex.toString()),
                Arguments.of("out-of-range chunk index", outOfRangeChunkIndex.toString()),
                Arguments.of("missing chunk type", missingChunkType.toString()),
                Arguments.of("null chunk type", nullChunkType.toString()),
                Arguments.of("numeric chunk type", numericChunkType.toString()),
                Arguments.of("object chunk type", objectChunkType.toString()));
    }

    private static ObjectNode liveShapedHit(
            String chunkId, int chunkIndex, String chunkType, String content) {
        return liveShapedHit(chunkId, chunkIndex, chunkType, content, 1, 0.5);
    }

    private static ObjectNode liveShapedHit(String chunkId, int chunkIndex, String chunkType,
            String content, int resultIndex, double score) {
        ObjectNode hit = JSON.createObjectNode();
        hit.put("chunk_id", chunkId);
        hit.put("chunk_index", chunkIndex);
        hit.put("chunk_type", chunkType);
        hit.put("content", content);
        hit.put("knowledge_base_id", "c9f73b07-950d-40c8-b2f1-6f07d3f23233");
        hit.put("knowledge_base_type", "document");
        hit.put("knowledge_id", "c7e35fad-0a82-45d2-9a3d-430ac43675b1");
        hit.put("knowledge_metadata", "");
        hit.put("knowledge_title", "project-build-configuration-76fab265.md");
        hit.put("match_snippet", content);
        hit.put("match_type", 0);
        hit.put("query_type", "hybrid");
        hit.put("result_index", resultIndex);
        hit.put("score", score);
        hit.put("source_query", "Which Maven commands does the verified build configuration list?");
        return hit;
    }

    private static ObjectNode validHit() {
        ObjectNode hit = JSON.createObjectNode();
        hit.put("knowledge_id", "knowledge-1");
        hit.put("knowledge_base_id", "kb-1");
        hit.put("knowledge_title", "Title");
        hit.put("content", "body");
        hit.put("score", 0.91);
        hit.put("chunk_index", 2);
        hit.put("chunk_type", "text");
        return hit;
    }

    private static String structuredResults(String... elements) {
        return "{\"result\":{\"structuredContent\":{\"results\":["
                + String.join(",", elements) + "]}}}";
    }

    private static String structuredResults(int count, int contentLength) {
        ObjectNode root = JSON.createObjectNode();
        ObjectNode structured = root.putObject("result").putObject("structuredContent");
        var results = structured.putArray("results");
        for (int i = 0; i < count; i++) {
            ObjectNode hit = validHit();
            hit.put("knowledge_id", "knowledge-" + i);
            hit.put("knowledge_base_id", "kb-" + i);
            hit.put("content", "x".repeat(contentLength));
            hit.put("score", 0.5);
            hit.put("chunk_index", i);
            results.add(hit);
        }
        return root.toString();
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
