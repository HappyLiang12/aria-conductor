package io.aria.conductor.common.repository;

import io.aria.conductor.common.model.WorkflowRun;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface WorkflowRunRepository extends JpaRepository<WorkflowRun, String> {

    List<WorkflowRun> findAllByOrderByCreatedAtDesc();

    List<WorkflowRun> findByDefinitionIdOrderByCreatedAtDesc(String definitionId);

    List<WorkflowRun> findByStatusOrderByCreatedAtDesc(String status);

    List<WorkflowRun> findByParentRunIdOrderByCreatedAtAsc(String parentRunId);
}
