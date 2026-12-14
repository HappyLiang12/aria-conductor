package io.aria.conductor.common.repository;

import io.aria.conductor.common.model.WorkflowDefinition;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface WorkflowDefinitionRepository extends JpaRepository<WorkflowDefinition, String> {

    Optional<WorkflowDefinition> findBySlugAndVersion(String slug, int version);

    List<WorkflowDefinition> findBySlugOrderByVersionDesc(String slug);

    Optional<WorkflowDefinition> findFirstBySlugAndStatusOrderByVersionDesc(
            String slug, WorkflowDefinition.Status status);

    List<WorkflowDefinition> findAllByOrderByUpdatedAtDesc();

    List<WorkflowDefinition> findByStatusOrderByUpdatedAtDesc(WorkflowDefinition.Status status);

    List<WorkflowDefinition> findByCategoryOrderByUpdatedAtDesc(WorkflowDefinition.Category category);

    List<WorkflowDefinition> findByCategoryAndStatusOrderByUpdatedAtDesc(
            WorkflowDefinition.Category category, WorkflowDefinition.Status status);

    boolean existsBySlugAndVersion(String slug, int version);
}
