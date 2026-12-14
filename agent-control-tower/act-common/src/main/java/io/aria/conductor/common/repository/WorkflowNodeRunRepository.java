package io.aria.conductor.common.repository;

import io.aria.conductor.common.model.WorkflowNodeRun;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface WorkflowNodeRunRepository extends JpaRepository<WorkflowNodeRun, String> {

    List<WorkflowNodeRun> findByWorkflowRunIdOrderByCreatedAtAsc(String workflowRunId);

    List<WorkflowNodeRun> findByWorkflowRunIdAndStatus(String workflowRunId, String status);

    List<WorkflowNodeRun> findByWorkflowRunIdAndNodeIdOrderByAttemptAsc(String workflowRunId, String nodeId);

    Optional<WorkflowNodeRun> findFirstByWorkflowRunIdAndNodeIdOrderByAttemptDesc(
            String workflowRunId, String nodeId);

    Optional<WorkflowNodeRun> findFirstByAgentRunId(String agentRunId);

    Optional<WorkflowNodeRun> findFirstByApprovalId(String approvalId);
}
