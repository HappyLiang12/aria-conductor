package io.aria.conductor.agent.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.Instant;
import java.util.UUID;

/**
 * One tool call of a run, as the run detail reports it for audit (issue #166): enough to
 * tell a grounded answer from an ungrounded one without opening the progress stream.
 * Argument and result text stay off this DTO — they can carry prompts and page content.
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class RunToolCallSummary {

    private UUID id;
    private String toolName;
    /** Tool-call status name ({@code PENDING/EXECUTING/COMPLETED/FAILED/DENIED}). */
    private String status;
    private int latencyMs;
    private Instant createdAt;
}
