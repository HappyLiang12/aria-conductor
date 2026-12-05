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
     * recorded value unchanged. A dispatched child run inherits its parent mode, so
     * a card with a linked run refuses a different value with HTTP 409
     * {@code APPROVAL_MODE_LOCKED} — echoing the recorded value is a no-op, and
     * every other field stays editable.
     */
    private ApprovalMode approvalMode;
}
