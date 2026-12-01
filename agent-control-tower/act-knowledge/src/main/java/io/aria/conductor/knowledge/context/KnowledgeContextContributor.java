package io.aria.conductor.knowledge.context;

import io.aria.conductor.common.context.ContextContributor;
import io.aria.conductor.common.context.ContextQueryText;
import io.aria.conductor.common.context.ContextRequest;
import io.aria.conductor.common.context.ContextSection;
import io.aria.conductor.common.context.qmd.QmdClient;
import io.aria.conductor.common.context.qmd.QmdQuery;
import io.aria.conductor.common.context.qmd.QmdResult;
import io.aria.conductor.common.context.qmd.QmdScope;
import io.aria.conductor.common.context.qmd.QmdSectionRenderer;
import io.aria.conductor.common.context.weknora.WeKnoraResult;
import io.aria.conductor.common.context.weknora.WeKnoraRetriever;
import io.aria.conductor.common.context.weknora.WeKnoraSectionRenderer;
import io.aria.conductor.common.model.Sensitivity;
import io.aria.conductor.knowledge.service.KnowledgeService;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Optional;

/**
 * WeKnora-first verified knowledge (order 50, optional), followed by qmd and then the
 * newest-five DB path. The verified read goes through the shared
 * {@link WeKnoraRetriever}, which owns enablement, the endpoint, the query plan, the
 * ceiling, fusion, the deadline and degradation, so this contributor injects no WeKnora
 * configuration of its own. When WeKnora is disabled the retriever answers a clean empty
 * result and the contributor keeps the qmd-first behaviour; when qmd is also disabled it
 * keeps the pre-qmd newest-five behaviour, so CI needs no running retrieval service.
 * <p>
 * Only {@code chunk_type=text} verified chunks reach this contributor, and the section
 * renderer enforces both the sensitivity ceiling and the content bound. A clean empty
 * result yields no section rather than the irrelevant newest-five. An unscoped clean
 * empty qmd result keeps the newest-five: every vault knowledge record is project-scoped,
 * so an unscoped query cannot match one and its empty result says nothing about relevance.
 */
@Component
public class KnowledgeContextContributor implements ContextContributor {

    static final String WEKNORA_SECTION_ID = "knowledge:weknora";
    static final String SECTION_ID = "knowledge:qmd";
    static final String TITLE = "Knowledge (shared vault)";
    static final String DEGRADED_REASON = "knowledge-recall-degraded";
    static final int ORDER = 50;
    static final int LIMIT = 5;
    static final int MAX_CONTENT_CHARS = 4_000;

    private final KnowledgeService knowledgeService;
    private final QmdClient qmd;
    private final WeKnoraRetriever weknora;
    private final boolean enabled;
    private final String url;
    private final List<String> collections;
    private final String projectOverride;
    private final String vaultDir;
    private final long timeoutMillis;
    private final int maxResults;
    private final double minScore;

    public KnowledgeContextContributor(KnowledgeService knowledgeService,
            QmdClient qmd,
            WeKnoraRetriever weknora,
            @Value("${aria.knowledge.qmd.enabled:false}") boolean enabled,
            @Value("${aria.knowledge.qmd.url:http://127.0.0.1:8181}") String url,
            @Value("${aria.knowledge.qmd.collections:knowledge-verified}") String collections,
            @Value("${aria.knowledge.qmd.project:}") String projectOverride,
            @Value("${aria.knowledge.qmd.vault-dir:}") String vaultDir,
            @Value("${aria.knowledge.qmd.timeout-ms:5000}") long timeoutMillis,
            @Value("${aria.knowledge.qmd.max-results:4}") int maxResults,
            @Value("${aria.knowledge.qmd.min-score:0.15}") double minScore) {
        this.knowledgeService = knowledgeService;
        this.qmd = qmd;
        this.weknora = weknora;
        this.enabled = enabled;
        this.url = url;
        this.collections = split(collections);
        this.projectOverride = projectOverride;
        this.vaultDir = vaultDir;
        this.timeoutMillis = timeoutMillis;
        this.maxResults = Math.max(1, maxResults);
        this.minScore = minScore;
    }

    @Override
    public String id() {
        return "knowledge";
    }

    @Override
    public int order() {
        return ORDER;
    }

    @Override
    public List<ContextSection> contribute(ContextRequest request) {
        String text = ContextQueryText.of(request);
        boolean weknoraDegraded = false;
        if (!text.isBlank()) {
            // The shared retriever owns enablement, the endpoint, planning, fusion, the
            // deadline and the ceiling; this contributor only renders its answer.
            WeKnoraResult result = weknora.search(text, request.maxSensitivity());
            if (result == null || result.degradedReason() != null) {
                // The real retriever never returns null; a null is a failed primary read,
                // never a clean miss, so it is recorded as degradation like any reason.
                weknoraDegraded = true;
            } else if (!result.hits().isEmpty()) {
                Optional<ContextSection> section = WeKnoraSectionRenderer.render(
                        WEKNORA_SECTION_ID, TITLE, result, request.maxSensitivity(), MAX_CONTENT_CHARS);
                if (section.isPresent()) {
                    return List.of(section.get());
                }
            }
        }
        return qmdFallback(request, text, weknoraDegraded);
    }

    private List<ContextSection> qmdFallback(ContextRequest request, String text,
            boolean weknoraDegraded) {
        if (!enabled) {
            return withWeKnoraDegradation(
                    knowledgeService.buildKnowledgeSections(LIMIT, request.maxSensitivity()),
                    weknoraDegraded);
        }
        if (text.isBlank()) {
            return List.of();
        }
        String scope = scopeOf(request);
        QmdResult result = qmd.query(new QmdQuery(url, collections, text,
                scope, request.maxSensitivity(),
                maxResults, minScore, timeoutMillis, vaultDir));
        if (result.degradedReason() != null) {
            List<ContextSection> sections = new ArrayList<>(
                    knowledgeService.buildKnowledgeSections(LIMIT, request.maxSensitivity()));
            sections.add(degradedMarker(SECTION_ID));
            if (weknoraDegraded) {
                sections.add(degradedMarker(WEKNORA_SECTION_ID));
            }
            return sections;
        }
        List<ContextSection> sections;
        if (result.hits().isEmpty() && scope == null) {
            // Every vault knowledge record is project-scoped, so an unscoped query can
            // never match one. An empty unscoped result means "unfiltered", not "nothing
            // relevant": keep the newest-five instead of silently deleting knowledge.
            sections = new ArrayList<>(
                    knowledgeService.buildKnowledgeSections(LIMIT, request.maxSensitivity()));
        } else {
            sections = new ArrayList<>(QmdSectionRenderer.render(
                    SECTION_ID, TITLE, result, MAX_CONTENT_CHARS)
                    .map(List::of).orElseGet(List::of));
        }
        return withWeKnoraDegradation(sections, weknoraDegraded);
    }

    private static List<ContextSection> withWeKnoraDegradation(List<ContextSection> sections,
            boolean weknoraDegraded) {
        if (!weknoraDegraded) {
            return sections;
        }
        List<ContextSection> degraded = new ArrayList<>(sections);
        degraded.add(degradedMarker(WEKNORA_SECTION_ID));
        return degraded;
    }

    private static ContextSection degradedMarker(String id) {
        return new ContextSection(id, TITLE, "", Sensitivity.INTERNAL,
                List.of(), false, DEGRADED_REASON);
    }

    /**
     * The vault project scope. A real Aria run's {@code workspaceRef} is {@code MODE@baseRef}
     * (for example {@code HOST@main}), not a path, so {@link QmdScope#projectOf} returns
     * {@code null} there and the configured single-project override applies instead.
     */
    private String scopeOf(ContextRequest request) {
        String scope = QmdScope.projectOf(request.workspaceRef());
        if (scope == null && projectOverride != null && !projectOverride.isBlank()) {
            return "project:" + projectOverride.strip();
        }
        return scope;
    }

    private static List<String> split(String value) {
        if (value == null || value.isBlank()) {
            return List.of();
        }
        return Arrays.stream(value.split(",")).map(String::trim)
                .filter(part -> !part.isBlank()).distinct().toList();
    }
}
