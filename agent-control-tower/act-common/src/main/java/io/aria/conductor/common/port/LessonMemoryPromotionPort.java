package io.aria.conductor.common.port;

import io.aria.conductor.common.model.DecisionLesson;

import java.util.Optional;
import java.util.UUID;

/**
 * Promotes a verified decision lesson into governed long-term memory.
 *
 * <p>Declared in the shared kernel because the workflow engine (act-execution)
 * verifies lessons and the governed memory store (act-memory) records them, and
 * act-memory must not depend on act-execution. The memory module implements this
 * port; callers inject it optionally and treat an empty result as "memory is not
 * available in this composition" rather than failing the verification.
 */
@FunctionalInterface
public interface LessonMemoryPromotionPort {

    /**
     * Records {@code lesson} as a governed memory fact and returns the fact id.
     *
     * @return the recorded fact id, or empty when the memory store or the lesson's
     *         entities could not be resolved
     */
    Optional<UUID> promoteVerifiedLesson(DecisionLesson lesson);
}
