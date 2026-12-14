package io.aria.conductor.common.model;

import jakarta.persistence.*;
import lombok.*;

import java.time.Instant;
import java.util.UUID;

/**
 * One attempt at one workflow node. A re-executed node appends a row with a greater
 * {@code attempt} instead of rewriting history; the checkpoint state is what a resume
 * reads back.
 */
@Entity
@Table(name = "workflow_node_runs", indexes = {
        @Index(name = "idx_wf_node_runs_run", columnList = "workflow_run_id"),
        @Index(name = "idx_wf_node_runs_status", columnList = "status"),
        @Index(name = "idx_wf_node_runs_agent_run", columnList = "agent_run_id")
})
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class WorkflowNodeRun {

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "workflow_run_id", nullable = false, length = 36)
    private String workflowRunId;

    @Column(name = "node_id", nullable = false, length = 120)
    private String nodeId;

    @Column(nullable = false, length = 32)
    private String kind;

    @Builder.Default
    @Column(nullable = false)
    private int attempt = 1;

    @Column(nullable = false, length = 32)
    private String status;

    @Column(name = "agent_run_id", length = 36)
    private String agentRunId;

    @Column(name = "approval_id", length = 36)
    private String approvalId;

    @Column(name = "inputs_snapshot_json", columnDefinition = "TEXT")
    private String inputsSnapshotJson;

    @Column(name = "output_json", columnDefinition = "TEXT")
    private String outputJson;

    @Column(name = "checkpoint_state_json", columnDefinition = "TEXT")
    private String checkpointStateJson;

    @Column(name = "duration_ms")
    private Long durationMs;

    @Column(name = "token_usage_json", columnDefinition = "TEXT")
    private String tokenUsageJson;

    @Column(name = "error_code", length = 100)
    private String errorCode;

    @Column(name = "error_summary", columnDefinition = "TEXT")
    private String errorSummary;

    @Column(name = "started_at")
    private Instant startedAt;

    @Column(name = "completed_at")
    private Instant completedAt;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    @PrePersist
    void prePersist() {
        if (id == null) id = UUID.randomUUID().toString();
        if (createdAt == null) createdAt = Instant.now();
    }
}
