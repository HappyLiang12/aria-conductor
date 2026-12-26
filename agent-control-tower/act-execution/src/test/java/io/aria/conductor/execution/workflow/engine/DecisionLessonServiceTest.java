package io.aria.conductor.execution.workflow.engine;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.common.model.DecisionLesson;
import io.aria.conductor.common.model.WorkflowDefinition;
import io.aria.conductor.common.port.LessonMemoryPromotionPort;
import io.aria.conductor.common.repository.DecisionLessonRepository;
import io.aria.conductor.common.repository.WorkflowDefinitionRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class DecisionLessonServiceTest {

    private final DecisionLessonRepository lessons = mock(DecisionLessonRepository.class);
    private final WorkflowDefinitionRepository definitions = mock(WorkflowDefinitionRepository.class);
    private final WorkflowDefinitionService definitionService = mock(WorkflowDefinitionService.class);
    private final LessonMemoryPromotionPort promotionPort = mock(LessonMemoryPromotionPort.class);

    private DecisionLessonService service;

    @BeforeEach
    void setUp() {
        service = new DecisionLessonService(lessons, definitions, definitionService,
                Optional.of(promotionPort), new ObjectMapper());
        when(lessons.save(any())).thenAnswer(invocation -> {
            DecisionLesson lesson = invocation.getArgument(0);
            if (lesson.getId() == null) {
                lesson.setId(UUID.randomUUID().toString());
            }
            return lesson;
        });
    }

    @Test
    void recordsAndAutoVerifiesALessonDistilledFromTheOperatorComment() {
        UUID approvalId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        UUID factId = UUID.randomUUID();
        when(lessons.findByDomainOrderByHitCountDesc("homelab-uat")).thenReturn(List.of());
        when(promotionPort.promoteVerifiedLesson(any())).thenReturn(Optional.of(factId));

        DecisionLesson lesson = service.recordFromDecision(approvalId, runId, "homelab-uat",
                "REJECTED", "Never merge without a passing QA run");

        assertThat(lesson.getStatus()).isEqualTo(DecisionLessonService.STATUS_VERIFIED);
        assertThat(lesson.getMemoryFactId()).isEqualTo(factId.toString());
        assertThat(lesson.getRuleSummary()).isEqualTo("Never merge without a passing QA run");
        assertThat(lesson.getUserDecision()).isEqualTo("REJECTED");
        assertThat(lesson.getUserComment()).isEqualTo("Never merge without a passing QA run");
        assertThat(lesson.getDecisionId()).isEqualTo(approvalId.toString());
        assertThat(lesson.getWorkflowRunId()).isEqualTo(runId.toString());
        assertThat(lesson.getDomain()).isEqualTo("homelab-uat");
        assertThat(lesson.getHitCount()).isEqualTo(1);
        assertThat(lesson.getEvidenceJson()).contains(approvalId.toString());
    }

    @Test
    void fallsBackToTheDecisionWhenThereIsNoComment() {
        when(lessons.findByDomainOrderByHitCountDesc("general")).thenReturn(List.of());

        DecisionLesson lesson = service.recordFromDecision(UUID.randomUUID(), null,
                "  ", "REJECTED", "   ");

        assertThat(lesson.getDomain()).isEqualTo(DecisionLessonService.DOMAIN_GENERAL);
        assertThat(lesson.getRuleSummary()).isEqualTo("REJECTED");
        assertThat(lesson.getWorkflowRunId()).isNull();
    }

    @Test
    void twoLessonsOnAnActiveWorkflowEvolveANewDraftRevision() {
        WorkflowDefinition active = WorkflowDefinition.builder()
                .id("def-1")
                .slug("homelab-uat")
                .version(1)
                .status(WorkflowDefinition.Status.ACTIVE)
                .name("Homelab UAT")
                .description("base workflow")
                .category(WorkflowDefinition.Category.DEV)
                .definitionYaml("slug: homelab-uat")
                .build();
        when(lessons.findByDomainOrderByHitCountDesc("homelab-uat")).thenReturn(List.of(
                lesson("VERIFIED", "Always run the QA agent twice"),
                lesson("CANDIDATE", "Never merge without a passing QA run")));
        when(definitions.findFirstBySlugAndStatusOrderByVersionDesc(
                "homelab-uat", WorkflowDefinition.Status.ACTIVE)).thenReturn(Optional.of(active));
        when(definitions.findBySlugOrderByVersionDesc("homelab-uat")).thenReturn(List.of(active));

        service.recordFromDecision(UUID.randomUUID(), UUID.randomUUID(), "homelab-uat",
                "REJECTED", "Never merge without a passing QA run");

        verify(definitionService).createDraft(eq("homelab-uat"), eq("Homelab UAT"),
                contains("Never merge without a passing QA run"), eq(WorkflowDefinition.Category.DEV),
                eq("slug: homelab-uat"), eq(WorkflowDefinition.CreatedBy.ARIA));
    }

    @Test
    void aSingleLessonDoesNotEvolveAWorkflow() {
        when(lessons.findByDomainOrderByHitCountDesc("homelab-uat")).thenReturn(List.of(
                lesson("CANDIDATE", "One lesson")));

        service.recordFromDecision(UUID.randomUUID(), null, "homelab-uat", "REJECTED", "One lesson");

        verify(definitionService, never()).createDraft(any(), any(), any(), any(), any(), any());
    }

    @Test
    void anExistingDraftSuppressesAutoEvolution() {
        WorkflowDefinition active = WorkflowDefinition.builder()
                .id("def-1")
                .slug("homelab-uat")
                .version(1)
                .status(WorkflowDefinition.Status.ACTIVE)
                .name("Homelab UAT")
                .category(WorkflowDefinition.Category.DEV)
                .definitionYaml("slug: homelab-uat")
                .build();
        WorkflowDefinition draft = WorkflowDefinition.builder()
                .id("def-2")
                .slug("homelab-uat")
                .version(2)
                .status(WorkflowDefinition.Status.DRAFT)
                .name("Homelab UAT")
                .category(WorkflowDefinition.Category.DEV)
                .definitionYaml("slug: homelab-uat")
                .build();
        when(lessons.findByDomainOrderByHitCountDesc("homelab-uat")).thenReturn(List.of(
                lesson("VERIFIED", "Rule one"), lesson("VERIFIED", "Rule two")));
        when(definitions.findFirstBySlugAndStatusOrderByVersionDesc(
                "homelab-uat", WorkflowDefinition.Status.ACTIVE)).thenReturn(Optional.of(active));
        when(definitions.findBySlugOrderByVersionDesc("homelab-uat"))
                .thenReturn(List.of(draft, active));

        service.recordFromDecision(UUID.randomUUID(), null, "homelab-uat", "REJECTED", "Rule two");

        verify(definitionService, never()).createDraft(any(), any(), any(), any(), any(), any());
    }

    @Test
    void dismissedLessonsDoNotCountTowardsEvolution() {
        when(lessons.findByDomainOrderByHitCountDesc("homelab-uat")).thenReturn(List.of(
                lesson("VERIFIED", "Kept rule"),
                lesson("DISMISSED", "Rejected rule one"),
                lesson("DISMISSED", "Rejected rule two")));

        service.recordFromDecision(UUID.randomUUID(), null, "homelab-uat", "REJECTED", "Kept rule");

        verify(definitionService, never()).createDraft(any(), any(), any(), any(), any(), any());
    }

    @Test
    void recordFromDecisionStaysCandidateWhenThePromotionPortIsAbsent() {
        DecisionLessonService withoutMemory = new DecisionLessonService(lessons, definitions,
                definitionService, Optional.empty(), new ObjectMapper());
        when(lessons.findByDomainOrderByHitCountDesc("homelab-uat")).thenReturn(List.of());

        DecisionLesson lesson = withoutMemory.recordFromDecision(UUID.randomUUID(), null,
                "homelab-uat", "REJECTED", "Keep the rule");

        assertThat(lesson.getStatus()).isEqualTo(DecisionLessonService.STATUS_CANDIDATE);
        assertThat(lesson.getMemoryFactId()).isNull();
        verify(promotionPort, never()).promoteVerifiedLesson(any());
    }

    @Test
    void recordFromDecisionStaysCandidateWhenPromotionFails() {
        when(lessons.findByDomainOrderByHitCountDesc("homelab-uat")).thenReturn(List.of());
        when(promotionPort.promoteVerifiedLesson(any()))
                .thenThrow(new RuntimeException("memory unavailable"));

        DecisionLesson lesson = service.recordFromDecision(UUID.randomUUID(), null,
                "homelab-uat", "REJECTED", "Keep the rule");

        assertThat(lesson.getStatus()).isEqualTo(DecisionLessonService.STATUS_CANDIDATE);
        assertThat(lesson.getMemoryFactId()).isNull();
    }

    @Test
    void recordFromDecisionStaysCandidateWhenPromotionReturnsEmpty() {
        when(lessons.findByDomainOrderByHitCountDesc("homelab-uat")).thenReturn(List.of());
        when(promotionPort.promoteVerifiedLesson(any())).thenReturn(Optional.empty());

        DecisionLesson lesson = service.recordFromDecision(UUID.randomUUID(), null,
                "homelab-uat", "REJECTED", "Keep the rule");

        assertThat(lesson.getStatus()).isEqualTo(DecisionLessonService.STATUS_CANDIDATE);
        assertThat(lesson.getMemoryFactId()).isNull();
    }

    @Test
    void verifySetsVerifiedAndPromotesTheLessonToMemory() {
        DecisionLesson lesson = lessonWithId("l-1", DecisionLessonService.STATUS_CANDIDATE);
        UUID factId = UUID.randomUUID();
        when(lessons.findById("l-1")).thenReturn(Optional.of(lesson));
        when(promotionPort.promoteVerifiedLesson(lesson)).thenReturn(Optional.of(factId));

        DecisionLesson verified = service.verify("l-1");

        assertThat(verified.getStatus()).isEqualTo(DecisionLessonService.STATUS_VERIFIED);
        assertThat(verified.getMemoryFactId()).isEqualTo(factId.toString());
    }

    @Test
    void verifyStillVerifiesWhenMemoryIsUnavailable() {
        DecisionLesson lesson = lessonWithId("l-2", DecisionLessonService.STATUS_CANDIDATE);
        when(lessons.findById("l-2")).thenReturn(Optional.of(lesson));
        when(promotionPort.promoteVerifiedLesson(lesson)).thenReturn(Optional.empty());

        DecisionLesson verified = service.verify("l-2");

        assertThat(verified.getStatus()).isEqualTo(DecisionLessonService.STATUS_VERIFIED);
        assertThat(verified.getMemoryFactId()).isNull();
    }

    @Test
    void verifyDoesNotPromoteTwice() {
        DecisionLesson lesson = lessonWithId("l-3", DecisionLessonService.STATUS_VERIFIED);
        lesson.setMemoryFactId("already-promoted");
        when(lessons.findById("l-3")).thenReturn(Optional.of(lesson));

        assertThat(service.verify("l-3").getMemoryFactId()).isEqualTo("already-promoted");
        verify(promotionPort, never()).promoteVerifiedLesson(any());
    }

    @Test
    void dismissSetsDismissed() {
        DecisionLesson lesson = lessonWithId("l-4", DecisionLessonService.STATUS_CANDIDATE);
        when(lessons.findById("l-4")).thenReturn(Optional.of(lesson));

        assertThat(service.dismiss("l-4").getStatus())
                .isEqualTo(DecisionLessonService.STATUS_DISMISSED);
    }

    @Test
    void missingLessonIsNotFound() {
        when(lessons.findById("missing")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.verify("missing"))
                .isInstanceOf(WorkflowNotFoundException.class);
    }

    @Test
    void listUsesTheNarrowestFilterAndNormalizesStatus() {
        DecisionLesson lesson = lesson("VERIFIED", "rule");
        when(lessons.findAllByOrderByHitCountDesc()).thenReturn(List.of(lesson));
        when(lessons.findByDomainOrderByHitCountDesc("PA")).thenReturn(List.of(lesson));
        when(lessons.findByStatusOrderByHitCountDesc("VERIFIED")).thenReturn(List.of(lesson));
        when(lessons.findByDomainAndStatusOrderByHitCountDesc("PA", "VERIFIED"))
                .thenReturn(List.of(lesson));

        assertThat(service.list(null, null)).containsExactly(lesson);
        assertThat(service.list("PA", null)).containsExactly(lesson);
        assertThat(service.list(null, "verified")).containsExactly(lesson);
        assertThat(service.list("PA", "VERIFIED")).containsExactly(lesson);
    }

    private static DecisionLesson lesson(String status, String rule) {
        return DecisionLesson.builder()
                .id(UUID.randomUUID().toString())
                .domain("homelab-uat")
                .userDecision("REJECTED")
                .ruleSummary(rule)
                .status(status)
                .hitCount(1)
                .build();
    }

    private static DecisionLesson lessonWithId(String id, String status) {
        return DecisionLesson.builder()
                .id(id)
                .domain("homelab-uat")
                .userDecision("REJECTED")
                .ruleSummary("rule")
                .status(status)
                .hitCount(1)
                .build();
    }
}
