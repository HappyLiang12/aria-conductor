package io.aria.conductor.execution.kanban;

import io.aria.conductor.common.model.ApprovalMode;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class UpdateKanbanItemRequest {

    private String title;

    private String description;

    private KanbanPriority priority;

    private String assignee;

    private String labels;

    /**
     * Approval authority the card grants to the run it dispatches; null leaves the
     * recorded value unchanged. A dispatched child run inherits its parent mode,
     * so a card with a linked live run cannot change it for that run.
     */
    private ApprovalMode approvalMode;
}
