package io.aria.conductor.common.repository;

import io.aria.conductor.common.model.WorkflowArtifact;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface WorkflowArtifactRepository extends JpaRepository<WorkflowArtifact, String> {

    List<WorkflowArtifact> findByWorkflowRunIdOrderByCreatedAtAsc(String workflowRunId);

    List<WorkflowArtifact> findByNodeRunIdOrderByCreatedAtAsc(String nodeRunId);
}
