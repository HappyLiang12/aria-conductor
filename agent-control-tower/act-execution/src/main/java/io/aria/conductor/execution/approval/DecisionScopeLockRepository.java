package io.aria.conductor.execution.approval;

import io.aria.conductor.common.model.Run;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.Repository;
import org.springframework.data.repository.query.Param;

import java.util.Optional;
import java.util.UUID;

/**
 * The decision-creation lock of one run. Two ask writers (a permission request,
 * a clarification, a chain final review) can otherwise both read "the run has no
 * open decision" and both insert, leaving two PENDING decisions for one run —
 * the state the single decision model forbids.
 *
 * <p>Locking the run row before the read serializes them: the second writer
 * blocks until the first commits, then observes its PENDING row and refuses.
 * The lock is held until the opening transaction commits, the same idiom as
 * {@link ApprovalDecisionLockRepository}. It lives beside the coordinator (not
 * in the shared repository surface) because only that path owns it.
 */
public interface DecisionScopeLockRepository extends Repository<Run, UUID> {

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select r from Run r where r.id = :runId")
    Optional<Run> lockRun(@Param("runId") UUID runId);
}
