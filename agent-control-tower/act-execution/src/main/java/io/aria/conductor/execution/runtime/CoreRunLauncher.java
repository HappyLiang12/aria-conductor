package io.aria.conductor.execution.runtime;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunExecutionBinding;
import io.aria.conductor.common.runtime.AgentExecutionPolicy;
import io.aria.conductor.common.runtime.AgentExecutionSettings;
import io.aria.conductor.common.runtime.CoreIds;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.common.runtime.WorkspaceKind;
import io.aria.conductor.execution.repository.RunExecutionBindingRepository;
import lombok.extern.slf4j.Slf4j;

import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Objects;
import java.util.UUID;

/**
 * The production cutover path of one run (Task 18): resolve the agent's frozen
 * core/mode/workspace selection through the shared admission policy, freeze the
 * run's immutable execution binding (once -- an existing row is the run's own
 * record and is never re-resolved from the agent's mutable settings), and hand
 * the attempt to the run coordinator.
 *
 * <p>The only supported production core is {@code orca}; legacy persisted core
 * ids ({@code opencode}, {@code qoder}) normalize to {@code orca} on read and
 * admission. An unknown core is refused instead of being substituted, and the
 * Orca core carries no platform credential reference.
 */
@Slf4j
public class CoreRunLauncher {

    private final AgentExecutionPolicy policy;
    private final CoreAdapters adapters;
    private final CoreExecutionService coordinator;
    private final RunExecutionBindingRepository bindings;
    private final TaskDeadlineProperties deadlines;
    private final Clock clock;
    private final ObjectMapper mapper = new ObjectMapper();

    public CoreRunLauncher(AgentExecutionPolicy policy, CoreAdapters adapters,
            CoreExecutionService coordinator, RunExecutionBindingRepository bindings,
            TaskDeadlineProperties deadlines, Clock clock) {
        this.policy = Objects.requireNonNull(policy, "policy");
        this.adapters = Objects.requireNonNull(adapters, "adapters");
        this.coordinator = Objects.requireNonNull(coordinator, "coordinator");
        this.bindings = Objects.requireNonNull(bindings, "bindings");
        this.deadlines = Objects.requireNonNull(deadlines, "deadlines");
        this.clock = Objects.requireNonNull(clock, "clock");
    }

    /** The normalized selection of the agent, before freezing. */
    public AgentExecutionSettings resolveSettings(Agent agent) {
        return policy.normalize(new AgentExecutionSettings(agent.getAdkProvider(),
                agent.getExecutionMode(), agent.getWorkspaceMode(), agent.getWorkspacePath(),
                agent.getWorkspaceBaseRef()));
    }

    /**
     * Whether the run is owned by the production core path.
     *
     * <p>Ownership is decided by the selected core alone, never by the whole
     * selection: a core in the production catalog is owned even when the rest of
     * the selection is invalid, because such a run must fail with the admission
     * refusal ({@link #execute} surfaces the exact message) and must never
     * execute through the pre-cutover provider path. Only a core outside the
     * catalog (unknown or removed) is not owned; the caller refuses it through
     * the provider registry's explicit no-fallback failure.
     *
     * <p>An agent that stores no core is owned as well: admission applies the
     * documented default core, which the cutover wiring registers.
     */
    public boolean owns(Agent agent) {
        if (agent == null) {
            return false;
        }
        String coreId = CoreIds.canonical(agent.getAdkProvider());
        return adapters.supports(coreId);
    }

    /**
     * Executes one run-owned attempt through the coordinator.
     *
     * <p>The binding is frozen on the first attempt and reused on a re-attempt
     * (a resume): the frozen row is the authority, so its settings, deadline and
     * configuration revision are the ones the coordinator re-validates.
     */
    public CoreResult execute(Run run, Agent agent, CoreTask task) {
        Objects.requireNonNull(task, "task");
        RunExecutionBinding binding = bindings.findById(run.getId()).orElse(null);
        AgentExecutionSettings settings;
        String coreId;
        io.aria.conductor.common.runtime.ExecutionMode mode;
        Instant deadline;
        String credentialRef;
        String configurationRevision;
        if (binding != null) {
            settings = frozenSettings(binding);
            coreId = CoreIds.canonical(binding.getCoreId());
            mode = binding.getExecutionMode();
            deadline = binding.getDeadline();
            credentialRef = binding.getCredentialRef();
            configurationRevision = binding.getConfigurationRevision();
        } else {
            settings = resolveSettings(agent);
            coreId = settings.coreId();
            mode = settings.executionMode();
            // The deadline is persisted in a TIMESTAMP column, so freeze it at the
            // persistence granularity (whole seconds, the coarsest supported engine:
            // a MariaDB `TIMESTAMP` carries no fractional seconds). A finer freeze
            // value cannot survive the round trip, and the coordinator's
            // requireFrozenMatch compares the frozen deadline exactly -- a
            // nanosecond value would make every coordinated run unstartable.
            deadline = clock.instant().plus(deadlines.deadline()).truncatedTo(ChronoUnit.SECONDS);
            credentialRef = credentialReference(coreId);
            configurationRevision = configurationRevision(agent);
            binding = RunExecutionBinding.builder()
                    .runId(run.getId())
                    .agentId(agent.getId())
                    .coreId(coreId)
                    .executionMode(mode)
                    .settingsJson(serializeSettings(settings))
                    .credentialRef(credentialRef)
                    .configurationRevision(configurationRevision)
                    .deadline(deadline)
                    .build();
            bindings.save(binding);
            log.info("Froze run {} to core {}/{}", run.getId(), coreId, mode);
        }

        ExecutionSpec spec = new ExecutionSpec(run.getId(), agent.getId(), coreId, mode, settings,
                credentialRef, configurationRevision, deadline,
                firstNonBlank(run.getOrcaAgentId(), agent.getOrcaAgentId()),
                firstNonBlank(run.getOrcaModelId(), agent.getOrcaModelId()),
                firstNonBlank(run.getOrcaEffort(), agent.getOrcaEffort()),
                firstNonBlank(run.getWorktreeSelector(), agent.getWorktreeSelector()));
        return coordinator.execute(spec, adapters.require(coreId), task);
    }

    private static String firstNonBlank(String preferred, String fallback) {
        if (preferred != null && !preferred.isBlank()) {
            return preferred.trim();
        }
        if (fallback != null && !fallback.isBlank()) {
            return fallback.trim();
        }
        return null;
    }

    /**
     * Re-freezes a parked run's binding onto a superseding core selection (fleet
     * runtime governance 4.4): the operator changed the agent's core/mode while
     * the run waited for input, and the run coordinator migrates the run at
     * answer time. Exactly the superseded fields are rewritten -- core, mode,
     * credential reference, configuration revision and deadline; the frozen
     * settings snapshot and the workspace references are carried over untouched,
     * and the first-freeze idempotency guard of {@link #execute} does not apply
     * (a migration supersedes the run's own binding deliberately).
     *
     * <p>Static rather than an instance seam: the coordinator cannot hold the
     * launcher without a construction cycle (the launcher holds the coordinator).
     *
     * @param deadline the superseding frozen deadline, already truncated to the
     *                 persistence granularity by the caller so the migrated spec
     *                 and the row cannot disagree on the round trip
     * @param reason   the migration reason recorded with the log line
     * @return the saved superseding row, the authority the migrated attempt's
     *         spec is built from
     */
    static RunExecutionBinding refreezeBinding(RunExecutionBindingRepository bindings, UUID runId,
            Agent agent, Instant deadline, String reason) {
        RunExecutionBinding row = bindings.findById(runId)
                .orElseThrow(() -> new IllegalStateException("Run " + runId
                        + " has no frozen execution binding to supersede"));
        String coreId = CoreIds.canonicalForAdmission(agent.getAdkProvider());
        row.setCoreId(coreId);
        row.setExecutionMode(agent.getExecutionMode());
        row.setCredentialRef(credentialReference(coreId));
        row.setConfigurationRevision(configurationRevision(agent));
        row.setDeadline(deadline);
        // A cross-mode migration genuinely changes the workspace contract: the
        // frozen-match check compares the row's recorded kind against the new
        // mode's expectation, so the row must record the new mode's kind or the
        // relaunch would refuse its own superseded binding.
        row.setWorkspaceKind(expectedWorkspaceKind(coreId, agent.getExecutionMode(), row.getSettingsJson()));
        bindings.save(row);
        log.info("Migrated run {} to core {}/{} ({})", runId, coreId, agent.getExecutionMode(), reason);
        return row;
    }

    /**
     * The workspace kind the migrated binding must record for the superseding
     * mode: SANDBOX snapshots for SANDBOX; HOST falls back to the documented
     * DIRECT default unless the frozen settings select a workspace mode (the
     * same fallback admission applies to a silent selection).
     */
    private static WorkspaceKind expectedWorkspaceKind(String coreId, ExecutionMode mode, String settingsJson) {
        if (mode == ExecutionMode.SANDBOX) {
            return WorkspaceKind.SANDBOX_SNAPSHOT;
        }
        if (settingsJson == null || settingsJson.isBlank()) {
            return WorkspaceKind.DIRECT;
        }
        try {
            com.fasterxml.jackson.databind.JsonNode settings =
                    new com.fasterxml.jackson.databind.ObjectMapper().readTree(settingsJson);
            String workspaceMode = settings.path("workspaceMode").asText(null);
            if ("WORKTREE".equals(workspaceMode)) {
                return WorkspaceKind.WORKTREE;
            }
            if ("DIRECT".equals(workspaceMode)) {
                return WorkspaceKind.DIRECT;
            }
        } catch (java.io.IOException e) {
            // Unreadable frozen settings fall back like a silent selection.
        }
        return WorkspaceKind.DIRECT;
    }

    private AgentExecutionSettings frozenSettings(RunExecutionBinding binding) {
        String json = binding.getSettingsJson();
        if (json == null || json.isBlank()) {
            // A frozen row without a settings snapshot is incomplete: refuse
            // instead of re-resolving the agent's mutable settings.
            throw new IllegalStateException("Run " + binding.getRunId()
                    + " carries no frozen settings snapshot; the run is not executable");
        }
        try {
            return mapper.readValue(json, AgentExecutionSettings.class);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Run " + binding.getRunId()
                    + " carries an unreadable frozen settings snapshot: " + e.getMessage(), e);
        }
    }

    private String serializeSettings(AgentExecutionSettings settings) {
        try {
            return mapper.writeValueAsString(settings);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Unable to serialize the frozen execution settings: "
                    + e.getMessage(), e);
        }
    }

    /** The per-core credential reference; every supported Orca placement carries none. */
    static String credentialReference(String coreId) {
        return null;
    }

    private static String configurationRevision(Agent agent) {
        UUID id = agent.getId();
        Instant updatedAt = agent.getUpdatedAt();
        return id == null ? null : id + "@" + (updatedAt == null ? "unversioned" : updatedAt);
    }
}
