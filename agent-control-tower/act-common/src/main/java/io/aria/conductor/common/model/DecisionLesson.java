package io.aria.conductor.common.model;

import jakarta.persistence.*;
import lombok.*;

import java.time.Instant;
import java.util.UUID;

/**
 * A promoted operator decision: the domain, what the operator chose, and the rule the
 * engine may apply next time. {@code memoryFactId}/{@code knowledgeItemId} link the
 * lesson into governed memory once an operator promotes it.
 */
@Entity
@Table(name = "decision_lessons", indexes = {
        @Index(name = "idx_decision_lessons_domain", columnList = "domain, status"),
        @Index(name = "idx_decision_lessons_run", columnList = "workflow_run_id")
})
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class DecisionLesson {

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "decision_id", length = 36)
    private String decisionId;

    @Column(name = "workflow_run_id", length = 36)
    private String workflowRunId;

    @Column(nullable = false, length = 120)
    private String domain;

    @Column(name = "user_decision", nullable = false, length = 64)
    private String userDecision;

    @Column(name = "user_comment", columnDefinition = "TEXT")
    private String userComment;

    @Column(name = "rule_summary", nullable = false, columnDefinition = "TEXT")
    private String ruleSummary;

    @Column(name = "evidence_json", columnDefinition = "TEXT")
    private String evidenceJson;

    @Column(nullable = false, length = 32)
    private String status;

    @Builder.Default
    @Column(name = "hit_count", nullable = false)
    private int hitCount = 1;

    @Column(name = "memory_fact_id", length = 36)
    private String memoryFactId;

    @Column(name = "knowledge_item_id", length = 36)
    private String knowledgeItemId;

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
