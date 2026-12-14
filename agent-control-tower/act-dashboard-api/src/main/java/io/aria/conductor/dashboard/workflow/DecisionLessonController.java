package io.aria.conductor.dashboard.workflow;

import io.aria.conductor.common.model.DecisionLesson;
import io.aria.conductor.common.repository.DecisionLessonRepository;
import io.aria.conductor.execution.workflow.engine.WorkflowNotFoundException;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.util.List;

/** Decision lessons: operator decisions promoted into reusable rules. */
@RestController
@RequestMapping("/api/v1/lessons")
public class DecisionLessonController {

    private final DecisionLessonRepository repository;

    public DecisionLessonController(DecisionLessonRepository repository) {
        this.repository = repository;
    }

    @GetMapping
    public ResponseEntity<List<DecisionLesson>> list(
            @RequestParam(required = false) String domain,
            @RequestParam(required = false) String status) {
        String normalizedStatus = status == null || status.isBlank()
                ? null : status.trim().toUpperCase(java.util.Locale.ROOT);
        String normalizedDomain = domain == null || domain.isBlank() ? null : domain.trim();
        List<DecisionLesson> lessons;
        if (normalizedDomain != null && normalizedStatus != null) {
            lessons = repository.findByDomainAndStatusOrderByHitCountDesc(
                    normalizedDomain, normalizedStatus);
        } else if (normalizedDomain != null) {
            lessons = repository.findByDomainOrderByHitCountDesc(normalizedDomain);
        } else if (normalizedStatus != null) {
            lessons = repository.findByStatusOrderByHitCountDesc(normalizedStatus);
        } else {
            lessons = repository.findAllByOrderByHitCountDesc();
        }
        return ResponseEntity.ok(lessons);
    }

    @PostMapping("/{id}/verify")
    public ResponseEntity<DecisionLesson> verify(@PathVariable String id) {
        return ResponseEntity.ok(settle(id, "VERIFIED"));
    }

    @PostMapping("/{id}/dismiss")
    public ResponseEntity<DecisionLesson> dismiss(@PathVariable String id) {
        return ResponseEntity.ok(settle(id, "DISMISSED"));
    }

    private DecisionLesson settle(String id, String status) {
        DecisionLesson lesson = repository.findById(id)
                .orElseThrow(() -> new WorkflowNotFoundException("decision lesson", id));
        lesson.setStatus(status);
        lesson.setUpdatedAt(Instant.now());
        return repository.save(lesson);
    }
}
