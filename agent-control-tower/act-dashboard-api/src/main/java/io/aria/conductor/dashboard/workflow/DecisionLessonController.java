package io.aria.conductor.dashboard.workflow;

import io.aria.conductor.common.model.DecisionLesson;
import io.aria.conductor.execution.workflow.engine.DecisionLessonService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/** Decision lessons: operator decisions promoted into reusable rules. */
@RestController
@RequestMapping("/api/v1/lessons")
public class DecisionLessonController {

    private final DecisionLessonService service;

    public DecisionLessonController(DecisionLessonService service) {
        this.service = service;
    }

    @GetMapping
    public ResponseEntity<List<DecisionLesson>> list(
            @RequestParam(required = false) String domain,
            @RequestParam(required = false) String status) {
        return ResponseEntity.ok(service.list(domain, status));
    }

    /** Verifies the lesson and promotes it into governed memory. */
    @PostMapping("/{id}/verify")
    public ResponseEntity<DecisionLesson> verify(@PathVariable String id) {
        return ResponseEntity.ok(service.verify(id));
    }

    @PostMapping("/{id}/dismiss")
    public ResponseEntity<DecisionLesson> dismiss(@PathVariable String id) {
        return ResponseEntity.ok(service.dismiss(id));
    }
}
