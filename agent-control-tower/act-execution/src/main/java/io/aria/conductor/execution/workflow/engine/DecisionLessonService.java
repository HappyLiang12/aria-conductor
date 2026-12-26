package io.aria.conductor.execution.workflow.engine;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.common.model.DecisionLesson;
import io.aria.conductor.common.model.WorkflowDefinition;
import io.aria.conductor.common.port.LessonMemoryPromotionPort;
import io.aria.conductor.common.repository.DecisionLessonRepository;
import io.aria.conductor.common.repository.WorkflowDefinitionRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * The compounding loop between operator decisions and reusable workflow knowledge.
 *
 * <p>A decided gate becomes a CANDIDATE lesson; verifying it promotes the rule into
 * governed memory (through {@link LessonMemoryPromotionPort}) and marks the lesson
 * VERIFIED, which is what the workflow engine injects into later AGENT prompts.
 * Once a domain carries enough non-dismissed lessons and an ACTIVE definition
 * exists, recording another lesson also seeds a DRAFT revision documenting the
 * learned rules, so the evolution is reviewed like any other draft.
 *
 * <p>Methods are deliberately not transactional as a unit: each repository write
 * owns its transaction, so a failed memory promotion or a failed auto-evolution
 * can be logged without rolling back a decision the operator already made.
 */
@Slf4j
@Service
public class DecisionLessonService {

    public static final String STATUS_CANDIDATE = "CANDIDATE";
    public static final String STATUS_VERIFIED = "VERIFIED";
    public static final String STATUS_DISMISSED = "DISMISSED";
    public static final String DOMAIN_GENERAL = "general";

    static final int EVOLUTION_THRESHOLD = 2;
    private static final int EVOLUTION_RULE_LIMIT = 5;
    private static final String UNKNOWN_DECISION = "UNKNOWN";

    private final DecisionLessonRepository lessons;
    private final WorkflowDefinitionRepository definitions;
    private final WorkflowDefinitionService definitionService;
    private final Optional<LessonMemoryPromotionPort> promotionPort;
    private final ObjectMapper mapper;

    public DecisionLessonService(DecisionLessonRepository lessons,
                                 WorkflowDefinitionRepository definitions,
                                 WorkflowDefinitionService definitionService,
                                 Optional<LessonMemoryPromotionPort> promotionPort,
                                 ObjectMapper mapper) {
        this.lessons = lessons;
        this.definitions = definitions;
        this.definitionService = definitionService;
        this.promotionPort = promotionPort == null ? Optional.empty() : promotionPort;
        this.mapper = mapper;
    }

    /**
     * Records a decided gate as a CANDIDATE lesson and, once the domain has enough
     * lessons, seeds a DRAFT revision that documents them.
     *
     * <p>{@code REQUIRES_NEW} because the deciding listener fires after commit: the
     * outer transaction is completed but still bound to the thread, and a REQUIRED
     * write here would join it and never commit.
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public DecisionLesson recordFromDecision(UUID approvalId, UUID workflowRunId,
                                             String domain, String decision, String comment) {
        String normalizedDomain = domain == null || domain.isBlank() ? DOMAIN_GENERAL : domain.trim();
        String userDecision = decision == null || decision.isBlank()
                ? UNKNOWN_DECISION : decision.trim();
        if ("DENIED".equalsIgnoreCase(userDecision)) {
            userDecision = "REJECTED";
        }
        DecisionLesson lesson = lessons.save(DecisionLesson.builder()
                .decisionId(approvalId == null ? null : approvalId.toString())
                .workflowRunId(workflowRunId == null ? null : workflowRunId.toString())
                .domain(normalizedDomain)
                .userDecision(userDecision)
                .userComment(comment)
                .ruleSummary(distilledRule(comment, userDecision))
                .evidenceJson(evidence(approvalId, workflowRunId, userDecision))
                .status(STATUS_CANDIDATE)
                .hitCount(1)
                .build());
        lesson = autoVerify(lesson);
        evolve(normalizedDomain);
        return lesson;
    }

    /**
     * Immediately verifies a recorded lesson and promotes it into governed memory when the
     * promotion port is available. The decision path must never fail because memory is
     * absent or unavailable, so the lesson stays CANDIDATE in those cases.
     */
    private DecisionLesson autoVerify(DecisionLesson lesson) {
        if (promotionPort.isEmpty()) {
            return lesson;
        }
        try {
            Optional<UUID> factId = promotionPort.get().promoteVerifiedLesson(lesson);
            if (factId == null || factId.isEmpty()) {
                return lesson;
            }
            lesson.setMemoryFactId(factId.get().toString());
            lesson.setStatus(STATUS_VERIFIED);
            lesson.setUpdatedAt(Instant.now());
            return lessons.save(lesson);
        } catch (RuntimeException e) {
            log.warn("lesson {} could not be auto-verified and promoted to memory: {}",
                    lesson.getId(), e.getMessage());
            return lesson;
        }
    }

    /** Marks the lesson VERIFIED and promotes it into governed memory when available. */
    public DecisionLesson verify(String lessonId) {
        DecisionLesson lesson = require(lessonId);
        lesson.setStatus(STATUS_VERIFIED);
        lesson.setUpdatedAt(Instant.now());
        if (lesson.getMemoryFactId() == null) {
            promotionPort.ifPresent(port -> {
                try {
                    port.promoteVerifiedLesson(lesson)
                            .ifPresent(factId -> lesson.setMemoryFactId(factId.toString()));
                } catch (RuntimeException e) {
                    log.warn("verified lesson {} could not be promoted to memory: {}",
                            lessonId, e.getMessage());
                }
            });
        }
        return lessons.save(lesson);
    }

    public DecisionLesson dismiss(String lessonId) {
        DecisionLesson lesson = require(lessonId);
        lesson.setStatus(STATUS_DISMISSED);
        lesson.setUpdatedAt(Instant.now());
        return lessons.save(lesson);
    }

    public List<DecisionLesson> list(String domain, String status) {
        String normalizedStatus = status == null || status.isBlank()
                ? null : status.trim().toUpperCase(Locale.ROOT);
        String normalizedDomain = domain == null || domain.isBlank() ? null : domain.trim();
        if (normalizedDomain != null && normalizedStatus != null) {
            return lessons.findByDomainAndStatusOrderByHitCountDesc(normalizedDomain, normalizedStatus);
        }
        if (normalizedDomain != null) {
            return lessons.findByDomainOrderByHitCountDesc(normalizedDomain);
        }
        if (normalizedStatus != null) {
            return lessons.findByStatusOrderByHitCountDesc(normalizedStatus);
        }
        return lessons.findAllByOrderByHitCountDesc();
    }

    private void evolve(String domain) {
        if (DOMAIN_GENERAL.equals(domain)) {
            return;
        }
        List<DecisionLesson> domainLessons = lessons.findByDomainOrderByHitCountDesc(domain);
        List<DecisionLesson> live = domainLessons.stream()
                .filter(lesson -> !STATUS_DISMISSED.equalsIgnoreCase(lesson.getStatus()))
                .toList();
        if (live.size() < EVOLUTION_THRESHOLD) {
            return;
        }
        Optional<WorkflowDefinition> active = definitions.findFirstBySlugAndStatusOrderByVersionDesc(
                domain, WorkflowDefinition.Status.ACTIVE);
        if (active.isEmpty()) {
            return;
        }
        boolean draftExists = definitions.findBySlugOrderByVersionDesc(domain).stream()
                .anyMatch(definition -> definition.getStatus() == WorkflowDefinition.Status.DRAFT);
        if (draftExists) {
            return;
        }
        try {
            definitionService.createDraft(domain, active.get().getName(),
                    evolutionDescription(active.get().getDescription(), live),
                    active.get().getCategory(), active.get().getDefinitionYaml(),
                    WorkflowDefinition.CreatedBy.ARIA);
            log.info("workflow '{}' auto-evolved: a draft revision documents {} operator lessons",
                    domain, live.size());
        } catch (RuntimeException e) {
            log.warn("workflow '{}' could not auto-evolve from {} lessons: {}",
                    domain, live.size(), e.getMessage());
        }
    }

    private DecisionLesson require(String lessonId) {
        return lessons.findById(lessonId)
                .orElseThrow(() -> new WorkflowNotFoundException("decision lesson", lessonId));
    }

    private static String distilledRule(String comment, String decision) {
        if (comment != null && !comment.isBlank()) {
            return comment.trim();
        }
        return decision;
    }

    private String evidence(UUID approvalId, UUID workflowRunId, String decision) {
        Map<String, Object> evidence = new LinkedHashMap<>();
        evidence.put("approvalId", approvalId == null ? null : approvalId.toString());
        evidence.put("workflowRunId", workflowRunId == null ? null : workflowRunId.toString());
        evidence.put("decision", decision);
        try {
            return mapper.writeValueAsString(evidence);
        } catch (JsonProcessingException e) {
            return "{}";
        }
    }

    private static String evolutionDescription(String current, List<DecisionLesson> live) {
        StringBuilder description = new StringBuilder(current == null ? "" : current.trim());
        if (description.length() > 0) {
            description.append("\n\n");
        }
        description.append("Auto-evolved from ").append(live.size())
                .append(" operator lessons:\n");
        live.stream()
                .map(DecisionLesson::getRuleSummary)
                .filter(rule -> rule != null && !rule.isBlank())
                .map(String::trim)
                .distinct()
                .limit(EVOLUTION_RULE_LIMIT)
                .forEach(rule -> description.append("- ").append(rule).append('\n'));
        return description.toString().trim();
    }
}
