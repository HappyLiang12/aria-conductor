package io.aria.conductor.common.repository;

import io.aria.conductor.common.model.WorkflowEvent;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface WorkflowEventRepository extends JpaRepository<WorkflowEvent, String> {

    List<WorkflowEvent> findByWorkflowRunIdOrderByCreatedAtAsc(String workflowRunId);
}
