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
        AddFactCommand command = new AddFactCommand(factKey, rule, "STRING", Sensitivity.INTERNAL, sourceRef);

        // The two writes are independent: a RETIRED/MERGED operator entity (live F2)
        // must not prevent the workflow-domain fact, and vice versa.
        Optional<UUID> operatorFact = write(OPERATOR_KIND, OPERATOR_KEY, command, actor, lesson.getId());
        String domain = domain(lesson);
        Optional<UUID> workflowFact = domain == null
                ? Optional.empty()
                : write(WORKFLOW_KIND, "workflow:" + domain, command, actor, lesson.getId());
        return workflowFact.or(() -> operatorFact);
    }

    /** One operator write; a store refusal is logged and yields empty, never throws. */
    private Optional<UUID> write(String kind, String key, AddFactCommand command,
                                 MemoryActor actor, String lessonId) {
        try {
            MemoryFact fact = commands.addFactByKey(kind, key, command, actor);
            return fact == null || fact.getId() == null
                    ? Optional.empty() : Optional.of(fact.getId());
        } catch (RuntimeException e) {
            log.warn("verified lesson {} could not be recorded on {}:{}: {}",
                    lessonId, kind, key, e.getMessage());
            return Optional.empty();
        }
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
