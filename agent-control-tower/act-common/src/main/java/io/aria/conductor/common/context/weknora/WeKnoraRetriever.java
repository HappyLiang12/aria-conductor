package io.aria.conductor.common.context.weknora;

import io.aria.conductor.common.model.Sensitivity;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.TimeUnit;

/**
 * Plans several deterministic WeKnora searches for one question, executes them against a
 * single verified endpoint with one total deadline, and fuses the results.
 *
 * <p>The planner is the contract shared with {@code query_knowledge} and
 * {@code ask_knowledge}; this retriever only adds the execution policy:
 *
 * <ul>
 *   <li>the configured {@code timeout-ms} bounds the whole run, and each call receives
 *       only the time that is left, so one slow query cannot consume the next one's
 *       budget;</li>
 *   <li>only exact {@code chunk_type=text} chunks are admitted, even though
 *       {@link WeKnoraClient} already drops generated chunks;</li>
 *   <li>the same chunk returned by several queries is kept once, at its highest
 *       score, and the fused list is ranked by score descending;</li>
 *   <li>the caller's {@code max-results} caps the fused list;</li>
 *   <li>partial degradation is not an error: if any query produced hits the caller gets
 *       them with a null reason, and only a run in which every query degraded reports a
 *       stable {@code weknora-*} reason.</li>
 * </ul>
 *
 * <p>Disabled, blank-question, or below-{@link Sensitivity#INTERNAL} requests make no
 * upstream call at all. The retriever is a plain object: Task 6 owns the Spring wiring,
 * so constructing it never pulls WeKnora into an Aria startup. Logging is limited to
 * reason tokens and exception class names; URLs, tokens, questions and hit text are
 * never logged.
 */
public final class WeKnoraRetriever {

    static final String UNCONFIGURED = "weknora-unconfigured";
    static final String DEGRADED = "weknora-degraded";
    static final String TIMEOUT = "weknora-timeout";
    static final String ERROR = "weknora-error";
    static final int DEFAULT_TIMEOUT_MS = 5_000;
    static final int DEFAULT_MAX_RESULTS = 4;
    static final int MAX_RESULTS_CEILING = 50;
    private static final int MAX_REASON_CHARS = 64;

    private static final Logger LOG = LoggerFactory.getLogger(WeKnoraRetriever.class);
    private static final String TEXT_CHUNK = "text";

    /** Score first, then identity, so an equal-score fusion is deterministic. */
    private static final Comparator<WeKnoraHit> RANKING = Comparator
            .comparingDouble(WeKnoraHit::score).reversed()
            .thenComparing(WeKnoraHit::knowledgeId)
            .thenComparingInt(WeKnoraHit::chunkIndex);

    private final WeKnoraClient client;
    private final WeKnoraQueryPlanner planner;
    private final WeKnoraRetrievalProperties properties;

    public WeKnoraRetriever(WeKnoraClient client, WeKnoraQueryPlanner planner,
            WeKnoraRetrievalProperties properties) {
        this.client = Objects.requireNonNull(client, "client");
        this.planner = Objects.requireNonNull(planner, "planner");
        this.properties = Objects.requireNonNull(properties, "properties");
    }

    /**
     * Searches the verified knowledge base for one question.
     *
     * @param ceiling the maximum sensitivity the caller may receive; WeKnora Phase 1
     *                knowledge is {@link Sensitivity#INTERNAL}, so a stricter ceiling
     *                yields a clean empty result rather than relabelled content
     * @return fused hits with a null reason, or an empty result carrying a stable
     *         {@code weknora-*} reason when every planned query degraded
     */
    public WeKnoraResult search(String text, Sensitivity ceiling) {
        if (!properties.enabled()) {
            return WeKnoraResult.empty();
        }
        if (isBlank(properties.url()) || isBlank(properties.token())) {
            return WeKnoraResult.degraded(UNCONFIGURED);
        }
        if (ceiling == null || ceiling.ordinal() < Sensitivity.INTERNAL.ordinal()) {
            // Verified WeKnora knowledge is INTERNAL. A PUBLIC-only context must not
            // receive it, and there is no point spending an upstream call.
            return WeKnoraResult.empty();
        }
        if (isBlank(text)) {
            return WeKnoraResult.empty();
        }
        List<String> queries = planner.plan(text);
        if (queries.isEmpty()) {
            return WeKnoraResult.empty();
        }

        long totalMillis = properties.timeoutMs() > 0 ? properties.timeoutMs() : DEFAULT_TIMEOUT_MS;
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(totalMillis);
        int limit = resultLimit();
        Map<String, WeKnoraHit> fused = new LinkedHashMap<>();
        List<String> reasons = new ArrayList<>(queries.size());
        int degradedQueries = 0;

        for (String queryText : queries) {
            long remainingMillis = remainingMillis(deadline);
            if (remainingMillis <= 0) {
                degradedQueries++;
                reasons.add(TIMEOUT);
                continue;
            }
            WeKnoraResult result;
            try {
                result = client.search(new WeKnoraQuery(
                        properties.url(), properties.token(), queryText, limit, remainingMillis));
            } catch (RuntimeException e) {
                // Exception messages can carry the endpoint or the question; log the type only.
                LOG.warn("weknora retrieval degraded: {}", e.getClass().getName());
                degradedQueries++;
                reasons.add(ERROR);
                continue;
            }
            if (result == null) {
                degradedQueries++;
                reasons.add(DEGRADED);
                continue;
            }
            if (result.degradedReason() != null) {
                degradedQueries++;
                reasons.add(safeReason(result.degradedReason()));
                continue;
            }
            for (WeKnoraHit hit : result.hits()) {
                if (hit == null || !TEXT_CHUNK.equals(hit.chunkType())) {
                    continue;
                }
                fused.merge(dedupeKey(hit), hit, (existing, candidate) ->
                        candidate.score() > existing.score() ? candidate : existing);
            }
        }

        List<WeKnoraHit> ranked = fused.values().stream()
                .sorted(RANKING)
                .limit(limit)
                .toList();
        if (!ranked.isEmpty()) {
            // Hits from any clean query are usable even when a sibling query degraded.
            return new WeKnoraResult(ranked, null);
        }
        if (degradedQueries == queries.size()) {
            String reason = reasons.stream().distinct().count() == 1 ? reasons.getFirst() : DEGRADED;
            LOG.warn("weknora retrieval degraded: {}", reason);
            return WeKnoraResult.degraded(reason);
        }
        return WeKnoraResult.empty();
    }

    private int resultLimit() {
        int configured = properties.maxResults();
        if (configured <= 0) {
            return DEFAULT_MAX_RESULTS;
        }
        return Math.min(configured, MAX_RESULTS_CEILING);
    }

    /** Whole milliseconds left, rounded up so a sub-millisecond budget still makes one call. */
    private static long remainingMillis(long deadlineNanos) {
        long remainingNanos = deadlineNanos - System.nanoTime();
        if (remainingNanos <= 0) {
            return 0;
        }
        return Math.max(1, (remainingNanos + 999_999L) / 1_000_000L);
    }

    /** One chunk is identified by its document and index, never by its (repeated) text. */
    private static String dedupeKey(WeKnoraHit hit) {
        return hit.knowledgeId() + "\u0000" + hit.chunkIndex();
    }

    /** Only a short {@code weknora-*} token is propagated; anything else fuses to the stable form. */
    private static String safeReason(String reason) {
        if (reason != null && reason.startsWith("weknora-") && reason.length() <= MAX_REASON_CHARS) {
            return reason;
        }
        return DEGRADED;
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }
}
