package io.aria.conductor.knowledge.context;

import io.aria.conductor.common.context.ContextAdapter;
import io.aria.conductor.common.context.ContextMessage;
import io.aria.conductor.common.context.ContextRequest;
import io.aria.conductor.common.context.ContextSection;
import io.aria.conductor.common.context.qmd.QmdClient;
import io.aria.conductor.common.context.qmd.QmdHit;
import io.aria.conductor.common.context.qmd.QmdQuery;
import io.aria.conductor.common.context.qmd.QmdResult;
import io.aria.conductor.common.context.weknora.WeKnoraHit;
import io.aria.conductor.common.context.weknora.WeKnoraResult;
import io.aria.conductor.common.context.weknora.WeKnoraRetriever;
import io.aria.conductor.common.model.Sensitivity;
import io.aria.conductor.knowledge.service.KnowledgeService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class KnowledgeContextContributorTest {

    @Mock
    KnowledgeService knowledgeService;

    @Mock
    QmdClient qmd;

    @Mock
    WeKnoraRetriever retriever;

    @Test
    void isOptionalAndOrderedAfterMemory() {
        KnowledgeContextContributor contributor = contributor(false);
        assertThat(contributor.id()).isEqualTo("knowledge");
        assertThat(contributor.order()).isEqualTo(50);
        assertThat(contributor.required()).isFalse();
    }

    /**
     * The shared retriever answers a clean empty result when WeKnora is disabled, so the
     * shipped default keeps the pre-WeKnora newest-five behaviour and no fallback section.
     */
    @Test
    void disabledFallsBackToTheExistingNewestFive() {
        ContextSection fallback = new ContextSection("knowledge:1", "deploy", "blue-green",
                Sensitivity.INTERNAL, List.of(UUID.randomUUID().toString()), false, null);
        when(retriever.search(any(), any())).thenReturn(WeKnoraResult.empty());
        when(knowledgeService.buildKnowledgeSections(5, Sensitivity.INTERNAL))
                .thenReturn(List.of(fallback));

        assertThat(contributor(false).contribute(request())).containsExactly(fallback);
        verifyNoInteractions(qmd);
    }

    @Test
    void qmdHitsReplaceTheNewestFive() {
        when(retriever.search(any(), any())).thenReturn(WeKnoraResult.empty());
        when(qmd.query(any())).thenReturn(new QmdResult(List.of(
                new QmdHit("t", "qmd://knowledge-verified/a.md", "body", 0.9, Sensitivity.INTERNAL)), null));

        List<ContextSection> sections = contributor(true).contribute(request());

        assertThat(sections).singleElement().satisfies(section -> {
            assertThat(section.id()).isEqualTo("knowledge:qmd");
            assertThat(section.content()).contains("t [qmd://knowledge-verified/a.md]: body");
        });
        verifyNoInteractions(knowledgeService);
    }

    @Test
    void cleanEmptyQmdDoesNotInjectIrrelevantKnowledge() {
        when(retriever.search(any(), any())).thenReturn(WeKnoraResult.empty());
        when(qmd.query(any())).thenReturn(QmdResult.empty());
        assertThat(contributor(true).contribute(request())).isEmpty();
        verifyNoInteractions(knowledgeService);
    }

    /**
     * Every vault knowledge record is project-scoped, so a query without a project scope
     * cannot match any of them; its empty result means "not filtered", not "nothing
     * relevant". Treating that as a relevance-aware clean miss would delete the whole
     * knowledge injection for a real run, whose workspaceRef is {@code MODE@baseRef}.
     */
    @Test
    void unscopedEmptyQmdKeepsTheNewestFive() {
        ContextSection fallback = new ContextSection("knowledge:1", "deploy", "blue-green",
                Sensitivity.INTERNAL, List.of(UUID.randomUUID().toString()), false, null);
        when(retriever.search(any(), any())).thenReturn(WeKnoraResult.empty());
        when(qmd.query(any())).thenReturn(QmdResult.empty());
        when(knowledgeService.buildKnowledgeSections(5, Sensitivity.INTERNAL))
                .thenReturn(List.of(fallback));

        ContextRequest request = new ContextRequest(UUID.randomUUID(), "conv-1",
                UUID.randomUUID(), ContextAdapter.SYNC, 1, "ship it",
                null, Sensitivity.INTERNAL, 24_000, "HOST@main", "", List.of());

        assertThat(contributor(true).contribute(request)).containsExactly(fallback);

        ArgumentCaptor<QmdQuery> query = ArgumentCaptor.forClass(QmdQuery.class);
        verify(qmd).query(query.capture());
        assertThat(query.getValue().scope()).isNull();
    }

    @Test
    void qmdFailureFallsBackAndReportsTheDegradation() {
        ContextSection fallback = new ContextSection("knowledge:1", "deploy", "blue-green",
                Sensitivity.INTERNAL, List.of(UUID.randomUUID().toString()), false, null);
        when(retriever.search(any(), any())).thenReturn(WeKnoraResult.empty());
        when(qmd.query(any())).thenReturn(QmdResult.degraded("qmd-timeout"));
        when(knowledgeService.buildKnowledgeSections(5, Sensitivity.INTERNAL))
                .thenReturn(List.of(fallback));

        List<ContextSection> sections = contributor(true).contribute(request());

        assertThat(sections).contains(fallback);
        assertThat(sections).anySatisfy(section -> {
            assertThat(section.id()).isEqualTo("knowledge:qmd");
            assertThat(section.degradedReason()).isEqualTo("knowledge-recall-degraded");
        });
    }

    @Test
    void modeAtRefUsesTheProjectOverride() {
        when(retriever.search(any(), any())).thenReturn(WeKnoraResult.empty());
        when(qmd.query(any())).thenReturn(QmdResult.empty());
        ContextRequest request = new ContextRequest(UUID.randomUUID(), "conv-1",
                UUID.randomUUID(), ContextAdapter.SYNC, 1, "ship it",
                null, Sensitivity.INTERNAL, 24_000, "HOST@main", "", List.of());

        contributor(true, "aria-conductor").contribute(request);

        ArgumentCaptor<QmdQuery> query = ArgumentCaptor.forClass(QmdQuery.class);
        verify(qmd).query(query.capture());
        assertThat(query.getValue().scope()).isEqualTo("project:aria-conductor");
    }

    /**
     * The shared retriever owns the endpoint configuration; the contributor only supplies the
     * goal-plus-user-turns text and the caller's ceiling, and renders the fused hits.
     */
    @Test
    void retrieverHitsRenderTheVerifiedSection() {
        when(retriever.search("ship it\nHow do we deploy?\nUse blue-green", Sensitivity.INTERNAL))
                .thenReturn(weknoraHits());

        List<ContextSection> sections = contributor(true).contribute(requestWithHistory());

        assertThat(sections).singleElement().satisfies(section -> {
            assertThat(section.id()).isEqualTo("knowledge:weknora");
            assertThat(section.content()).contains(
                    "Deploy [weknora://aria-verified/knowledge-1#4] (score=0.93): blue-green");
            assertThat(section.content()).doesNotContain("aria-derived");
            assertThat(section.sourceIds()).containsExactly(
                    "weknora://aria-verified/knowledge-1#4");
            assertThat(section.sensitivity()).isEqualTo(Sensitivity.INTERNAL);
            assertThat(section.degradedReason()).isNull();
        });
        verify(retriever).search("ship it\nHow do we deploy?\nUse blue-green", Sensitivity.INTERNAL);
        verifyNoInteractions(qmd, knowledgeService);
    }

    /** A clean empty retriever result is a clean miss: qmd answers without a degraded marker. */
    @Test
    void cleanEmptyWeKnoraFallsThroughToQmd() {
        when(retriever.search(any(), any())).thenReturn(WeKnoraResult.empty());
        when(qmd.query(any())).thenReturn(qmdHits());

        List<ContextSection> sections = contributor(true).contribute(request());

        assertThat(sections).singleElement().satisfies(section -> {
            assertThat(section.id()).isEqualTo("knowledge:qmd");
            assertThat(section.content()).contains("t [qmd://knowledge-verified/a.md]: body");
            assertThat(section.degradedReason()).isNull();
        });
        verify(retriever).search(any(), any());
        verify(qmd).query(any());
        verifyNoInteractions(knowledgeService);
    }

    @Test
    void failedWeKnoraFallsThroughToQmdAndAddsADegradedMarker() {
        when(retriever.search(any(), any())).thenReturn(WeKnoraResult.degraded("weknora-timeout"));
        when(qmd.query(any())).thenReturn(qmdHits());

        List<ContextSection> sections = contributor(true).contribute(request());

        assertThat(sections).hasSize(2);
        assertThat(sections).filteredOn(section -> section.degradedReason() == null)
                .singleElement().satisfies(section -> {
                    assertThat(section.id()).isEqualTo("knowledge:qmd");
                    assertThat(section.content()).contains("t [qmd://knowledge-verified/a.md]: body");
                });
        assertThat(sections).filteredOn(section -> section.degradedReason() != null)
                .singleElement().satisfies(marker -> {
                    assertThat(marker.id()).isEqualTo("knowledge:weknora");
                    assertThat(marker.content()).isEmpty();
                    assertThat(marker.sourceIds()).isEmpty();
                    assertThat(marker.sensitivity()).isEqualTo(Sensitivity.INTERNAL);
                    assertThat(marker.truncated()).isFalse();
                    assertThat(marker.degradedReason()).isEqualTo("knowledge-recall-degraded");
                });
        verifyNoInteractions(knowledgeService);
    }

    @Test
    void failedWeKnoraAndDisabledQmdKeepTheNewestFiveWithADegradedMarker() {
        ContextSection fallback = fallbackSection();
        when(retriever.search(any(), any())).thenReturn(WeKnoraResult.degraded("weknora-error"));
        when(knowledgeService.buildKnowledgeSections(5, Sensitivity.INTERNAL))
                .thenReturn(List.of(fallback));

        List<ContextSection> sections = contributor(false).contribute(request());

        assertThat(sections).hasSize(2);
        assertThat(sections).filteredOn(section -> section.degradedReason() == null)
                .containsExactly(fallback);
        assertThat(sections).filteredOn(section -> section.degradedReason() != null)
                .singleElement().satisfies(marker -> {
                    assertThat(marker.id()).isEqualTo("knowledge:weknora");
                    assertThat(marker.content()).isEmpty();
                    assertThat(marker.degradedReason()).isEqualTo("knowledge-recall-degraded");
                });
        verifyNoInteractions(qmd);
    }

    @Test
    void emptyWeKnoraAndUnscopedEmptyQmdKeepTheNewestFive() {
        ContextSection fallback = fallbackSection();
        when(retriever.search(any(), any())).thenReturn(WeKnoraResult.empty());
        when(qmd.query(any())).thenReturn(QmdResult.empty());
        when(knowledgeService.buildKnowledgeSections(5, Sensitivity.INTERNAL))
                .thenReturn(List.of(fallback));
        ContextRequest request = new ContextRequest(UUID.randomUUID(), "conv-1",
                UUID.randomUUID(), ContextAdapter.SYNC, 1, "ship it",
                null, Sensitivity.INTERNAL, 24_000, "HOST@main", "", List.of());

        assertThat(contributor(true).contribute(request)).containsExactly(fallback);

        ArgumentCaptor<QmdQuery> query = ArgumentCaptor.forClass(QmdQuery.class);
        verify(qmd).query(query.capture());
        assertThat(query.getValue().scope()).isNull();
    }

    @Test
    void failedWeKnoraAndFailedQmdKeepOneNormalFallbackAndRecordBothDegradations() {
        ContextSection fallback = fallbackSection();
        when(retriever.search(any(), any())).thenReturn(WeKnoraResult.degraded("weknora-error"));
        when(qmd.query(any())).thenReturn(QmdResult.degraded("qmd-timeout"));
        when(knowledgeService.buildKnowledgeSections(5, Sensitivity.INTERNAL))
                .thenReturn(List.of(fallback));

        List<ContextSection> sections = contributor(true).contribute(request());

        assertThat(sections).filteredOn(section -> section.degradedReason() == null)
                .containsExactly(fallback);
        assertThat(sections).filteredOn(section -> section.degradedReason() != null)
                .hasSize(2)
                .allSatisfy(marker -> {
                    assertThat(marker.content()).isEmpty();
                    assertThat(marker.sourceIds()).isEmpty();
                    assertThat(marker.sensitivity()).isEqualTo(Sensitivity.INTERNAL);
                    assertThat(marker.truncated()).isFalse();
                    assertThat(marker.degradedReason()).isEqualTo("knowledge-recall-degraded");
                })
                .extracting(ContextSection::id)
                .containsExactlyInAnyOrder("knowledge:qmd", "knowledge:weknora");
    }

    @Test
    void publicCeilingSuppressesWeKnoraHitsAndFallsThroughToQmd() {
        when(retriever.search(any(), any())).thenReturn(weknoraHits());
        when(qmd.query(any())).thenReturn(QmdResult.empty());

        assertThat(contributor(true).contribute(
                request().withMaxSensitivity(Sensitivity.PUBLIC))).isEmpty();

        // The caller's ceiling reaches the retriever, and the renderer keeps its own clamp.
        verify(retriever).search("ship it", Sensitivity.PUBLIC);
        ArgumentCaptor<QmdQuery> query = ArgumentCaptor.forClass(QmdQuery.class);
        verify(qmd).query(query.capture());
        assertThat(query.getValue().ceiling()).isEqualTo(Sensitivity.PUBLIC);
        verifyNoInteractions(knowledgeService);
    }

    private KnowledgeContextContributor contributor(boolean qmdEnabled) {
        return contributor(qmdEnabled, "");
    }

    private KnowledgeContextContributor contributor(boolean qmdEnabled, String projectOverride) {
        return new KnowledgeContextContributor(knowledgeService, qmd, retriever,
                qmdEnabled, "http://127.0.0.1:8181", "knowledge-verified", projectOverride,
                "", 1_500, 4, 0.15);
    }

    private static WeKnoraResult weknoraHits() {
        return new WeKnoraResult(List.of(
                new WeKnoraHit("knowledge-1", "aria-verified", "Deploy", "blue-green", 0.93, 4, "text")),
                null);
    }

    private static QmdResult qmdHits() {
        return new QmdResult(List.of(
                new QmdHit("t", "qmd://knowledge-verified/a.md", "body", 0.9, Sensitivity.INTERNAL)),
                null);
    }

    private static ContextSection fallbackSection() {
        return new ContextSection("knowledge:1", "deploy", "blue-green",
                Sensitivity.INTERNAL, List.of(UUID.randomUUID().toString()), false, null);
    }

    private static ContextRequest requestWithHistory() {
        return new ContextRequest(UUID.randomUUID(), "conv-1", UUID.randomUUID(), ContextAdapter.SYNC,
                1, "ship it", null, Sensitivity.INTERNAL, 24_000,
                "D:/repo/aria-conductor", "", List.of(
                        new ContextMessage("user", "How do we deploy?", null),
                        new ContextMessage("assistant", "Use the runbook.", null),
                        new ContextMessage("user", "Use blue-green", null)));
    }

    private static ContextRequest request() {
        return new ContextRequest(UUID.randomUUID(), "conv-1", UUID.randomUUID(), ContextAdapter.SYNC,
                1, "ship it", null, Sensitivity.INTERNAL, 24_000,
                "D:/repo/aria-conductor", "", List.of());
    }
}
