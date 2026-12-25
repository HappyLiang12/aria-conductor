package io.aria.conductor.execution.workflow.engine;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.common.model.WorkflowDefinition;
import io.aria.conductor.common.model.WorkflowRun;
import io.aria.conductor.common.repository.WorkflowDefinitionRepository;
import io.aria.conductor.common.repository.WorkflowRunRepository;
import io.aria.conductor.execution.workflow.dsl.WorkflowValidationException;
import io.aria.conductor.execution.workflow.dsl.WorkflowYamlParser;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class WorkflowDefinitionServiceTest {

    private WorkflowDefinitionRepository repository;
    private WorkflowRunRepository runRepository;
    private WorkflowDefinitionService service;
    private final Map<String, WorkflowDefinition> stored = new LinkedHashMap<>();

    @BeforeEach
    void setUp() {
        repository = mock(WorkflowDefinitionRepository.class);
        when(repository.save(any())).thenAnswer(invocation -> {
            WorkflowDefinition definition = invocation.getArgument(0);
            if (definition.getId() == null) {
                definition.setId(UUID.randomUUID().toString());
            }
            stored.put(definition.getId(), definition);
            return definition;
        });
        when(repository.findById(anyString())).thenAnswer(invocation ->
                Optional.ofNullable(stored.get(invocation.getArgument(0))));
        when(repository.findBySlugOrderByVersionDesc(anyString())).thenAnswer(invocation ->
                stored.values().stream()
                        .filter(definition -> definition.getSlug().equals(invocation.getArgument(0)))
                        .sorted((a, b) -> Integer.compare(b.getVersion(), a.getVersion()))
                        .toList());
        when(repository.findFirstBySlugAndStatusOrderByVersionDesc(anyString(), any()))
                .thenAnswer(invocation -> stored.values().stream()
                        .filter(definition -> definition.getSlug().equals(invocation.getArgument(0)))
                        .filter(definition -> definition.getStatus() == invocation.getArgument(1))
                        .max((a, b) -> Integer.compare(a.getVersion(), b.getVersion())));
        when(repository.findAllByOrderByUpdatedAtDesc()).thenAnswer(invocation ->
                List.copyOf(stored.values()));
        when(repository.findByStatusOrderByUpdatedAtDesc(any())).thenAnswer(invocation ->
                stored.values().stream()
                        .filter(definition -> definition.getStatus() == invocation.getArgument(0))
                        .toList());
        when(repository.findByCategoryOrderByUpdatedAtDesc(any())).thenAnswer(invocation ->
                stored.values().stream()
                        .filter(definition -> definition.getCategory() == invocation.getArgument(0))
                        .toList());
        when(repository.findByCategoryAndStatusOrderByUpdatedAtDesc(any(), any()))
                .thenAnswer(invocation -> stored.values().stream()
                        .filter(definition -> definition.getCategory() == invocation.getArgument(0))
                        .filter(definition -> definition.getStatus() == invocation.getArgument(1))
                        .toList());
        org.mockito.Mockito.doAnswer(invocation -> {
            WorkflowDefinition definition = invocation.getArgument(0);
            stored.remove(definition.getId());
            return null;
        }).when(repository).delete(any());
        runRepository = mock(WorkflowRunRepository.class);
        when(runRepository.findByDefinitionIdOrderByCreatedAtDesc(anyString()))
                .thenReturn(List.of());
        service = new WorkflowDefinitionService(repository, new WorkflowYamlParser(),
                new ObjectMapper(), runRepository);
    }

    @Test
    void createDraftAutoIncrementsTheVersionAndCapturesTheInputSchema() {
        WorkflowDefinition first = service.createDraft("quote", "Quote", "desc",
                WorkflowDefinition.Category.PA, yaml("quote"), WorkflowDefinition.CreatedBy.ARIA);
        WorkflowDefinition second = service.createDraft("quote", "Quote v2", "desc",
                WorkflowDefinition.Category.PA, yaml("quote"), null);

        assertThat(first.getVersion()).isEqualTo(1);
        assertThat(first.getStatus()).isEqualTo(WorkflowDefinition.Status.DRAFT);
        assertThat(first.getCreatedBy()).isEqualTo(WorkflowDefinition.CreatedBy.ARIA);
        assertThat(first.getInputsSchemaJson()).contains("customer");
        assertThat(second.getVersion()).isEqualTo(2);
        assertThat(second.getCreatedBy()).isEqualTo(WorkflowDefinition.CreatedBy.USER);
    }

    @Test
    void updateDraftOnlyAppliesWhileDraft() {
        WorkflowDefinition draft = service.createDraft("quote", "Quote", null,
                WorkflowDefinition.Category.CUSTOM, yaml("quote"), null);
        WorkflowDefinition updated = service.updateDraft(draft.getId(), "Renamed", "new desc",
                WorkflowDefinition.Category.DEV, yaml("renamed"));
        assertThat(updated.getName()).isEqualTo("Renamed");
        assertThat(updated.getCategory()).isEqualTo(WorkflowDefinition.Category.DEV);

        WorkflowDefinition published = service.publish(draft.getId());
        assertThatThrownBy(() -> service.updateDraft(published.getId(), "Nope", null, null, null))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("only DRAFT");
    }

    @Test
    void publishRejectsInvalidYamlAndArchivesThePreviousActiveRevision() {
        WorkflowDefinition v1 = service.createDraft("quote", "Quote", null,
                WorkflowDefinition.Category.CUSTOM, yaml("quote"), null);
        service.publish(v1.getId());
        WorkflowDefinition v2 = service.createDraft("quote", "Quote", null,
                WorkflowDefinition.Category.CUSTOM, yaml("quote"), null);
        service.publish(v2.getId());

        assertThat(v1.getStatus()).isEqualTo(WorkflowDefinition.Status.ARCHIVED);
        assertThat(v2.getStatus()).isEqualTo(WorkflowDefinition.Status.ACTIVE);

        WorkflowDefinition broken = service.createDraft("broken", "Broken", null,
                WorkflowDefinition.Category.CUSTOM, "slug: broken\nname: Broken\ncategory: CUSTOM\n"
                        + "entry: a\nnodes:\n  - id: a\n    kind: AGENT\n    agent: worker\n"
                        + "    next: nowhere\n", null);
        assertThatThrownBy(() -> service.publish(broken.getId()))
                .isInstanceOf(WorkflowValidationException.class);
        assertThat(broken.getStatus()).isEqualTo(WorkflowDefinition.Status.DRAFT);
    }

    @Test
    void validateYamlReportsAllStructuralErrors() {
        var result = service.validateYaml("""
                slug: x
                name: X
                category: CUSTOM
                entry: a
                nodes:
                  - id: a
                    kind: AGENT
                    agent: worker
                    next: missing
                """);

        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(error -> error.contains("missing"));
    }

    @Test
    void archiveAndDeleteDraft() {
        WorkflowDefinition definition = service.createDraft("tmp", "Tmp", null,
                WorkflowDefinition.Category.CUSTOM, yaml("tmp"), null);
        assertThat(service.archive(definition.getId()).getStatus())
                .isEqualTo(WorkflowDefinition.Status.ARCHIVED);
        assertThatThrownBy(() -> service.deleteDraft(definition.getId()))
                .isInstanceOf(IllegalStateException.class);

        WorkflowDefinition draft = service.createDraft("tmp2", "Tmp2", null,
                WorkflowDefinition.Category.CUSTOM, yaml("tmp2"), null);
        service.deleteDraft(draft.getId());
        assertThat(stored).doesNotContainKey(draft.getId());
    }

    @Test
    void deleteAllowsArchivedWithoutForceAndActiveOnlyWithForce() {
        WorkflowDefinition active = service.createDraft("safe", "Safe", null,
                WorkflowDefinition.Category.CUSTOM, yaml("safe"), null);
        service.publish(active.getId());

        assertThatThrownBy(() -> service.delete(active.getId(), false))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("ACTIVE")
                .hasMessageContaining("force=true");

        service.delete(active.getId(), true);
        assertThat(stored).doesNotContainKey(active.getId());

        WorkflowDefinition archived = service.createDraft("safe2", "Safe2", null,
                WorkflowDefinition.Category.CUSTOM, yaml("safe2"), null);
        service.archive(archived.getId());
        service.delete(archived.getId(), false);
        assertThat(stored).doesNotContainKey(archived.getId());
    }

    @Test
    void deleteRefusesWhileActiveRunsExistEvenWithForce() {
        WorkflowDefinition active = service.createDraft("busy", "Busy", null,
                WorkflowDefinition.Category.CUSTOM, yaml("busy"), null);
        service.publish(active.getId());
        when(runRepository.findByDefinitionIdOrderByCreatedAtDesc(active.getId()))
                .thenReturn(List.of(
                        WorkflowRun.builder().id("run-1").definitionId(active.getId()).status("RUNNING").build()));
        service.archive(active.getId());

        assertThatThrownBy(() -> service.delete(active.getId(), true))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("active run")
                .hasMessageContaining("RUNNING");
        assertThat(stored).containsKey(active.getId());

        when(runRepository.findByDefinitionIdOrderByCreatedAtDesc(active.getId()))
                .thenReturn(List.of(
                        WorkflowRun.builder().id("run-1").definitionId(active.getId()).status("WAITING_DECISION").build()));
        assertThatThrownBy(() -> service.delete(active.getId(), false))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("WAITING_DECISION");

        when(runRepository.findByDefinitionIdOrderByCreatedAtDesc(active.getId()))
                .thenReturn(List.of(
                        WorkflowRun.builder().id("run-1").definitionId(active.getId()).status("COMPLETED").build()));
        service.delete(active.getId(), false);
        assertThat(stored).doesNotContainKey(active.getId());
    }

    @Test
    void listAllFiltersByCategoryAndStatus() {
        WorkflowDefinition pa = service.createDraft("pa", "PA", null,
                WorkflowDefinition.Category.PA, yaml("pa"), null);
        service.createDraft("dev", "Dev", null,
                WorkflowDefinition.Category.DEV, yaml("dev"), null);
        service.publish(pa.getId());

        assertThat(service.listAll("PA", "ACTIVE")).hasSize(1);
        assertThat(service.listAll(null, "ALL")).hasSize(2);
        assertThat(service.listAll(null, "all")).hasSize(2);
        assertThat(service.listAll(null, null)).hasSize(2);
        assertThatThrownBy(() -> service.listAll("NOPE", null))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void publishRejectsAnUnknownAgentReferenceNamingTheAgent() {
        AgentRepository agents = mock(AgentRepository.class);
        when(agents.findAll()).thenReturn(List.of(agent(UUID.randomUUID(), "worker")));
        WorkflowDefinitionService withAgents = serviceWithAgents(agents);
        WorkflowDefinition draft = withAgents.createDraft("agent-publish", "Agent Publish", null,
                WorkflowDefinition.Category.CUSTOM, agentYaml("ghost"), null);

        assertThatThrownBy(() -> withAgents.publish(draft.getId()))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("ghost")
                .hasMessageContaining("worker");
        assertThat(draft.getStatus()).isEqualTo(WorkflowDefinition.Status.DRAFT);
    }

    @Test
    void publishSucceedsWithAKnownAgentReference() {
        AgentRepository agents = mock(AgentRepository.class);
        when(agents.findAll()).thenReturn(List.of(agent(UUID.randomUUID(), "worker")));
        WorkflowDefinitionService withAgents = serviceWithAgents(agents);
        WorkflowDefinition draft = withAgents.createDraft("agent-publish-ok", "Agent Publish OK", null,
                WorkflowDefinition.Category.CUSTOM, agentYaml("worker"), null);

        WorkflowDefinition published = withAgents.publish(draft.getId());

        assertThat(published.getStatus()).isEqualTo(WorkflowDefinition.Status.ACTIVE);
    }

    @Test
    void publishStarterTemplateAcceptsUnknownPlaceholderAgentsWhilePublishStillRejects() {
        AgentRepository agents = mock(AgentRepository.class);
        when(agents.findAll()).thenReturn(List.of());
        WorkflowDefinitionService withAgents = serviceWithAgents(agents);

        WorkflowDefinition starter = withAgents.createDraft("starter-placeholder", "Starter", null,
                WorkflowDefinition.Category.CUSTOM, agentYaml("inbox"), null);
        WorkflowDefinition strict = withAgents.createDraft("strict-placeholder", "Strict", null,
                WorkflowDefinition.Category.CUSTOM, agentYaml("inbox"), null);

        WorkflowDefinition published = withAgents.publishStarterTemplate(starter.getId());
        assertThat(published.getStatus()).isEqualTo(WorkflowDefinition.Status.ACTIVE);

        assertThatThrownBy(() -> withAgents.publish(strict.getId()))
                .isInstanceOf(WorkflowValidationException.class)
                .hasMessageContaining("inbox");
        assertThat(strict.getStatus()).isEqualTo(WorkflowDefinition.Status.DRAFT);
    }

    @Test
    void validateYamlAcceptsAKnownAgentByName() {
        AgentRepository agents = mock(AgentRepository.class);
        when(agents.findAll()).thenReturn(List.of(agent(UUID.randomUUID(), "Worker")));
        WorkflowDefinitionService withAgents = serviceWithAgents(agents);

        var result = withAgents.validateYaml(agentYaml("worker"));

        assertThat(result.valid()).isTrue();
        assertThat(result.errors()).isEmpty();
    }

    @Test
    void validateYamlAcceptsAKnownAgentByUuidString() {
        UUID agentId = UUID.randomUUID();
        AgentRepository agents = mock(AgentRepository.class);
        when(agents.findAll()).thenReturn(List.of(agent(agentId, "worker")));
        WorkflowDefinitionService withAgents = serviceWithAgents(agents);

        var result = withAgents.validateYaml(agentYaml(agentId.toString()));

        assertThat(result.valid()).isTrue();
        assertThat(result.errors()).isEmpty();
    }

    @Test
    void validateYamlSkipsTemplateAgentExpressions() {
        AgentRepository agents = mock(AgentRepository.class);
        WorkflowDefinitionService withAgents = serviceWithAgents(agents);

        var result = withAgents.validateYaml(agentYaml("\"{{inputs.agent}}\""));

        assertThat(result.valid()).isTrue();
        assertThat(result.errors()).isEmpty();
        verify(agents, never()).findAll();
    }

    @Test
    void validateYamlRejectsUnknownAgentsAndListsAvailableNames() {
        AgentRepository agents = mock(AgentRepository.class);
        when(agents.findAll()).thenReturn(List.of(
                agent(UUID.randomUUID(), "worker"),
                agent(UUID.randomUUID(), "qa")));
        WorkflowDefinitionService withAgents = serviceWithAgents(agents);

        var result = withAgents.validateYaml(agentYaml("ghost"));

        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).hasSize(1);
        assertThat(result.errors().get(0)).contains("ghost")
                .contains("worker")
                .contains("qa");
    }

    @Test
    void validateYamlReportsNoneWhenNoAgentsAreAvailable() {
        AgentRepository agents = mock(AgentRepository.class);
        when(agents.findAll()).thenReturn(List.of());
        WorkflowDefinitionService withAgents = serviceWithAgents(agents);

        var result = withAgents.validateYaml(agentYaml("ghost"));

        assertThat(result.valid()).isFalse();
        assertThat(result.errors().get(0)).contains("ghost").contains("none");
    }

    @Test
    void validateYamlStillPassesWithTheBackwardCompatibleConstructor() {
        var result = service.validateYaml(agentYaml("ghost"));

        assertThat(result.valid()).isTrue();
        assertThat(result.errors()).isEmpty();
    }

    private WorkflowDefinitionService serviceWithAgents(AgentRepository agents) {
        return new WorkflowDefinitionService(repository, new WorkflowYamlParser(),
                new ObjectMapper(), runRepository, agents);
    }

    private static Agent agent(UUID id, String name) {
        return Agent.builder()
                .id(id)
                .name(name)
                .healthStatus(HealthStatus.HEALTHY)
                .build();
    }

    private static String agentYaml(String agentRef) {
        return """
                slug: agent-check
                name: Agent Check
                category: CUSTOM
                entry: a
                nodes:
                  - id: a
                    kind: AGENT
                    agent: %s
                    next: END
                """.formatted(agentRef);
    }

    private static String yaml(String slug) {
        return """
                slug: %s
                name: Workflow
                category: CUSTOM
                entry: a
                inputs:
                  - name: customer
                    type: STRING
                    required: true
                nodes:
                  - id: a
                    kind: AGENT
                    agent: worker
                    next: END
                """.formatted(slug);
    }
}
