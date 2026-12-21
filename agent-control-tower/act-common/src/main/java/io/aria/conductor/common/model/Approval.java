package io.aria.conductor.common.model;

import jakarta.persistence.*;
import lombok.*;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "approvals", indexes = {
        @Index(name = "idx_approvals_run", columnList = "runId"),
        @Index(name = "idx_approvals_status", columnList = "status")
})
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class Approval {

    public enum ApprovalType { TOOL_CALL, SPEC_REVIEW }
    public enum AskType {
        APPROVAL,
        QUESTION,
        /** Legacy post-run sign-off: no new rows (V86 expires the pending ones). */
        REVIEW_REQUEST,
        /** Opt-in chain-level sign-off: one per completed chain that asked for it. */
        FINAL_REVIEW
    }
    public enum ContentKind { MARKDOWN, HTML }

    @Id
    @Column(columnDefinition = "UUID")
    private UUID id;

    @Column(nullable = false)
    private UUID runId;

    private UUID toolCallId;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private ApprovalStatus status;

    private String reason;

    @Builder.Default
    @Enumerated(EnumType.STRING)
    @Column(name = "approval_type", nullable = false, length = 20)
    private ApprovalType approvalType = ApprovalType.TOOL_CALL;

    @Column(columnDefinition = "TEXT")
    private String content;

    @Enumerated(EnumType.STRING)
    @Column(name = "content_kind", length = 20)
    private ContentKind contentKind;

    /** HITL ask link: the kanban card this ask is surfaced on (nullable). */
    @Column(name = "kanban_item_id", length = 36)
    private String kanbanItemId;

    /**
     * Chain scope of a chain-level decision (a {@code FINAL_REVIEW}), nullable for
     * every run-scoped ask. A partial unique index (V85) allows at most one
     * PENDING FINAL_REVIEW per chain.
     */
    @Column(name = "workflow_chain_id", columnDefinition = "UUID")
    private UUID workflowChainId;

    /** Fine-grained ask kind; approvalType stays the governance category. */
    @Builder.Default
    @Enumerated(EnumType.STRING)
    @Column(name = "ask_type", nullable = false, length = 20)
    private AskType askType = AskType.APPROVAL;

    @Column(name = "context_md", columnDefinition = "TEXT")
    private String contextMd;

    @Column(name = "options_json", columnDefinition = "TEXT")
    private String optionsJson;

    @Column(name = "answer", columnDefinition = "TEXT")
    private String answer;

    /** JSON array of workflow artifact ids surfaced on the decision card (V90). */
    @Column(name = "artifact_ids_json", columnDefinition = "TEXT")
    private String artifactIdsJson;

    /** Rendered markdown context shown to the operator on the decision card (V90). */
    @Column(name = "context_markdown", columnDefinition = "TEXT")
    private String contextMarkdown;

    /** Structured decision-gate context (title, risk tier, links, metrics, effects) (V92). */
    @Column(name = "gate_context_json", columnDefinition = "MEDIUMTEXT")
    private String gateContextJson;

    @Column(name = "knowledge_item_id", columnDefinition = "UUID")
    private UUID knowledgeItemId;

    /**
     * Tool identity of an ACP permission ask (F7). A native ask has no companion
     * {@code ToolCall} row, so without this the operator-facing approval used to
     * expose {@code toolName = null}. Null for legacy gate approvals, whose tool
     * identity still comes from the linked tool call.
     */
    @Column(name = "tool_name", length = 255)
    private String toolName;

    /** Argument document of the ask, credential-redacted before persistence. */
    @Column(name = "arguments", columnDefinition = "TEXT")
    private String arguments;

    /** Governance risk tier resolved for {@link #toolName} at registration time. */
    @Column(name = "risk_tier", length = 32)
    private String riskTier;

    @Column(nullable = false)
    private Instant requestedAt;

    private Instant decidedAt;

    private Instant expiresAt;

    /**
     * Provenance (V60): legacy tool-call gate vs. ACP permission ask. Defaults to
     * {@code LEGACY_GATE} so every pre-existing code path keeps its previous behavior; an ACP
     * ask additionally has a companion {@link AcpPermissionRequest} row keyed by this id.
     */
    @Builder.Default
    @Enumerated(EnumType.STRING)
    @Column(name = "source", nullable = false, length = 32)
    private ApprovalSource source = ApprovalSource.LEGACY_GATE;

    @PrePersist
    protected void onCreate() {
        if (id == null) id = UUID.randomUUID();
        if (requestedAt == null) requestedAt = Instant.now();
        if (status == null) status = ApprovalStatus.PENDING;
    }
}
