package io.aria.conductor.dashboard.workflow;

import com.fasterxml.jackson.annotation.JsonAlias;
import io.aria.conductor.common.model.WorkflowArtifact;
import io.aria.conductor.common.model.WorkflowEvent;
import io.aria.conductor.common.model.WorkflowNodeRun;
import io.aria.conductor.common.model.WorkflowRun;
import io.aria.conductor.execution.workflow.engine.WorkflowExecutionService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/** Workflow run surface: start, inspect (nodes/artifacts/events), resume, replay, cancel. */
@RestController
@RequestMapping("/api/v1/workflows/runs")
public class WorkflowRunController {

    private final WorkflowExecutionService service;

    public WorkflowRunController(WorkflowExecutionService service) {
        this.service = service;
    }

    @GetMapping
    public ResponseEntity<List<WorkflowRun>> list(
            @RequestParam(required = false) String definitionId,
            @RequestParam(required = false) String status) {
        List<WorkflowRun> runs = service.listRuns();
        if (definitionId != null && !definitionId.isBlank()) {
            runs = runs.stream()
                    .filter(run -> definitionId.equals(run.getDefinitionId()))
                    .toList();
        }
        if (status != null && !status.isBlank()) {
            String wanted = status.trim().toUpperCase(java.util.Locale.ROOT);
            runs = runs.stream().filter(run -> wanted.equals(run.getStatus())).toList();
        }
        return ResponseEntity.ok(runs);
    }

    @PostMapping
    public ResponseEntity<WorkflowRun> start(@RequestBody StartRunRequest request) {
        String target = request.definitionId() != null && !request.definitionId().isBlank()
                ? request.definitionId() : request.slug();
        if (target == null || target.isBlank()) {
            throw new IllegalArgumentException("definitionId or slug is required");
        }
        WorkflowRun run = service.startRun(target, request.inputs(), request.triggeredBy(),
                request.title());
        return ResponseEntity.status(HttpStatus.CREATED).body(run);
    }

    @GetMapping("/{id}")
    public ResponseEntity<WorkflowRunDetail> get(@PathVariable String id) {
        WorkflowRun run = service.getRun(id);
        return ResponseEntity.ok(new WorkflowRunDetail(
                run,
                service.nodeRuns(id),
                service.artifacts(id),
                service.events(id),
                service.failureBrief(id)));
    }

    @PostMapping("/{id}/resume")
    public ResponseEntity<WorkflowRun> resume(@PathVariable String id,
                                              @RequestBody ResumeRequest request) {
        if (request.nodeId() == null || request.nodeId().isBlank()) {
            throw new IllegalArgumentException("nodeId is required to resume a workflow run");
        }
        return ResponseEntity.ok(service.resumeFromNode(id, request.nodeId()));
    }

    @PostMapping("/{id}/replay")
    public ResponseEntity<WorkflowRun> replay(@PathVariable String id,
                                              @RequestBody ReplayRequest request) {
        if (request.fromNodeId() == null || request.fromNodeId().isBlank()) {
            throw new IllegalArgumentException("fromNodeId is required to replay a workflow run");
        }
        return ResponseEntity.status(HttpStatus.CREATED)
                .body(service.replayFromStage(id, request.fromNodeId(), request.inputs()));
    }

    @PostMapping("/{id}/cancel")
    public ResponseEntity<WorkflowRun> cancel(@PathVariable String id) {
        return ResponseEntity.ok(service.cancelRun(id));
    }

    public record StartRunRequest(
            String definitionId,
            String slug,
            Map<String, Object> inputs,
            String triggeredBy,
            String title) {
    }

    public record ResumeRequest(String nodeId) {
    }

    public record ReplayRequest(@JsonAlias("nodeId") String fromNodeId,
                                Map<String, Object> inputs) {
    }

    public record WorkflowRunDetail(WorkflowRun run,
                                    List<WorkflowNodeRun> nodeRuns,
                                    List<WorkflowArtifact> artifacts,
                                    List<WorkflowEvent> events,
                                    Map<String, Object> failureBrief) {
    }
}
