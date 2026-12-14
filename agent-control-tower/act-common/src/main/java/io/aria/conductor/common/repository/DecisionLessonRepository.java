package io.aria.conductor.common.repository;

import io.aria.conductor.common.model.DecisionLesson;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface DecisionLessonRepository extends JpaRepository<DecisionLesson, String> {

    List<DecisionLesson> findAllByOrderByHitCountDesc();

    List<DecisionLesson> findByDomainOrderByHitCountDesc(String domain);

    List<DecisionLesson> findByStatusOrderByHitCountDesc(String status);

    List<DecisionLesson> findByDomainAndStatusOrderByHitCountDesc(String domain, String status);

    List<DecisionLesson> findByWorkflowRunIdOrderByCreatedAtAsc(String workflowRunId);
}
