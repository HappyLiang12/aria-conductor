package io.aria.conductor.execution.workflow.engine;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.model.WorkflowDefinition;
import io.aria.conductor.common.model.WorkflowRun;
import io.aria.conductor.common.repository.WorkflowDefinitionRepository;
import io.aria.conductor.common.repository.WorkflowRunRepository;
import io.aria.conductor.execution.workflow.dsl.NodeKind;
import io.aria.conductor.execution.workflow.dsl.NodeSpec;
import io.aria.conductor.execution.workflow.dsl.WorkflowParseException;
import io.aria.conductor.execution.workflow.dsl.WorkflowSpec;
import io.aria.conductor.execution.workflow.dsl.WorkflowValidationException;
import io.aria.conductor.execution.workflow.dsl.WorkflowYamlParser;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * Lifecycle of declarative workflow definitions. A slug is versioned: every draft is
 * a new immutable YAML revision, publishing validates the document and archives the
 * previous ACTIVE revision, and a run keeps its own slug/version snapshot.
 */
@Service
public class WorkflowDefinitionService {

    private static final Set<String> ACTIVE_RUN_STATUSES = Set.of("RUNNING", "WAITING_DECISION");

    private final WorkflowDefinitionRepository repository;
    private final WorkflowYamlParser parser;
    private final ObjectMapper mapper;
    private final WorkflowRunRepository runRepository;
    private final AgentRepository agentRepository;

    @Autowired
    public WorkflowDefinitionService(WorkflowDefinitionRepository repository,
                                     WorkflowYamlParser parser,
                                     ObjectMapper mapper,
                                     WorkflowRunRepository runRepository,
                                     AgentRepository agentRepository) {
        this.repository = repository;
        this.parser = parser;
        this.mapper = mapper;
        this.runRepository = runRepository;
        this.agentRepository = agentRepository;
    }

    /** Backwards-compatible constructor for callers that never delete published revisions. */
    public WorkflowDefinitionService(WorkflowDefinitionRepository repository,
                                     WorkflowYamlParser parser,
                                     ObjectMapper mapper,
                                     WorkflowRunRepository runRepository) {
        this(repository, parser, mapper, runRepository, null);
    }

    /** Backwards-compatible constructor for tests without run or agent lookups. */
    public WorkflowDefinitionService(WorkflowDefinitionRepository repository,
                                     WorkflowYamlParser parser,
                                     ObjectMapper mapper) {
        this(repository, parser, mapper, null, null);
    }

    @Transactional
    public WorkflowDefinition createDraft(String slug, String name, String description,
                                          WorkflowDefinition.Category category, String yaml,
                                          WorkflowDefinition.CreatedBy createdBy) {
        requireText(slug, "workflow slug");
        requireText(name, "workflow name");
        if (category == null) {
            throw new IllegalArgumentException("workflow category is required");
        }
        WorkflowSpec spec = parser.parse(yaml);
        int nextVersion = nextVersion(slug);
        return repository.save(WorkflowDefinition.builder()
                .slug(slug.trim())
                .version(nextVersion)
                .status(WorkflowDefinition.Status.DRAFT)
                .name(name.trim())
                .description(description)
                .category(category)
                .inputsSchemaJson(inputsSchema(spec))
                .definitionYaml(yaml)
                .createdBy(createdBy == null ? WorkflowDefinition.CreatedBy.USER : createdBy)
                .build());
    }

    @Transactional
    public WorkflowDefinition updateDraft(String id, String name, String description,
                                          WorkflowDefinition.Category category, String yaml) {
        WorkflowDefinition definition = requireDraft(id);
        if (name != null && !name.isBlank()) {
            definition.setName(name.trim());
        }
        if (description != null) {
            definition.setDescription(description);
        }
        if (category != null) {
            definition.setCategory(category);
        }
        if (yaml != null) {
            WorkflowSpec spec = parser.parse(yaml);
            definition.setDefinitionYaml(yaml);
            definition.setInputsSchemaJson(inputsSchema(spec));
        }
        return repository.save(definition);
    }

    @Transactional
    public void deleteDraft(String id) {
        WorkflowDefinition definition = requireDraft(id);
        repository.delete(definition);
    }

    /**
     * Safe lifecycle delete. Runs always block deletion while active; an ARCHIVED revision
     * deletes without force when no active run remains, and an ACTIVE revision requires
     * {@code force=true} (archiving first is the safer path). Historical runs survive because
     * they carry their own slug/version snapshot.
     */
    @Transactional
    public void delete(String id, boolean force) {
        WorkflowDefinition definition = getById(id);
        if (runRepository != null) {
            List<WorkflowRun> runs = runRepository.findByDefinitionIdOrderByCreatedAtDesc(id);
            List<WorkflowRun> active = runs == null ? List.of() : runs.stream()
                    .filter(run -> run != null && ACTIVE_RUN_STATUSES.contains(run.getStatus()))
                    .toList();
            if (!active.isEmpty()) {
                String statuses = active.stream()
                        .map(WorkflowRun::getStatus)
                        .collect(Collectors.joining(", "));
                throw new IllegalStateException("workflow definition " + id + " has "
                        + active.size() + " active run(s) (" + statuses
                        + "); cancel or finish them before deleting");
            }
        }
        if (definition.getStatus() == WorkflowDefinition.Status.ACTIVE && !force) {
            throw new IllegalStateException("workflow definition " + id
                    + " is ACTIVE; archive it first or pass force=true to delete it");
        }
        repository.delete(definition);
    }

    @Transactional(readOnly = true)
    public ValidationResult validateDefinition(String id) {
        WorkflowDefinition definition = getById(id);
        return validateYaml(definition.getDefinitionYaml());
    }

    public ValidationResult validateYaml(String yaml) {
        try {
            WorkflowSpec spec = parser.parseAndValidate(yaml);
            List<String> agentErrors = validateAgentReferences(spec);
            if (!agentErrors.isEmpty()) {
                return new ValidationResult(false, agentErrors);
            }
            return new ValidationResult(true, List.of());
        } catch (WorkflowValidationException e) {
            return new ValidationResult(false, e.errors());
        } catch (WorkflowParseException e) {
            return new ValidationResult(false, List.of(e.getMessage()));
        }
    }

    private List<String> validateAgentReferences(WorkflowSpec spec) {
        if (agentRepository == null || spec == null || spec.nodes() == null) {
            return List.of();
        }
        List<NodeSpec> agentNodes = new ArrayList<>();
        for (NodeSpec node : spec.nodes()) {
            if (node == null || node.kind() != NodeKind.AGENT) {
                continue;
            }
            String ref = node.agent();
            if (ref == null || ref.isBlank() || ref.contains("{{")) {
                continue;
            }
            agentNodes.add(node);
        }
        if (agentNodes.isEmpty()) {
            return List.of();
        }
        List<Agent> availableAgents = agentRepository.findAll();
        if (availableAgents == null) {
            availableAgents = List.of();
        }
        List<String> errors = new ArrayList<>();
        for (NodeSpec node : agentNodes) {
            String ref = node.agent().trim();
            boolean known = availableAgents.stream()
                    .anyMatch(agent -> matchesAgent(agent, ref));
            if (!known) {
                String available = availableAgents.stream()
                        .filter(agent -> agent != null && agent.getName() != null
                                && !agent.getName().isBlank())
                        .map(Agent::getName)
                        .distinct()
                        .collect(Collectors.joining(", "));
                if (available.isEmpty()) {
                    available = "none";
                }
                errors.add("unknown agent '" + ref + "' in node '" + node.id()
                        + "'. Available agents: " + available);
            }
        }
        return errors;
    }

    private static boolean matchesAgent(Agent agent, String ref) {
        if (agent == null) {
            return false;
        }
        if (agent.getId() != null && agent.getId().toString().equalsIgnoreCase(ref)) {
            return true;
        }
        return agent.getName() != null && agent.getName().equalsIgnoreCase(ref);
    }

    @Transactional
    public WorkflowDefinition publish(String id) {
        return publishInternal(id, true);
    }

    /**
     * Publishes a built-in starter template. The YAML is still structurally validated,
     * but agent references are not checked so placeholders (inbox/dev/qa) can seed on
     * boot before those agents exist.
     */
    @Transactional
    public WorkflowDefinition publishStarterTemplate(String id) {
        return publishInternal(id, false);
    }

    private WorkflowDefinition publishInternal(String id, boolean validateAgents) {
        WorkflowDefinition definition = requireDraft(id);
        WorkflowSpec spec = parser.parseAndValidate(definition.getDefinitionYaml());
        if (validateAgents) {
            List<String> agentErrors = validateAgentReferences(spec);
            if (!agentErrors.isEmpty()) {
                throw new WorkflowValidationException(agentErrors);
            }
        }
        repository.findFirstBySlugAndStatusOrderByVersionDesc(
                        definition.getSlug(), WorkflowDefinition.Status.ACTIVE)
                .filter(active -> !active.getId().equals(definition.getId()))
                .ifPresent(active -> {
                    active.setStatus(WorkflowDefinition.Status.ARCHIVED);
                    repository.save(active);
                });
        definition.setStatus(WorkflowDefinition.Status.ACTIVE);
        return repository.save(definition);
    }

    @Transactional
    public WorkflowDefinition archive(String id) {
        WorkflowDefinition definition = getById(id);
        definition.setStatus(WorkflowDefinition.Status.ARCHIVED);
        return repository.save(definition);
    }

    @Transactional(readOnly = true)
    public WorkflowDefinition getById(String id) {
        return repository.findById(id)
                .orElseThrow(() -> new WorkflowNotFoundException("workflow definition", id));
    }

    @Transactional(readOnly = true)
    public List<WorkflowDefinition> listAll(String category, String status) {
        WorkflowDefinition.Category parsedCategory = parseCategory(category);
        WorkflowDefinition.Status parsedStatus = parseStatus(status);
        if (parsedCategory != null && parsedStatus != null) {
            return repository.findByCategoryAndStatusOrderByUpdatedAtDesc(parsedCategory, parsedStatus);
        }
        if (parsedCategory != null) {
            return repository.findByCategoryOrderByUpdatedAtDesc(parsedCategory);
        }
        if (parsedStatus != null) {
            return repository.findByStatusOrderByUpdatedAtDesc(parsedStatus);
        }
        return repository.findAllByOrderByUpdatedAtDesc();
    }

    /**
     * Resolves a run target: an id resolves directly; a slug resolves to its newest
     * ACTIVE revision (falling back to the newest revision when nothing is active yet,
     * so a local test can run an unpublished draft).
     */
    @Transactional(readOnly = true)
    public WorkflowDefinition resolveForRun(String definitionIdOrSlug) {
        if (definitionIdOrSlug == null || definitionIdOrSlug.isBlank()) {
            throw new IllegalArgumentException("definitionId or slug is required");
        }
        return repository.findById(definitionIdOrSlug)
                .or(() -> repository.findFirstBySlugAndStatusOrderByVersionDesc(
                        definitionIdOrSlug, WorkflowDefinition.Status.ACTIVE))
                .or(() -> repository.findBySlugOrderByVersionDesc(definitionIdOrSlug).stream()
                        .findFirst())
                .orElseThrow(() -> new WorkflowNotFoundException(
                        "workflow definition", definitionIdOrSlug));
    }

    @Transactional(readOnly = true)
    public WorkflowDefinition resolveBySlugForSubworkflow(String slug) {
        return repository.findFirstBySlugAndStatusOrderByVersionDesc(
                        slug, WorkflowDefinition.Status.ACTIVE)
                .or(() -> repository.findBySlugOrderByVersionDesc(slug).stream().findFirst())
                .orElseThrow(() -> new WorkflowNotFoundException("workflow definition", slug));
    }

    public WorkflowSpec parse(String yaml) {
        return parser.parseAndValidate(yaml);
    }

    private WorkflowDefinition requireDraft(String id) {
        WorkflowDefinition definition = getById(id);
        if (definition.getStatus() != WorkflowDefinition.Status.DRAFT) {
            throw new IllegalStateException("workflow definition " + id
                    + " is " + definition.getStatus() + "; only DRAFT revisions can be changed");
        }
        return definition;
    }

    private int nextVersion(String slug) {
        return repository.findBySlugOrderByVersionDesc(slug).stream()
                .findFirst()
                .map(definition -> definition.getVersion() + 1)
                .orElse(1);
    }

    private String inputsSchema(WorkflowSpec spec) {
        try {
            return mapper.writeValueAsString(spec.inputs() == null ? List.of() : spec.inputs());
        } catch (JsonProcessingException e) {
            return "[]";
        }
    }

    public static WorkflowDefinition.Category parseCategory(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            return WorkflowDefinition.Category.valueOf(value.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("unknown workflow category: " + value);
        }
    }

    public static WorkflowDefinition.Status parseStatus(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String trimmed = value.trim();
        if ("ALL".equalsIgnoreCase(trimmed)) {
            return null;
        }
        try {
            return WorkflowDefinition.Status.valueOf(trimmed.toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("unknown workflow status: " + value);
        }
    }

    public static WorkflowDefinition.CreatedBy parseCreatedBy(String value) {
        if (value == null || value.isBlank()) {
            return WorkflowDefinition.CreatedBy.USER;
        }
        try {
            return WorkflowDefinition.CreatedBy.valueOf(value.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            return WorkflowDefinition.CreatedBy.USER;
        }
    }

    private static void requireText(String value, String what) {
        if (value == null || value.isBlank()) {
            throw new IllegalArgumentException(what + " is required");
        }
    }

    public record ValidationResult(boolean valid, List<String> errors) {

        public ValidationResult {
            errors = errors == null ? List.of() : List.copyOf(new ArrayList<>(errors));
        }
    }
}
