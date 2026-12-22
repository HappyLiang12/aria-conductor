package io.aria.conductor.agent.dto;

import io.aria.conductor.common.model.ApprovalMode;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.UUID;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class CreateRunRequest {

    @NotNull(message = "Agent ID is required")
    private UUID agentId;

    @NotBlank(message = "Prompt seed is required")
    private String promptSeed;

    @Builder.Default
    private int maxIterations = 50;

    /**
     * Suppresses the RunKanbanAutoCreator auto-card for runs whose creating
     * flow manages kanban linkage itself (kanban orchestrator pickup).
     */
    @Builder.Default
    private boolean suppressAutoCard = false;

    /**
     * The dispatching turn's run id when this run is a child dispatched by the
     * Aria run tool. Null for every non-dispatched run. Never a conversationId:
     * dispatched children must not enter the conversation timeline/context.
     */
    private UUID dispatchedByRunId;

    /**
     * The approval authority this run executes with. Null means
     * {@link ApprovalMode#ASK}. A run dispatched by another run inherits its
     * parent's mode; declaring a different one here is a bad request.
     */
    private ApprovalMode approvalMode;

    /** Optional per-run Orca routing overrides supplied by a workflow AGENT node. */
    private String orcaAgentId;

    private String orcaModelId;

    private String orcaEffort;

    private String worktreeSelector;
}
