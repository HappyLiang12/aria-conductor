package io.aria.conductor.common.context.weknora;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.ObjectReader;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.math.BigDecimal;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Flow;

/** Minimal JSON-RPC client for WeKnora's verified knowledge search tool. */
@Component
public class WeKnoraClient {

    private static final Logger LOG = LoggerFactory.getLogger(WeKnoraClient.class);
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final ObjectReader RESPONSE_JSON = JSON.reader()
            .with(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS)
            .with(DeserializationFeature.FAIL_ON_TRAILING_TOKENS);
    private static final int REQUEST_ID = 1;
    private static final int MAX_RESPONSE_BYTES = 2_000_000;
    private static final int MAX_HITS = 50;
    private static final int MAX_HIT_CONTENT_CHARS = 20_000;
    private static final int MAX_ASK_ANSWER_CHARS = 20_000;
    private static final int MAX_ASK_REFERENCES = 20;
    private static final int MAX_ASK_EXCERPT_CHARS = 500;

    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(2))
            .build();

    public WeKnoraResult search(WeKnoraQuery query) {
        if (query == null || query.url() == null || query.url().isBlank()
                || query.token() == null || query.token().isBlank()
                || query.text() == null || query.text().isBlank()) {
            return WeKnoraResult.degraded("weknora-unconfigured");
        }
        try {
            HttpRequest request = HttpRequest.newBuilder(URI.create(query.url()))
                    .timeout(Duration.ofMillis(Math.max(1, query.timeoutMillis())))
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json, text/event-stream")
                    .header("Authorization", "Bearer " + query.token())
                    .POST(HttpRequest.BodyPublishers.ofString(
                            JSON.writeValueAsString(requestBody(query)), StandardCharsets.UTF_8))
                    .build();
            BoundedBodySubscriber subscriber = new BoundedBodySubscriber();
            HttpResponse<byte[]> response = http.send(request, ignored -> subscriber);
            if (response.statusCode() / 100 != 2) {
                return WeKnoraResult.degraded("weknora-http-" + response.statusCode());
            }
            byte[] responseBody = subscriber.getBody().toCompletableFuture().join();
            return parse(new String(responseBody, StandardCharsets.UTF_8));
        } catch (ResponseTooLargeException e) {
            return WeKnoraResult.degraded("weknora-response");
        } catch (HttpTimeoutException e) {
            return WeKnoraResult.degraded("weknora-timeout");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return WeKnoraResult.degraded("weknora-interrupted");
        } catch (IOException e) {
            if (isResponseTooLarge(e)) {
                return WeKnoraResult.degraded("weknora-response");
            }
            // Exception messages can contain the endpoint or request payload; log only the type.
            LOG.warn("weknora search degraded: {}", e.getClass().getName());
            return WeKnoraResult.degraded("weknora-error");
        } catch (RuntimeException e) {
            // Exception messages can contain the endpoint or request payload; log only the type.
            LOG.warn("weknora search degraded: {}", e.getClass().getName());
            return WeKnoraResult.degraded("weknora-error");
        }
    }

    /**
     * Calls the verified endpoint's {@code ask} tool for one approved question.
     *
     * <p>The request carries only {@code question} and, on a follow-up, {@code session_id}:
     * the client never sends a caller-supplied knowledge base selector, so the endpoint's
     * pinned verified scope is the only retrieval scope. The response is read through the
     * same bounded subscriber as {@link #search(WeKnoraQuery)}, and the parsed answer, its
     * reference count and each excerpt are capped before they reach a caller.
     *
     * @return the mapped answer, or a stable {@code weknora-ask-*} reason; never throws
     */
    public WeKnoraAskResult ask(WeKnoraAskQuery query) {
        if (query == null || query.url() == null || query.url().isBlank()
                || query.token() == null || query.token().isBlank()
                || query.question() == null || query.question().isBlank()) {
            return new WeKnoraAskResult(null, "weknora-ask-unconfigured");
        }
        try {
            HttpRequest request = HttpRequest.newBuilder(URI.create(query.url()))
                    .timeout(Duration.ofMillis(Math.max(1, query.timeoutMillis())))
                    .header("Content-Type", "application/json")
                    .header("Accept", "application/json, text/event-stream")
                    .header("Authorization", "Bearer " + query.token())
                    .POST(HttpRequest.BodyPublishers.ofString(
                            JSON.writeValueAsString(askRequestBody(query)), StandardCharsets.UTF_8))
                    .build();
            BoundedBodySubscriber subscriber = new BoundedBodySubscriber();
            HttpResponse<byte[]> response = http.send(request, ignored -> subscriber);
            if (response.statusCode() / 100 != 2) {
                return new WeKnoraAskResult(null, "weknora-ask-http-" + response.statusCode());
            }
            byte[] responseBody = subscriber.getBody().toCompletableFuture().join();
            return parseAsk(new String(responseBody, StandardCharsets.UTF_8));
        } catch (ResponseTooLargeException e) {
            return new WeKnoraAskResult(null, "weknora-ask-response");
        } catch (HttpTimeoutException e) {
            return new WeKnoraAskResult(null, "weknora-ask-timeout");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return new WeKnoraAskResult(null, "weknora-ask-interrupted");
        } catch (IOException e) {
            if (isResponseTooLarge(e)) {
                return new WeKnoraAskResult(null, "weknora-ask-response");
            }
            // Exception messages can contain the endpoint, question or upstream error text.
            LOG.warn("weknora ask degraded: {}", e.getClass().getName());
            return new WeKnoraAskResult(null, "weknora-ask-error");
        } catch (RuntimeException e) {
            // Exception messages can contain the endpoint, question or upstream error text.
            LOG.warn("weknora ask degraded: {}", e.getClass().getName());
            return new WeKnoraAskResult(null, "weknora-ask-error");
        }
    }

    private static ObjectNode askRequestBody(WeKnoraAskQuery query) {
        ObjectNode body = JSON.createObjectNode();
        body.put("jsonrpc", "2.0");
        body.put("id", REQUEST_ID);
        body.put("method", "tools/call");
        ObjectNode params = body.putObject("params");
        params.put("name", "ask");
        ObjectNode arguments = params.putObject("arguments");
        arguments.put("question", query.question());
        if (query.sessionId() != null && !query.sessionId().isBlank()) {
            arguments.put("session_id", query.sessionId());
        }
        // Deliberately no knowledge_base_ids: the verified KB is a server-side pin.
        return body;
    }

    private static WeKnoraAskResult parseAsk(String raw) throws IOException {
        JsonNode root = RESPONSE_JSON.readTree(raw);
        if (root == null || !root.isObject()) {
            return askDegraded("weknora-ask-response");
        }
        JsonNode error = root.get("error");
        if (error != null && !error.isNull()) {
            return askDegraded("weknora-ask-error");
        }
        JsonNode result = root.get("result");
        if (result == null || !result.isObject()) {
            return askDegraded("weknora-ask-response");
        }
        JsonNode isError = result.get("isError");
        if (isError != null && !isError.isNull()) {
            if (!isError.isBoolean()) {
                return askDegraded("weknora-ask-response");
            }
            if (isError.booleanValue()) {
                // The upstream error text is untrusted and may echo the question: never
                // return or log it, only the stable reason.
                return askDegraded("weknora-ask-error");
            }
        }
        JsonNode structured = result.get("structuredContent");
        if (structured == null || !structured.isObject()) {
            return askDegraded("weknora-ask-response");
        }
        JsonNode agentIdNode = structured.get("agent_id");
        JsonNode answerNode = structured.get("answer");
        if (agentIdNode == null || !agentIdNode.isTextual() || agentIdNode.textValue().isBlank()
                || answerNode == null || !answerNode.isTextual()) {
            return askDegraded("weknora-ask-response");
        }
        JsonNode sessionNode = structured.get("session_id");
        if (sessionNode != null && !sessionNode.isNull() && !sessionNode.isTextual()) {
            return askDegraded("weknora-ask-response");
        }
        JsonNode referencesNode = structured.get("references");
        if (referencesNode != null && !referencesNode.isNull() && !referencesNode.isArray()) {
            return askDegraded("weknora-ask-response");
        }
        List<WeKnoraReference> references = new ArrayList<>();
        if (referencesNode != null && referencesNode.isArray()) {
            for (JsonNode node : referencesNode) {
                if (references.size() >= MAX_ASK_REFERENCES) {
                    break;
                }
                WeKnoraReference reference = parseReference(node);
                if (reference == null) {
                    return askDegraded("weknora-ask-response");
                }
                references.add(reference);
            }
        }
        String sessionId = sessionNode == null || sessionNode.isNull()
                ? null : sessionNode.textValue();
        WeKnoraAnswer answer = new WeKnoraAnswer(agentIdNode.textValue(),
                cap(answerNode.textValue(), MAX_ASK_ANSWER_CHARS), references, sessionId);
        return new WeKnoraAskResult(answer, null);
    }

    private static WeKnoraReference parseReference(JsonNode node) {
        if (node == null || !node.isObject()) {
            return null;
        }
        JsonNode knowledgeIdNode = node.get("knowledge_id");
        if (knowledgeIdNode == null || !knowledgeIdNode.isTextual()
                || knowledgeIdNode.textValue().isBlank()) {
            return null;
        }
        JsonNode titleNode = node.get("knowledge_title");
        if (titleNode != null && !titleNode.isNull() && !titleNode.isTextual()) {
            return null;
        }
        JsonNode chunkIdNode = node.get("chunk_id");
        if (chunkIdNode != null && !chunkIdNode.isNull() && !chunkIdNode.isTextual()) {
            return null;
        }
        double score = 0;
        JsonNode scoreNode = node.get("score");
        if (scoreNode != null && !scoreNode.isNull()) {
            if (!scoreNode.isNumber()) {
                return null;
            }
            score = scoreNode.doubleValue();
            if (!Double.isFinite(score)) {
                return null;
            }
        }
        JsonNode excerptNode = node.get("excerpt");
        if (excerptNode != null && !excerptNode.isNull() && !excerptNode.isTextual()) {
            return null;
        }
        String title = titleNode == null || titleNode.isNull() ? "" : titleNode.textValue();
        String chunkId = chunkIdNode == null || chunkIdNode.isNull() ? "" : chunkIdNode.textValue();
        String excerpt = excerptNode == null || excerptNode.isNull()
                ? "" : cap(excerptNode.textValue(), MAX_ASK_EXCERPT_CHARS);
        return new WeKnoraReference(knowledgeIdNode.textValue(), title, chunkId, score, excerpt);
    }

    private static WeKnoraAskResult askDegraded(String reason) {
        return new WeKnoraAskResult(null, reason);
    }

    private static String cap(String text, int maxChars) {
        return text.length() <= maxChars ? text : text.substring(0, maxChars);
    }

    private static boolean isResponseTooLarge(Throwable failure) {
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if (cause instanceof ResponseTooLargeException) {
                return true;
            }
        }
        return false;
    }

    private static ObjectNode requestBody(WeKnoraQuery query) {
        ObjectNode body = JSON.createObjectNode();
        body.put("jsonrpc", "2.0");
        body.put("id", REQUEST_ID);
        body.put("method", "tools/call");
        ObjectNode params = body.putObject("params");
        params.put("name", "search_knowledge");
        ObjectNode arguments = params.putObject("arguments");
        arguments.put("query", query.text());
        arguments.put("limit", Math.max(1, query.limit()));
        return body;
    }

    private static WeKnoraResult parse(String raw) throws IOException {
        JsonNode root = RESPONSE_JSON.readTree(raw);
        JsonNode structured = root == null ? null : root.path("result").path("structuredContent");
        JsonNode results = structured == null ? null : structured.path("results");
        if (results == null || !results.isArray() || results.size() > MAX_HITS) {
            return WeKnoraResult.degraded("weknora-response");
        }
        List<WeKnoraHit> hits = new ArrayList<>();
        for (JsonNode node : results) {
            if (node == null || !node.isObject()) {
                return WeKnoraResult.degraded("weknora-response");
            }
            JsonNode chunkTypeNode = node.get("chunk_type");
            if (chunkTypeNode == null || !chunkTypeNode.isTextual()) {
                return WeKnoraResult.degraded("weknora-response");
            }
            String chunkType = chunkTypeNode.textValue();
            if (!"text".equals(chunkType)) {
                continue;
            }
            WeKnoraHit hit = parseHit(node, chunkType);
            if (hit == null) {
                return WeKnoraResult.degraded("weknora-response");
            }
            hits.add(hit);
        }
        return new WeKnoraResult(hits, null);
    }

    private static WeKnoraHit parseHit(JsonNode node, String chunkType) {
        if (node == null || !node.isObject()) {
            return null;
        }
        String knowledgeId = requiredText(node, "knowledge_id", true);
        String knowledgeBaseId = requiredText(node, "knowledge_base_id", true);
        String title = requiredText(node, "knowledge_title", false);
        String content = requiredText(node, "content", false);
        JsonNode scoreNode = node.get("score");
        JsonNode chunkIndexNode = node.get("chunk_index");
        if (knowledgeId == null || knowledgeBaseId == null || title == null || content == null
                || content.length() > MAX_HIT_CONTENT_CHARS
                || scoreNode == null || !scoreNode.isNumber()
                || chunkIndexNode == null || !chunkIndexNode.isNumber()) {
            return null;
        }
        double score = scoreNode.doubleValue();
        if (!Double.isFinite(score)) {
            return null;
        }
        BigDecimal chunkIndexValue = chunkIndexNode.decimalValue();
        if (chunkIndexValue.signum() < 0
                || chunkIndexValue.stripTrailingZeros().scale() > 0
                || chunkIndexValue.compareTo(BigDecimal.valueOf(Integer.MAX_VALUE)) > 0) {
            return null;
        }
        return new WeKnoraHit(knowledgeId, knowledgeBaseId, title, content, score,
                chunkIndexValue.intValueExact(), chunkType);
    }

    private static String requiredText(JsonNode node, String field, boolean nonBlank) {
        JsonNode value = node.get(field);
        if (value == null || !value.isTextual()) {
            return null;
        }
        String text = value.textValue();
        return nonBlank && text.isBlank() ? null : text;
    }

    /** Collects at most the response ceiling and cancels upstream on the first excess byte. */
    private static final class BoundedBodySubscriber implements HttpResponse.BodySubscriber<byte[]> {
        private final ByteArrayOutputStream bytes = new ByteArrayOutputStream(16_384);
        private final CompletableFuture<byte[]> body = new CompletableFuture<>();
        private Flow.Subscription subscription;
        private int receivedBytes;

        @Override
        public CompletionStage<byte[]> getBody() {
            return body;
        }

        @Override
        public void onSubscribe(Flow.Subscription subscription) {
            this.subscription = subscription;
            subscription.request(1);
        }

        @Override
        public void onNext(List<ByteBuffer> buffers) {
            if (body.isDone()) {
                return;
            }
            int incomingBytes = 0;
            for (ByteBuffer buffer : buffers) {
                int remaining = buffer.remaining();
                if (remaining > MAX_RESPONSE_BYTES - receivedBytes - incomingBytes) {
                    subscription.cancel();
                    body.completeExceptionally(new ResponseTooLargeException());
                    return;
                }
                incomingBytes += remaining;
            }
            try {
                byte[] chunk = new byte[incomingBytes];
                int offset = 0;
                for (ByteBuffer buffer : buffers) {
                    ByteBuffer copy = buffer.duplicate();
                    int remaining = copy.remaining();
                    copy.get(chunk, offset, remaining);
                    offset += remaining;
                }
                bytes.writeBytes(chunk);
                receivedBytes += incomingBytes;
            } catch (RuntimeException e) {
                subscription.cancel();
                body.completeExceptionally(e);
                return;
            }
            subscription.request(1);
        }

        @Override
        public void onError(Throwable throwable) {
            body.completeExceptionally(throwable);
        }

        @Override
        public void onComplete() {
            body.complete(bytes.toByteArray());
        }
    }

    private static final class ResponseTooLargeException extends IOException {
        private static final long serialVersionUID = 1L;
    }
}
