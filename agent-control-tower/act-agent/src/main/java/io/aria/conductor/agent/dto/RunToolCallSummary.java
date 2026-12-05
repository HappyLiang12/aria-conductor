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
    /**
     * {@code COMPLETED} when a result observation followed in the same run; {@code PENDING}
     * when the call started with no result while the run is still active; {@code ABANDONED}
     * for such a call on a run that already ended. Nothing else is inferred.
     */
    private String status;
    private Instant createdAt;
}
