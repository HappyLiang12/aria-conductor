package io.aria.conductor.common.model;

import jakarta.persistence.*;
import lombok.*;

import java.time.Instant;
import java.util.UUID;

/**
 * One immutable YAML revision of a declarative workflow. A slug/version pair is the
 * natural key; status only moves forward (DRAFT -> ACTIVE -> ARCHIVED) and the run
 * rows keep their own slug/version snapshot.
 */
@Entity
@Table(name = "workflow_definitions",
        uniqueConstraints = @UniqueConstraint(name = "uk_wf_def_slug_version",
                columnNames = {"slug", "version"}),
        indexes = {
                @Index(name = "idx_wf_def_status", columnList = "status"),
                @Index(name = "idx_wf_def_category", columnList = "category")
        })
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class WorkflowDefinition {

    public enum Status { DRAFT, ACTIVE, ARCHIVED }
    public enum Category { PA, FACTORY, DEV, HOMELAB, CUSTOM }
    public enum CreatedBy { USER, ARIA }

    @Id
    @Column(length = 36)
    private String id;

    @Column(nullable = false, length = 120)
    private String slug;

    @Column(nullable = false)
    private int version;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 32)
    private Status status;

    @Column(nullable = false, length = 255)
    private String name;

    @Column(columnDefinition = "TEXT")
    private String description;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 32)
    private Category category;

    @Column(name = "inputs_schema_json", columnDefinition = "TEXT")
    private String inputsSchemaJson;

    @Column(name = "definition_yaml", nullable = false, columnDefinition = "TEXT")
    private String definitionYaml;

    @Enumerated(EnumType.STRING)
    @Column(name = "created_by", nullable = false, length = 32)
    private CreatedBy createdBy;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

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
