package io.aria.conductor.agent.dto;

import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.RunStatus;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.time.Instant;
import java.util.UUID;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class RunResponse {

    private UUID id;
    private UUID agentId;
    /**
     * The Aria chat conversation this run belongs to. Active Aria conversation
     * runs carry it; detached runs (a deleted conversation's leftover history or
     * a dispatched child) leave it null, which lets the dashboard hide ghosts
     * from the /chat thread list without hiding non-Aria runs.
     */
    private String conversationId;
    private RunStatus status;
    private String promptSeed;
    private int maxIterations;
    /**
     * The usage the provider actually reported (F9), or null when this run never
     * reported a measurement. The stored total defaults to 0, so a primitive here
     * claimed a zero cost for every run whose core reported nothing; Task 7 also
     * classifies an all-zero placeholder report as unreported, so this is null unless
     * the run has a real count.
     */
    private Long totalTokensUsed;
    /**
     * Provider-reported input tokens (Task 7 / spec 5.4), or null when this run
     * reported no measurement. An all-zero placeholder report is null here, never 0:
     * the API must not hand a consumer a number the provider never stated.
     */
    private Long inputTokens;
    /** Provider-reported output tokens; null for the same reason as {@link #inputTokens}. */
    private Long outputTokens;
    /**
     * {@code REPORTED} when the run reported a real measurement, {@code NOT_REPORTED}
     * when it never did (never observed, or the pinned CLI's all-zero placeholder).
     * The UI shows "not reported" from this field instead of rendering a zero cost.
     */
    private String usageState;
    private int iterationCount;
    private String errorMessage;
    /** Stable identity and repair surface of an actionable failure (null otherwise). */
    private String errorCode;
    private String errorSurface;
    private String finalOutput;
    /**
     * The frozen runtime of the run (Fleet Runtime Governance): the core and
     * placement the run was dispatched with, read from its immutable
     * {@code RunExecutionBinding} row. Null when the run has no binding (legacy
     * runs, or runs not yet dispatched) -- the dashboard renders '-'.
     */
    private String coreId;
    private String executionMode;
    /** The Orca runtime session/terminal handle (outcome.handle) when this run ran natively. */
    private String orcaSessionId;
    /**
     * The run's tool calls, name/status only (issue #166): the detail endpoint's answer to
     * "was this answer grounded in a tool result?". Null on list responses and on the
     * direct-instantiation path; the detail endpoint always fills it (possibly empty).
     */
    private java.util.List<RunToolCallSummary> toolCalls;
    /** The mode the run executes with; a legacy row stores null, which means ASK. */
    private ApprovalMode approvalMode;
    private Instant createdAt;
    private Instant updatedAt;
    private Instant completedAt;
    /** Wall-clock execution duration in ms; null until the run has completed. */
    private Long durationMs;
}
