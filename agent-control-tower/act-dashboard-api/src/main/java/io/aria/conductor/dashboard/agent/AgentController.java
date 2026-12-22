package io.aria.conductor.dashboard.agent;

import io.aria.conductor.agent.dto.AgentResponse;
import io.aria.conductor.agent.dto.AgentTemplateDTO;
import io.aria.conductor.agent.dto.ApplyRuntimeRequest;
import io.aria.conductor.agent.dto.ApplyRuntimeResult;
import io.aria.conductor.agent.dto.CreateAgentRequest;
import io.aria.conductor.agent.dto.AssignSkillRequest;
import io.aria.conductor.agent.dto.IdListRequest;
import io.aria.conductor.agent.dto.RoleDefaultsResponse;
import io.aria.conductor.agent.dto.UpdateAgentRequest;
import io.aria.conductor.agent.service.AgentService;
import io.aria.conductor.agent.service.AgentTemplateService;
import io.aria.conductor.common.model.SkillContext;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.validation.annotation.Validated;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Agent REST surface. Phase 1 removed human authentication: every REST route
 * executes directly as the local operator.
 *
 * <p>{@code PUT /runtime} rewrites the whole fleet's runtime pair and has no MCP
 * twin; {@code POST /{id}/retire} matches the MCP {@code retire_agent} tool.
 */
@Validated
@RestController
@RequestMapping("/api/v1/agents")
public class AgentController {

    private final AgentService agentService;
    private final AgentTemplateService templateService;

    public AgentController(AgentService agentService, AgentTemplateService templateService) {
        this.agentService = agentService;
        this.templateService = templateService;
    }

    @PostMapping
    public ResponseEntity<AgentResponse> createAgent(@Valid @RequestBody CreateAgentRequest request) {
        AgentResponse response = agentService.createAgent(request);
        return ResponseEntity.status(HttpStatus.CREATED).body(response);
    }

    @GetMapping
    public ResponseEntity<List<AgentResponse>> listAgents() {
        return ResponseEntity.ok(agentService.listAgents());
    }

    @GetMapping("/{id}")
    public ResponseEntity<AgentResponse> getAgent(@PathVariable UUID id) {
        return ResponseEntity.ok(agentService.getAgent(id));
    }

    @RequestMapping(value = "/{id}", method = {RequestMethod.PUT, RequestMethod.PATCH})
    public ResponseEntity<AgentResponse> updateAgent(@PathVariable UUID id,
                                                     @Valid @RequestBody UpdateAgentRequest request) {
        return ResponseEntity.ok(agentService.updateAgent(id, request));
    }

    /**
     * Fleet runtime governance (2026-10-11): the ONE converging action for the
     * fleet's single (core, mode) pair (spec section 3). Deliberately bypasses the
     * per-agent uniformity guard ({@code AgentService.assertNoRuntimeMix}): the
     * guard refuses any per-agent write that would introduce a second pair and
     * directs the operator to THIS endpoint -- so running the guard here would
     * refuse the very action that cures a mixed fleet. Do NOT "unify" the two;
     * they are intentionally different (per-agent guard vs the batch convergence
     * write).
     * <p>The bypass is of the uniformity guard ONLY: this route has no MCP twin,
     * so an MCP caller cannot move the whole fleet onto the host through it; the
     * REST route executes directly as the local operator.
     */
    @PutMapping("/runtime")
    public ResponseEntity<?> applyRuntime(@RequestBody ApplyRuntimeRequest request) {
        ApplyRuntimeResult result =
                agentService.applyRuntimeToAll(request.adkProvider(), request.executionMode());
        return ResponseEntity.ok(Map.of(
                "runtime", Map.of(
                        "adkProvider", result.adkProvider(),
                        "executionMode", result.executionMode().name()),
                "updated", result.updated()));
    }

    /** Matches MCP {@code retire_agent}; the REST route executes as the local operator. */
    @PostMapping("/{id}/retire")
    public ResponseEntity<?> retireAgent(@PathVariable UUID id) {
        return ResponseEntity.ok(agentService.retireAgent(id));
    }

    @GetMapping("/templates")
    public ResponseEntity<List<AgentTemplateDTO>> listTemplates() {
        return ResponseEntity.ok(templateService.listTemplates());
    }

    @PostMapping("/from-template/{templateName}")
    public ResponseEntity<AgentResponse> createFromTemplate(@PathVariable String templateName) {
        AgentResponse response = templateService.createFromTemplate(templateName);
        return ResponseEntity.status(HttpStatus.CREATED).body(response);
    }

    @GetMapping("/{id}/skills")
    public ResponseEntity<List<SkillContext>> listAgentSkills(@PathVariable UUID id) {
        return ResponseEntity.ok(agentService.getAgentSkills(id));
    }

    @PostMapping("/{id}/skills")
    public ResponseEntity<List<SkillContext>> assignSkill(@PathVariable UUID id,
                                                          @Valid @RequestBody AssignSkillRequest request) {
        agentService.assignSkill(id, request.getSkillId());
        return ResponseEntity.status(HttpStatus.CREATED).body(agentService.getAgentSkills(id));
    }

    @DeleteMapping("/{id}/skills/{skillId}")
    public ResponseEntity<List<SkillContext>> unassignSkill(@PathVariable UUID id,
                                                            @PathVariable String skillId) {
        agentService.unassignSkill(id, skillId);
        return ResponseEntity.ok(agentService.getAgentSkills(id));
    }

    @PutMapping("/{id}/skills")
    public ResponseEntity<List<SkillContext>> setSkills(@PathVariable UUID id,
                                                        @RequestBody IdListRequest request) {
        return ResponseEntity.ok(agentService.setSkills(id, request.getIds()));
    }

    @GetMapping("/role-defaults/{role}")
    public ResponseEntity<RoleDefaultsResponse> getRoleDefaults(@PathVariable String role) {
        return ResponseEntity.ok(agentService.getRoleDefaults(role));
    }
}
