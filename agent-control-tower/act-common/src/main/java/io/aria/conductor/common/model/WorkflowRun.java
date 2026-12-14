package io.aria.conductor.common.model;

import jakarta.persistence.*;
import lombok.*;

import java.time.Instant;
import java.util.UUID;

/**
 * One execution instance of a workflow definition. {@code definitionId} is the join
 * to the definition row; {@code definitionSlug}/{@code definitionVersion} are the
 * identity snapshot the run keeps even if the definition is archived.
 */
@Entity
@Table(name = "workflow_runs", indexes = {
        @Index(name = "idx_wf_runs_def", columnList = "definition_id"),
        @Index(name = "idx_wf_runs_status", columnList = "status"),
        @Index(name = "idx_wf_runs_parent", columnList = "parent_run_id")
})
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class WorkflowRun {

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "definition_id", nullable = false, length = 36)
    private String definitionId;

    @Column(name = "definition_slug", nullable = false, length = 120)
    private String definitionSlug;

    @Column(name = "definition_version", nullable = false)
    private int definitionVersion;

    @Column(nullable = false, length = 255)
    private String title;

    @Column(nullable = false, length = 32)
    private String status;

    @Column(name = "inputs_json", columnDefinition = "TEXT")
    private String inputsJson;

    @Column(name = "context_json", columnDefinition = "TEXT")
    private String contextJson;

    @Column(name = "active_node_ids_json", columnDefinition = "TEXT")
    private String activeNodeIdsJson;

    @Column(name = "parent_run_id", length = 36)
    private String parentRunId;

    @Column(name = "resumed_from_node_id", length = 120)
    private String resumedFromNodeId;

    @Column(name = "failure_brief_json", columnDefinition = "TEXT")
    private String failureBriefJson;

    @Column(name = "triggered_by", nullable = false, length = 32)
    private String triggeredBy;

    @Column(name = "parent_node_run_id", length = 36)
    private String parentNodeRunId;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    @Column(name = "completed_at")
    private Instant completedAt;

    @PrePersist
    void prePersist() {
        if (id == null) id = UUID.randomUUID().toString();
        Instant now = Instant.now();
        if (createdAt == null) createdAt = now;
        if (updatedAt == null) updatedAt = now;
    }

    @PreUpdate
    void preUpdate() {
        updatedAt = Instant.now();
    }
}
