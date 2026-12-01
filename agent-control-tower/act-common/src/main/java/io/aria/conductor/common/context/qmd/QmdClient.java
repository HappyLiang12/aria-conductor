package io.aria.conductor.common.context.qmd;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.aria.conductor.common.model.Sensitivity;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Minimal qmd REST client for the verified memory/knowledge vault. */
@Component
public class QmdClient {

    private static final Logger LOG = LoggerFactory.getLogger(QmdClient.class);
    private static final ObjectMapper JSON = new ObjectMapper().findAndRegisterModules();
    private static final String FILE_PREFIX = "qmd://";
    private static final Set<String> ALLOWED_COLLECTIONS = Set.of("memory-verified", "knowledge-verified");
    private static final long MAX_VAULT_BODY_BYTES = 64_000L;
    private static final int MAX_VAULT_SNIPPET_CHARS = 600;
    private static final Pattern SENTENCE_BOUNDARY =
            Pattern.compile("(?<=[?？!！。;；\\n])|(?<=\\.)\\s+(?=[A-Z])");
    private static final Pattern TOKEN = Pattern.compile("[A-Za-z0-9_./:#-]{3,64}");
    private static final int MAX_QUERY_PARTS = 6;
    private static final int MAX_EXACT_TOKENS = 4;

    private final HttpClient http;

    public QmdClient() {
        this(HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build());
    }

    QmdClient(HttpClient http) {
        this.http = Objects.requireNonNull(http);
    }

    public QmdResult query(QmdQuery query) {
        if (query == null || query.text() == null || query.text().isBlank()
                || query.url() == null || query.url().isBlank()
                || query.collections().isEmpty()) {
            return QmdResult.empty();
        }
        for (String collection : query.collections()) {
            if (collection == null || !ALLOWED_COLLECTIONS.contains(collection)) {
                return QmdResult.degraded("qmd-collection");
            }
        }
        try {
            HttpRequest request = HttpRequest.newBuilder(URI.create(stripSlash(query.url()) + "/query"))
                    .timeout(Duration.ofMillis(Math.max(1, query.timeoutMillis())))
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(
                            JSON.writeValueAsString(requestBody(query)), StandardCharsets.UTF_8))
                    .build();
            HttpResponse<String> response = http.send(request,
                    HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (response.statusCode() / 100 != 2) {
                return QmdResult.degraded("qmd-http-" + response.statusCode());
            }
            return parse(response.body(), query);
        } catch (HttpTimeoutException e) {
            return QmdResult.degraded("qmd-timeout");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return QmdResult.degraded("qmd-interrupted");
        } catch (IllegalArgumentException | IOException e) {
            LOG.warn("qmd query degraded: {}", e.getClass().getName());
            return QmdResult.degraded("qmd-error");
        }
    }

    private static ObjectNode requestBody(QmdQuery query) {
        ObjectNode body = JSON.createObjectNode();
        ArrayNode searches = body.putArray("searches");
        // qmd's lex search ANDs every term, so a full natural-language turn returns
        // nothing relevant; its vec search also dilutes a multi-question turn. Search
        // each question on its own, and keep exact identifiers as lex searches.
        for (String part : queryParts(query.text())) {
            searches.addObject().put("type", "vec").put("query", part);
        }
        for (String token : exactTokens(query.text())) {
            searches.addObject().put("type", "lex").put("query", token);
        }
        body.put("intent", query.text());
        ArrayNode collections = body.putArray("collections");
        query.collections().forEach(collections::add);
        body.put("limit", Math.max(1, query.limit()));
        body.put("minScore", query.minScore());
        body.put("rerank", false);
        body.set("filter", filter(query.scope(), query.ceiling()));
        return body;
    }

    static List<String> queryParts(String text) {
        if (text == null || text.isBlank()) {
            return List.of();
        }
        List<String> parts = new ArrayList<>();
        for (String raw : SENTENCE_BOUNDARY.split(text.strip())) {
            String part = raw.strip();
            if (part.isEmpty()) {
                continue;
            }
            parts.add(part.length() > 1_000 ? part.substring(0, 1_000) : part);
            if (parts.size() == MAX_QUERY_PARTS) {
                break;
            }
        }
        if (parts.isEmpty()) {
            String fallback = text.strip();
            parts.add(fallback.length() > 1_000 ? fallback.substring(0, 1_000) : fallback);
        }
        return parts;
    }

    static List<String> exactTokens(String text) {
        if (text == null || text.isBlank()) {
            return List.of();
        }
        Set<String> tokens = new LinkedHashSet<>();
        Matcher matcher = TOKEN.matcher(text);
        while (matcher.find() && tokens.size() < MAX_EXACT_TOKENS) {
            String token = matcher.group().replaceAll("^[.:#-]+|[.:#-]+$", "");
            if (token.length() < 4 || token.chars().noneMatch(Character::isLetter)) {
                continue;
            }
            boolean codeLike = token.indexOf('_') >= 0
                    || token.indexOf('/') >= 0
                    || token.indexOf('.') >= 0
                    || token.indexOf('#') >= 0
                    || token.matches(".*[a-z][A-Z].*")
                    || token.matches("[A-Z][a-z0-9]+[A-Z].*");
            if (codeLike) {
                tokens.add(token);
            }
        }
        return List.copyOf(tokens);
    }

    private static ObjectNode filter(String scope, Sensitivity ceiling) {
        Sensitivity limit = ceiling == null ? Sensitivity.INTERNAL : ceiling;
        ObjectNode root = JSON.createObjectNode();
        root.put("operator", "and");
        ArrayNode operands = root.putArray("operands");
        if (scope == null || scope.isBlank()) {
            operands.addObject().put("field", "scope").put("operator", "eq").put("value", "user");
        } else if (scope.startsWith("project:")) {
            ObjectNode any = operands.addObject();
            any.put("operator", "or");
            ArrayNode scopes = any.putArray("operands");
            scopes.addObject().put("field", "scope").put("operator", "eq").put("value", "user");
            scopes.addObject().put("field", "scope").put("operator", "eq").put("value", scope);
        } else {
            operands.addObject().put("field", "scope").put("operator", "eq").put("value", scope);
        }
        ObjectNode sensitivity = operands.addObject();
        sensitivity.put("field", "sensitivity").put("operator", "in");
        ArrayNode values = sensitivity.putArray("value");
        for (Sensitivity candidate : Sensitivity.values()) {
            if (candidate.ordinal() <= limit.ordinal()) {
                values.add(candidate.name());
            }
        }
        return root;
    }

    private static QmdResult parse(String raw, QmdQuery query) throws IOException {
        JsonNode results = JSON.readTree(raw).path("results");
        if (!results.isArray()) {
            return QmdResult.empty();
        }
        Sensitivity ceiling = query.ceiling() == null ? Sensitivity.INTERNAL : query.ceiling();
        List<QmdHit> hits = new ArrayList<>();
        for (JsonNode node : results) {
            String file = node.path("file").asText("");
            if (!inAllowedCollection(file)) {
                continue;
            }
            Sensitivity sensitivity = sensitivityOf(node.path("metadata").path("sensitivity").asText(null));
            if (sensitivity.ordinal() > ceiling.ordinal()) {
                continue;
            }
            String snippet = body(query.vaultDir(), file);
            if (snippet.isBlank()) {
                snippet = node.path("snippet").asText("");
            }
            hits.add(new QmdHit(node.path("title").asText(file), file, snippet,
                    node.path("score").asDouble(0), sensitivity));
        }
        return new QmdResult(hits, null);
    }

    private static boolean inAllowedCollection(String file) {
        if (file == null || !file.startsWith(FILE_PREFIX)) {
            return false;
        }
        String rest = file.substring(FILE_PREFIX.length());
        int slash = rest.indexOf('/');
        String collection = slash < 0 ? rest : rest.substring(0, slash);
        return ALLOWED_COLLECTIONS.contains(collection);
    }

    private static String body(String vaultDir, String file) {
        if (vaultDir == null || vaultDir.isBlank() || file == null || !file.startsWith("qmd://")) {
            return "";
        }
        String raw = file.substring("qmd://".length());
        int slash = raw.indexOf('/');
        if (slash < 0) {
            return "";
        }
        String collection = raw.substring(0, slash);
        String relative = raw.substring(slash + 1);
        Path root = switch (collection) {
            case "memory-verified" -> Path.of(expand(vaultDir), "memory", "verified");
            case "knowledge-verified" -> Path.of(expand(vaultDir), "knowledge", "verified");
            default -> null;
        };
        if (root == null) {
            return "";
        }
        Path candidate = root.resolve(relative).normalize();
        if (!candidate.startsWith(root.normalize())) {
            return "";
        }
        try {
            if (!Files.isRegularFile(candidate, LinkOption.NOFOLLOW_LINKS)) {
                return "";
            }
            if (Files.size(candidate) > MAX_VAULT_BODY_BYTES) {
                return "";
            }
            return compact(stripFrontmatter(Files.readString(candidate, StandardCharsets.UTF_8)),
                    MAX_VAULT_SNIPPET_CHARS);
        } catch (IOException e) {
            return "";
        }
    }

    private static String stripFrontmatter(String text) {
        if (!text.startsWith("---")) {
            return text;
        }
        int end = text.indexOf("\n---", 3);
        return end < 0 ? text : text.substring(end + 4).stripLeading();
    }

    private static String compact(String value, int max) {
        String text = value == null ? "" : value.replaceAll("\\s+", " ").strip();
        return text.length() > max ? text.substring(0, max - 1) + "…" : text;
    }

    private static String expand(String path) {
        return path.startsWith("~/") ? System.getProperty("user.home") + path.substring(1) : path;
    }

    private static Sensitivity sensitivityOf(String raw) {
        if (raw == null) {
            return Sensitivity.RESTRICTED;
        }
        String normalized = raw.strip().toUpperCase(Locale.ROOT);
        if (normalized.isEmpty()) {
            return Sensitivity.RESTRICTED;
        }
        try {
            return Sensitivity.valueOf(normalized);
        } catch (IllegalArgumentException e) {
            return Sensitivity.RESTRICTED;
        }
    }

    private static String stripSlash(String url) {
        return url.endsWith("/") ? url.substring(0, url.length() - 1) : url;
    }
}
