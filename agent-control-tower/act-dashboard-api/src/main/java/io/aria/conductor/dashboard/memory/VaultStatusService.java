package io.aria.conductor.dashboard.memory;

import io.aria.conductor.dashboard.memory.dto.VaultSourceStatusView;
import io.aria.conductor.dashboard.memory.dto.VaultStatusView;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * QA M2: the dashboard could only observe vault degradation in raw tool JSON.
 * This service names the three verified read paths (memory vault, knowledge
 * vault, WeKnora) and reports what is actually true for each: off when the
 * feature is disabled, unconfigured when enabled without an endpoint or
 * credential, and otherwise the outcome of a real HTTP probe against the
 * source's {@code /health}. It never reports a source as available without a
 * successful probe, so the pages cannot paint a broken vault green.
 * <p>
 * Probes are cached briefly: both pages read this on load, and a status chip
 * must not turn into a load generator. The reason codes mirror the ones the
 * retrieval path itself emits ({@code qmd-disabled}, {@code qmd-timeout},
 * {@code weknora-unconfigured}, ...), so the chip and a run's degraded metadata
 * speak the same language.
 */
@Service
public class VaultStatusService {

    private static final Logger LOG = LoggerFactory.getLogger(VaultStatusService.class);
    private static final Duration CACHE_TTL = Duration.ofSeconds(10);
    private static final String MEMORY_ID = "memory-vault";
    private static final String KNOWLEDGE_ID = "knowledge-vault";
    private static final String WEKNORA_ID = "knowledge-weknora";

    /** Answers {@code null} when the endpoint is reachable, else a reason code. */
    @FunctionalInterface
    interface HealthProbe {
        String failureOf(String url, long timeoutMs, String prefix);
    }

    private final boolean memoryEnabled;
    private final String memoryUrl;
    private final List<String> memoryCollections;
    private final boolean knowledgeEnabled;
    private final String knowledgeUrl;
    private final List<String> knowledgeCollections;
    private final boolean weknoraEnabled;
    private final String weknoraUrl;
    private final String weknoraToken;
    private final long timeoutMs;
    private final HttpClient httpClient;
    private final HealthProbe probe;
    private final Map<String, CachedSource> cache = new ConcurrentHashMap<>();

    @Autowired
    public VaultStatusService(
            @Value("${aria.memory.qmd.enabled:false}") boolean memoryEnabled,
            @Value("${aria.memory.qmd.url:http://127.0.0.1:8181}") String memoryUrl,
            @Value("${aria.memory.qmd.collections:memory-verified}") String memoryCollections,
            @Value("${aria.knowledge.qmd.enabled:false}") boolean knowledgeEnabled,
            @Value("${aria.knowledge.qmd.url:http://127.0.0.1:8181}") String knowledgeUrl,
            @Value("${aria.knowledge.qmd.collections:knowledge-verified}") String knowledgeCollections,
            @Value("${aria.knowledge.weknora.enabled:false}") boolean weknoraEnabled,
            @Value("${aria.knowledge.weknora.url:}") String weknoraUrl,
            @Value("${aria.knowledge.weknora.token:}") String weknoraToken,
            @Value("${aria.knowledge.weknora.timeout-ms:5000}") long timeoutMs) {
        this(memoryEnabled, memoryUrl, memoryCollections,
                knowledgeEnabled, knowledgeUrl, knowledgeCollections,
                weknoraEnabled, weknoraUrl, weknoraToken,
                Math.max(1, timeoutMs), null);
    }

    VaultStatusService(boolean memoryEnabled, String memoryUrl, String memoryCollections,
                       boolean knowledgeEnabled, String knowledgeUrl, String knowledgeCollections,
                       boolean weknoraEnabled, String weknoraUrl, String weknoraToken,
                       long timeoutMs, HealthProbe probe) {
        this.memoryEnabled = memoryEnabled;
        this.memoryUrl = memoryUrl;
        this.memoryCollections = split(memoryCollections);
        this.knowledgeEnabled = knowledgeEnabled;
        this.knowledgeUrl = knowledgeUrl;
        this.knowledgeCollections = split(knowledgeCollections);
        this.weknoraEnabled = weknoraEnabled;
        this.weknoraUrl = weknoraUrl;
        this.weknoraToken = weknoraToken;
        this.timeoutMs = Math.max(1, timeoutMs);
        this.httpClient = HttpClient.newBuilder()
                .connectTimeout(Duration.ofMillis(this.timeoutMs))
                .build();
        this.probe = probe == null ? this::probeHttp : probe;
    }

    /** Every read path, in a stable order, with the real state of each. */
    public VaultStatusView status() {
        List<VaultSourceStatusView> sources = new ArrayList<>(3);
        sources.add(qmdStatus(MEMORY_ID, "Verified memory vault", memoryEnabled, memoryUrl,
                memoryCollections));
        sources.add(qmdStatus(KNOWLEDGE_ID, "Knowledge vault", knowledgeEnabled, knowledgeUrl,
                knowledgeCollections));
        sources.add(weknoraStatus());
        return new VaultStatusView(List.copyOf(sources));
    }

    private VaultSourceStatusView qmdStatus(String id, String label, boolean enabled, String url,
                                            List<String> collections) {
        if (!enabled) {
            return new VaultSourceStatusView(id, label, false, url, collections,
                    "DISABLED", "qmd-disabled", Instant.now());
        }
        if (url == null || url.isBlank()) {
            return new VaultSourceStatusView(id, label, true, url, collections,
                    "UNCONFIGURED", "qmd-unconfigured", Instant.now());
        }
        return probed(id, label, url, collections, "qmd", stripSlash(url) + "/health");
    }

    private VaultSourceStatusView weknoraStatus() {
        List<String> collections = List.of();
        if (!weknoraEnabled) {
            return new VaultSourceStatusView(WEKNORA_ID, "Knowledge (WeKnora)", false, weknoraUrl,
                    collections, "DISABLED", "weknora-disabled", Instant.now());
        }
        if (isBlank(weknoraUrl) || isBlank(weknoraToken)) {
            // The retriever itself refuses a blank endpoint or token with this code.
            return new VaultSourceStatusView(WEKNORA_ID, "Knowledge (WeKnora)", true, weknoraUrl,
                    collections, "UNCONFIGURED", "weknora-unconfigured", Instant.now());
        }
        return probed(WEKNORA_ID, "Knowledge (WeKnora)", weknoraUrl, collections, "weknora",
                healthUrlOf(weknoraUrl));
    }

    private VaultSourceStatusView probed(String id, String label, String endpoint,
                                         List<String> collections, String prefix, String healthUrl) {
        CachedSource cached = cache.get(id);
        Instant now = Instant.now();
        if (cached != null && Duration.between(cached.checkedAt(), now).compareTo(CACHE_TTL) < 0) {
            return cached.view();
        }
        String failure = probe.failureOf(healthUrl, timeoutMs, prefix);
        VaultSourceStatusView view = failure == null
                ? new VaultSourceStatusView(id, label, true, endpoint, collections,
                        "AVAILABLE", null, now)
                : new VaultSourceStatusView(id, label, true, endpoint, collections,
                        "DEGRADED", failure, now);
        cache.put(id, new CachedSource(now, view));
        return view;
    }

    /** The probe is a real health read; a non-2xx, timeout or transport error is degradation. */
    private String probeHttp(String healthUrl, long timeoutMs, String prefix) {
        try {
            HttpRequest request = HttpRequest.newBuilder(URI.create(healthUrl))
                    .timeout(Duration.ofMillis(timeoutMs))
                    .GET()
                    .build();
            HttpResponse<Void> response = httpClient.send(request, HttpResponse.BodyHandlers.discarding());
            if (response.statusCode() / 100 == 2) {
                return null;
            }
            return prefix + "-http-" + response.statusCode();
        } catch (HttpTimeoutException e) {
            return prefix + "-timeout";
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return prefix + "-interrupted";
        } catch (IllegalArgumentException | IOException e) {
            LOG.debug("vault health probe failed for {}: {}", healthUrl, e.getClass().getName());
            return prefix + "-error";
        }
    }

    /** WeKnora's configured URL is its MCP endpoint; health lives at the origin root. */
    private static String healthUrlOf(String url) {
        try {
            URI uri = URI.create(url.trim());
            if (uri.getScheme() == null || uri.getHost() == null) {
                return stripSlash(url) + "/health";
            }
            int port = uri.getPort();
            String authority = port < 0 ? uri.getHost() : uri.getHost() + ":" + port;
            return uri.getScheme() + "://" + authority + "/health";
        } catch (IllegalArgumentException e) {
            return stripSlash(url) + "/health";
        }
    }

    private static String stripSlash(String url) {
        String trimmed = url == null ? "" : url.trim();
        return trimmed.endsWith("/") ? trimmed.substring(0, trimmed.length() - 1) : trimmed;
    }

    private static boolean isBlank(String value) {
        return value == null || value.isBlank();
    }

    private static List<String> split(String value) {
        if (isBlank(value)) {
            return List.of();
        }
        return Arrays.stream(value.split(",")).map(String::trim)
                .filter(part -> !part.isBlank()).distinct().toList();
    }

    private record CachedSource(Instant checkedAt, VaultSourceStatusView view) {
    }
}
