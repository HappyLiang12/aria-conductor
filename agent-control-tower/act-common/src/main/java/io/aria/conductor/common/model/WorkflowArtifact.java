package io.aria.conductor.common.model;

import jakarta.persistence.*;
import lombok.*;

import java.time.Instant;
import java.util.UUID;

/**
 * A first-class artifact produced by a workflow node. Inline kinds carry their bytes
 * in {@code inlineContent}; file-backed kinds resolve {@code storageUri} under the
 * configured artifact root; links carry only the URL.
 */
@Entity
@Table(name = "workflow_artifacts", indexes = {
        @Index(name = "idx_wf_artifacts_run", columnList = "workflow_run_id"),
        @Index(name = "idx_wf_artifacts_node_run", columnList = "node_run_id")
})
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class WorkflowArtifact {

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "workflow_run_id", length = 36)
    private String workflowRunId;

    @Column(name = "node_run_id", length = 36)
    private String nodeRunId;

    @Column(nullable = false, length = 255)
    private String name;

    @Column(nullable = false, length = 32)
    private String kind;

    @Column(name = "mime_type", length = 120)
    private String mimeType;

    @Column(name = "storage_uri", nullable = false, columnDefinition = "TEXT")
    private String storageUri;

    @Column(name = "inline_content", columnDefinition = "MEDIUMTEXT")
    private String inlineContent;

    @Column(name = "size_bytes")
    private Long sizeBytes;

    @Column(name = "metadata_json", columnDefinition = "TEXT")
    private String metadataJson;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    @PrePersist
    void prePersist() {
        if (id == null) id = UUID.randomUUID().toString();
        if (createdAt == null) createdAt = Instant.now();
    }
}
