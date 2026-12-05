package io.aria.conductor.agent.repository;

import io.aria.conductor.common.model.ToolCall;
import org.springframework.data.repository.Repository;

import java.util.List;
import java.util.UUID;

/**
 * The run-detail audit read of one run's tool calls (issue #166). Read-only: the write
 * path lives with the execution runtime, this exists so the run DTO can answer "what
 * tools ran" without depending on the execution module.
 */
public interface RunToolCallRepository extends Repository<ToolCall, UUID> {

    List<ToolCall> findByRunIdOrderByCreatedAtAsc(UUID runId);
}
