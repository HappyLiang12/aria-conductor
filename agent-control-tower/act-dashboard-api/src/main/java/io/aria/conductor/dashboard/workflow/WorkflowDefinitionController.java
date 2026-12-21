package io.aria.conductor.dashboard.workflow;

import com.fasterxml.jackson.annotation.JsonAlias;
import io.aria.conductor.common.model.WorkflowDefinition;
import io.aria.conductor.execution.workflow.engine.WorkflowDefinitionService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/** Declarative workflow definition lifecycle (draft -> publish -> archive). */
@RestController
@RequestMapping("/api/v1/workflows/definitions")
public class WorkflowDefinitionController {

    private final WorkflowDefinitionService service;

    public WorkflowDefinitionController(WorkflowDefinitionService service) {
        this.service = service;
    }

    @GetMapping
    public ResponseEntity<List<WorkflowDefinition>> list(
            @RequestParam(required = false) String category,
            @RequestParam(required = false) String status) {
        return ResponseEntity.ok(service.listAll(category, status));
    }

    @PostMapping
    public ResponseEntity<WorkflowDefinition> create(@RequestBody CreateWorkflowRequest request) {
        WorkflowDefinition created = service.createDraft(
                request.slug(), request.name(), request.description(),
                WorkflowDefinitionService.parseCategory(request.category()),
                request.yaml(),
                WorkflowDefinitionService.parseCreatedBy(request.createdBy()));
        return ResponseEntity.status(HttpStatus.CREATED).body(created);
    }

    @GetMapping("/{id}")
    public ResponseEntity<WorkflowDefinition> get(@PathVariable String id) {
        return ResponseEntity.ok(service.getById(id));
    }

    @PutMapping("/{id}")
    public ResponseEntity<WorkflowDefinition> update(@PathVariable String id,
                                                     @RequestBody UpdateWorkflowRequest request) {
        return ResponseEntity.ok(service.updateDraft(id, request.name(), request.description(),
                WorkflowDefinitionService.parseCategory(request.category()), request.yaml()));
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Void> delete(@PathVariable String id,
                                       @RequestParam(defaultValue = "false") boolean force) {
        service.delete(id, force);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/{id}/validate")
    public ResponseEntity<WorkflowDefinitionService.ValidationResult> validate(@PathVariable String id) {
        return ResponseEntity.ok(service.validateDefinition(id));
    }

    @PostMapping("/validate-yaml")
    public ResponseEntity<WorkflowDefinitionService.ValidationResult> validateYaml(
            @RequestBody ValidateYamlRequest request) {
        return ResponseEntity.ok(service.validateYaml(request.yaml()));
    }

    @PostMapping("/{id}/publish")
    public ResponseEntity<WorkflowDefinition> publish(@PathVariable String id) {
        return ResponseEntity.ok(service.publish(id));
    }

    @PostMapping("/{id}/archive")
    public ResponseEntity<WorkflowDefinition> archive(@PathVariable String id) {
        return ResponseEntity.ok(service.archive(id));
    }

    public record CreateWorkflowRequest(
            String slug,
            String name,
            String description,
            String category,
            @JsonAlias("definitionYaml") String yaml,
            String createdBy) {
    }

    public record UpdateWorkflowRequest(
            String name,
            String description,
            String category,
            @JsonAlias("definitionYaml") String yaml) {
    }

    public record ValidateYamlRequest(
            @JsonAlias("definitionYaml") String yaml) {
    }
}
