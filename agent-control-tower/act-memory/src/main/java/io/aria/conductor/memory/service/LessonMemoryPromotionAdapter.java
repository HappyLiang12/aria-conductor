package io.aria.conductor.memory.service;

import io.aria.conductor.common.model.DecisionLesson;
import io.aria.conductor.common.model.Sensitivity;
import io.aria.conductor.common.port.LessonMemoryPromotionPort;
import io.aria.conductor.memory.dto.AddFactCommand;
import io.aria.conductor.memory.dto.MemoryActor;
import io.aria.conductor.memory.model.MemoryActorType;
import io.aria.conductor.memory.model.MemoryFact;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

import java.util.Optional;
import java.util.UUID;

/**
 * Records a verified decision lesson as governed memory: one fact on the
 * {@code person:operator} entity and, when the lesson names a workflow, one on
 * the {@code workflow:<domain>} entity. Writes are operator writes, so they land
 * ACTIVE and are recallable immediately.
 *
 * <p>The method is intentionally not transactional across its two writes. Each
 * {@link MemoryCommandService#addFactByKey} call owns its transaction, so a store
 * failure rolls back only that write and can surface as {@link Optional#empty()}
 * instead of poisoning the caller's transaction.
 */
@Slf4j
@Component
public class LessonMemoryPromotionAdapter implements LessonMemoryPromotionPort {

    private static final String OPERATOR_KIND = "PERSON";
    private static final String OPERATOR_KEY = "person:operator";
    private static final String WORKFLOW_KIND = "WORKFLOW";
    private static final int RULE_SUMMARY_LIMIT = 400;

    private final MemoryCommandService commands;

    public LessonMemoryPromotionAdapter(MemoryCommandService commands) {
        this.commands = commands;
    }

    @Override
    public Optional<UUID> promoteVerifiedLesson(DecisionLesson lesson) {
        if (lesson == null || lesson.getId() == null || lesson.getId().isBlank()) {
            return Optional.empty();
        }
        String rule = ruleSummary(lesson);
        if (rule.isEmpty()) {
            return Optional.empty();
        }
        String factKey = "verified_lesson." + lesson.getId();
        String sourceRef = "decision-lesson:" + lesson.getId();
        MemoryActor actor = new MemoryActor(MemoryActorType.OPERATOR, "operator");

        MemoryFact operatorFact;
        try {
            operatorFact = commands.addFactByKey(OPERATOR_KIND, OPERATOR_KEY,
                    command(factKey, rule, sourceRef), actor);
        } catch (RuntimeException e) {
            log.warn("verified lesson {} could not be promoted to memory: {}",
                    lesson.getId(), e.getMessage());
            return Optional.empty();
        }

        String domain = domain(lesson);
        if (domain != null) {
            try {
                commands.addFactByKey(WORKFLOW_KIND, "workflow:" + domain,
                        command(factKey, rule, sourceRef), actor);
            } catch (RuntimeException e) {
                log.warn("verified lesson {} could not be recorded on workflow:{}: {}",
                        lesson.getId(), domain, e.getMessage());
            }
        }
        return Optional.of(operatorFact.getId());
    }

    private static AddFactCommand command(String factKey, String rule, String sourceRef) {
        return new AddFactCommand(factKey, rule, "STRING", Sensitivity.INTERNAL, sourceRef);
    }

    private static String ruleSummary(DecisionLesson lesson) {
        String rule = lesson.getRuleSummary();
        if (rule == null || rule.isBlank()) {
            rule = lesson.getUserComment();
        }
        if (rule == null) {
            return "";
        }
        String trimmed = rule.trim();
        return trimmed.length() <= RULE_SUMMARY_LIMIT
                ? trimmed : trimmed.substring(0, RULE_SUMMARY_LIMIT);
    }

    private static String domain(DecisionLesson lesson) {
        String domain = lesson.getDomain();
        return domain == null || domain.isBlank() ? null : domain.trim();
    }
}
