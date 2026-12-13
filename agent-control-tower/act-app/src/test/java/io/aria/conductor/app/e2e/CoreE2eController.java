package io.aria.conductor.app.e2e;

import io.aria.conductor.common.model.RunExecutionBinding;
import io.aria.conductor.execution.repository.RunExecutionBindingRepository;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Harness-only control surface of the deterministic core E2E distribution
 * (Task 19 wiring of the Task 17 obligations). It exists only when the harness
 * configuration is active ({@code core-e2e} profile, registered by
 * {@link CoreE2eConfiguration}); the production {@code backend-jar} never
 * carries this class at all.
 *
 * <p>The class carries {@code @Profile("core-e2e")} because it is a
 * {@code @RestController} on the test classpath: without the profile gate the
 * application component scan would register it in every other Spring test
 * context (where the harness registry beans do not exist) and break them; with
 * the gate, exactly the harness context serves the routes and no other context
 * ever sees a harness control bean. The remaining harness classes carry no
 * component annotation and are only registered by the profile-gated
 * {@link CoreE2eConfiguration}.
 *
 * <p>Phase 1 removed human authentication, so the routes execute directly as
 * the local operator — exactly like the production maintenance surface. The
 * run-scoped worker credential is gone with it: a run identifies itself to the
 * platform MCP with the plain {@code X-Aria-Run-Id} header, so no harness route
 * mints or serves a token any more.
 *
 * <p>Two routes, matching the exact contracts the Playwright fixtures assert
 * ({@code e2e/fixtures.ts}):
 * <ul>
 *   <li>{@code POST /api/v1/maintenance/core-e2e/scenario} with
 *       {@code {agentId, scenario}} answers exactly {@code {agentId, scenario}}.
 *       It records the peer-fixture selection in memory and controls peers only:
 *       no run, approval or binding row is written here.</li>
 *   <li>{@code GET /api/v1/maintenance/core-e2e/binding?runId=…} reads one run's
 *       frozen execution binding row back ({@link RunExecutionBinding}): the
 *       frozen half the run was admitted with, its observed runtime state and
 *       the optimistic-lock version, so a spec can assert that the completion it
 *       observed was served by that run's own binding. Read-only, and it never
 *       fabricates a row for a run without one (404).</li>
 * </ul>
 */
@RestController
@Profile("core-e2e")
@RequestMapping("/api/v1/maintenance/core-e2e")
public class CoreE2eController {

    /** Request body of the scenario control: exactly the two asserted fields. */
    public record ScenarioSelection(UUID agentId, String scenario) {
    }

    private final CoreE2eScenarios scenarios;
    private final RunExecutionBindingRepository bindings;

    CoreE2eController(CoreE2eScenarios scenarios, RunExecutionBindingRepository bindings) {
        this.scenarios = scenarios;
        this.bindings = bindings;
    }

    @PostMapping("/scenario")
    public ResponseEntity<Object> selectScenario(@RequestBody(required = false) ScenarioSelection body) {
        if (body == null || body.agentId() == null || body.scenario() == null || body.scenario().isBlank()) {
            return ResponseEntity.badRequest().body(Map.of("error", "agentId and scenario are required"));
        }
        try {
            scenarios.select(body.agentId(), body.scenario());
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        }
        return ResponseEntity.ok(Map.of("agentId", body.agentId(), "scenario", body.scenario()));
    }

    /**
     * The read-only binding route: one run's frozen execution binding row as the
     * backend recorded it. It answers exactly the evidence a governed-run spec
     * asserts -- the frozen half (agent, core, mode, settings, credential
     * reference, configuration revision, deadline) plus the observed runtime
     * state and the row version -- and never invents a row for a run without
     * one. No write path exists here: the binding is written by the run's own
     * coordinator only.
     */
    @GetMapping("/binding")
    public ResponseEntity<Object> executionBinding(@RequestParam(name = "runId", required = false) String runId) {
        UUID id;
        try {
            id = UUID.fromString(runId == null ? "" : runId.trim());
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error", "runId must be a UUID"));
        }
        RunExecutionBinding row = bindings.findById(id).orElse(null);
        if (row == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND)
                    .body(Map.of("error", "Run has no execution binding: " + id));
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("runId", row.getRunId().toString());
        body.put("agentId", row.getAgentId() == null ? null : row.getAgentId().toString());
        body.put("coreId", row.getCoreId());
        body.put("executionMode", row.getExecutionMode() == null ? null : row.getExecutionMode().name());
        body.put("settingsJson", row.getSettingsJson());
        body.put("credentialRef", row.getCredentialRef());
        body.put("configurationRevision", row.getConfigurationRevision());
        body.put("deadline", row.getDeadline() == null ? null : row.getDeadline().toString());
        body.put("runtimeState", row.getRuntimeState());
        body.put("usageInputTokens", row.getUsageInputTokens());
        body.put("usageOutputTokens", row.getUsageOutputTokens());
        body.put("observedModel", row.getObservedModel());
        body.put("version", row.getVersion());
        return ResponseEntity.ok(body);
    }
}
