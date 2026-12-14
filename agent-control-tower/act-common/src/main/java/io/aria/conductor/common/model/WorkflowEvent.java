package io.aria.conductor.common.model;

import jakarta.persistence.*;
import lombok.*;

import java.time.Instant;
import java.util.UUID;

/** Append-only audit event of a workflow run (node transitions, gate decisions, resumes). */
@Entity
@Table(name = "workflow_events", indexes = {
        @Index(name = "idx_wf_events_run", columnList = "workflow_run_id, created_at")
})
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class WorkflowEvent {

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "workflow_run_id", nullable = false, length = 36)
    private String workflowRunId;

    @Column(name = "node_run_id", length = 36)
    private String nodeRunId;

    @Column(name = "event_type", nullable = false, length = 64)
    private String eventType;

    @Column(nullable = false, length = 64)
    private String actor;

    @Column(name = "payload_json", columnDefinition = "TEXT")
    private String payloadJson;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    @PrePersist
    void prePersist() {
        if (id == null) id = UUID.randomUUID().toString();
        if (createdAt == null) createdAt = Instant.now();
    }
}
