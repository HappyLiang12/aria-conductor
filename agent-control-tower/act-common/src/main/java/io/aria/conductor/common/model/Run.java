package io.aria.conductor.common.model;

import jakarta.persistence.*;
import lombok.*;

import java.time.Instant;
import java.util.UUID;

/**
 * A business run record. Run-level execution metadata (resolved core, mode,
 * workspace, credential reference, deadline, runtime identity, usage) is
 * deliberately NOT duplicated here: it lives in the immutable, run-keyed
 * {@link RunExecutionBinding} recorded before launch, so the running task never
 * re-resolves the agent's mutable settings. Legacy runs have no binding and
 * receive no invented historical core snapshot; unknown usage stays unknown and
 * must not be reported as zero.
 */
@Entity
@Table(name = "runs", indexes = {
        @Index(name = "idx_runs_agent", columnList = "agentId"),
        @Index(name = "idx_runs_status", columnList = "status"),
        @Index(name = "idx_runs_conversation", columnList = "conversationId")
})
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class Run {

    @Id
    @Column(columnDefinition = "UUID")
    private UUID id;

    @Column(nullable = false)
    private UUID agentId;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private RunStatus status;

    @Column(columnDefinition = "TEXT")
    private String promptSeed;

    @Column(name = "conversation_id", length = 36)
    private String conversationId;

    /**
     * The Aria turn's run that dispatched this run, when this run is a child of a
     * dispatch group. Dispatched children deliberately never carry
     * {@link #conversationId}: the timeline/context select by it, so stamping it
     * here would pollute the Aria chat. NULL for every legacy and non-child run.
     */
    @Column(name = "dispatched_by_run_id", columnDefinition = "UUID")
    private UUID dispatchedByRunId;

    /**
     * The approval posture fixed when the run was created (dashboard approval modes).
     * NULL means {@link ApprovalMode#ASK}: legacy rows and API/MCP/live-created runs
     * that declared no mode. Immutable for the lifetime of the run.
     */
    @Enumerated(EnumType.STRING)
    @Column(name = "approval_mode", length = 16)
    private ApprovalMode approvalMode;

    /** Per-run Orca routing overrides (workflow AGENT node); null falls back to the agent. */
    @Column(name = "orca_agent_id", length = 64)
    private String orcaAgentId;

    @Column(name = "orca_model_id", length = 255)
    private String orcaModelId;

    @Column(name = "orca_effort", length = 32)
    private String orcaEffort;

    @Column(name = "worktree_selector", length = 512)
    private String worktreeSelector;

    /** The Orca runtime session/terminal handle (outcome.handle) for this run, when native. */
    @Column(name = "orca_session_id", length = 128)
    private String orcaSessionId;

    @Builder.Default
    private int maxIterations = 50;

    @Builder.Default
    private long totalTokensUsed = 0;

    /**
     * Provider-reported input tokens (F9). Nullable on purpose: a core that does
     * not report usage leaves it unknown; it is never recorded as zero.
     */
    private Long inputTokens;

    /** Provider-reported output tokens; nullable for the same reason as {@link #inputTokens}. */
    private Long outputTokens;

    @Builder.Default
    private int iterationCount = 0;

    private String errorMessage;

    /** Stable identity and repair surface of an actionable failure (null otherwise). */
    @Column(length = 64)
    private String errorCode;

    @Column(length = 32)
    private String errorSurface;

    @Column(columnDefinition = "TEXT")
    private String finalOutput;

    @Column(nullable = false)
    private Instant createdAt;

    private Instant updatedAt;

    private Instant completedAt;

    @PrePersist
    protected void onCreate() {
        if (id == null) id = UUID.randomUUID();
        if (createdAt == null) createdAt = Instant.now();
        if (status == null) status = RunStatus.PENDING;
    }

    @PreUpdate
    protected void onUpdate() {
        updatedAt = Instant.now();
    }
}
