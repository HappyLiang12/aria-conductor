package io.aria.conductor.dashboard.agent;

import io.aria.conductor.agent.dto.AgentResponse;
import io.aria.conductor.agent.dto.AgentTemplateDTO;
import io.aria.conductor.agent.dto.ApplyRuntimeRequest;
import io.aria.conductor.agent.dto.ApplyRuntimeResult;
import io.aria.conductor.agent.dto.CreateAgentRequest;
import io.aria.conductor.agent.dto.UpdateAgentRequest;
import io.aria.conductor.agent.service.AgentService;
import io.aria.conductor.agent.service.AgentTemplateService;
import io.aria.conductor.common.exception.ResourceNotFoundException;
import io.aria.conductor.common.model.AgentOrigin;
import io.aria.conductor.common.model.AgentType;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.common.model.ToolDefinition;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.test.WebMvcTestBase;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.closeTo;
import static org.hamcrest.Matchers.nullValue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * MockMvc slice coverage for the AgentController CRUD + template + tool-listing endpoints.
 * The tool/skill assignment and role-default endpoints are covered by {@link AgentControllerTest};
 * this class deliberately does not duplicate them. Uses {@link WebMvcTestBase} so the production
 * GlobalExceptionHandler translates service exceptions into 404/400/409 responses.
 */
class AgentControllerCrudTest extends WebMvcTestBase {

    private final AgentService agentService = mock(AgentService.class);
    private final AgentTemplateService templateService = mock(AgentTemplateService.class);
    private final MockMvc mvc = mockMvcFor(new AgentController(agentService, templateService));

    private AgentResponse sampleAgent(UUID id) {
        return AgentResponse.builder()
                .id(id)
                .name("triage-bot")
                .agentType(AgentType.ADK)
                .role("dev")
                .model("ali-copilot")
                .provider("alibaba")
                .healthStatus(HealthStatus.HEALTHY)
                .origin(AgentOrigin.USER)
                .skills(List.of("triage"))
                .build();
    }

    @Test
    void createAgent_returns201WithSerializedBody() throws Exception {
        UUID id = UUID.randomUUID();
        when(agentService.createAgent(any())).thenReturn(sampleAgent(id));

        mvc.perform(post("/api/v1/agents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("name", "triage-bot", "agentType", "ADK", "role", "dev"))))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").value(id.toString()))
                .andExpect(jsonPath("$.name").value("triage-bot"))
                .andExpect(jsonPath("$.agentType").value("ADK"))
                .andExpect(jsonPath("$.healthStatus").value("HEALTHY"));
    }

    @Test
    void createAgent_blankName_returns400() throws Exception {
        mvc.perform(post("/api/v1/agents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("name", "", "agentType", "ADK"))))
                .andExpect(status().isBadRequest());
    }

    @Test
    void createAgent_missingType_returns400() throws Exception {
        mvc.perform(post("/api/v1/agents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("name", "no-type"))))
                .andExpect(status().isBadRequest());
    }

    @Test
    void createAgent_overlongName_returns400WithoutCallingTheService() throws Exception {
        mvc.perform(post("/api/v1/agents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("name", "a".repeat(101), "agentType", "ADK"))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("name: Agent name must be at most 100 characters"));

        verify(agentService, never()).createAgent(any());
    }

    @Test
    void createAgent_overlongModel_returns400WithoutCallingTheService() throws Exception {
        mvc.perform(post("/api/v1/agents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("name", "triage-bot", "agentType", "ADK",
                                "model", "m".repeat(121)))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("model: Model must be at most 120 characters"));

        verify(agentService, never()).createAgent(any());
    }

    @Test
    void createAgent_malformedModel_returns400WithoutCallingTheService() throws Exception {
        mvc.perform(post("/api/v1/agents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("name", "triage-bot", "agentType", "ADK",
                                "model", "invalid model @@@ !!!"))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value(
                        "model: Model must contain only letters, digits, spaces-free symbols . _ : / @ -"));

        verify(agentService, never()).createAgent(any());
    }

    @Test
    void createAgent_validModelCharset_isAccepted() throws Exception {
        UUID id = UUID.randomUUID();
        when(agentService.createAgent(any())).thenReturn(sampleAgent(id));

        mvc.perform(post("/api/v1/agents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("name", "triage-bot", "agentType", "ADK",
                                "model", "anthropic/claude-3.5-sonnet:beta@1"))))
                .andExpect(status().isCreated());

        ArgumentCaptor<CreateAgentRequest> body = ArgumentCaptor.forClass(CreateAgentRequest.class);
        verify(agentService).createAgent(body.capture());
        assertThat(body.getValue().getModel()).isEqualTo("anthropic/claude-3.5-sonnet:beta@1");
    }

    @Test
    void createAgent_duplicateActiveName_returns409WithTheServiceMessage() throws Exception {
        when(agentService.createAgent(any()))
                .thenThrow(new IllegalStateException("An active agent named \"triage-bot\" already exists"));

        mvc.perform(post("/api/v1/agents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("name", "triage-bot", "agentType", "ADK"))))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.message").value("An active agent named \"triage-bot\" already exists"));
    }

    // --------------------------- test-data provenance (V84 / PR1)

    @Test
    void createAgent_defaultResponseIsUserOriginWithoutExpiry() throws Exception {
        UUID id = UUID.randomUUID();
        when(agentService.createAgent(any())).thenReturn(sampleAgent(id));

        mvc.perform(post("/api/v1/agents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("name", "triage-bot", "agentType", "ADK"))))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.origin").value("USER"))
                .andExpect(jsonPath("$.expiresAt").value(nullValue()));
    }

    @Test
    void createAgent_acceptsE2eOriginAndExpiry() throws Exception {
        UUID id = UUID.randomUUID();
        Instant expiresAt = Instant.parse("2026-12-03T10:00:00Z");
        AgentResponse e2e = sampleAgent(id);
        e2e.setName("e2e-agent-1");
        e2e.setOrigin(AgentOrigin.E2E);
        e2e.setExpiresAt(expiresAt);
        when(agentService.createAgent(any())).thenReturn(e2e);

        mvc.perform(post("/api/v1/agents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("name", "e2e-agent-1", "agentType", "ADK",
                                "origin", "E2E", "expiresAt", expiresAt.toString()))))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.origin").value("E2E"))
                // This slice's ObjectMapper writes instants as epoch seconds; the
                // exact Instant is asserted on the captured request below.
                .andExpect(jsonPath("$.expiresAt").value(closeTo(
                        BigDecimal.valueOf(expiresAt.getEpochSecond()), BigDecimal.ONE)));

        ArgumentCaptor<CreateAgentRequest> body = ArgumentCaptor.forClass(CreateAgentRequest.class);
        verify(agentService).createAgent(body.capture());
        assertThat(body.getValue().getOrigin()).isEqualTo(AgentOrigin.E2E);
        assertThat(body.getValue().getExpiresAt()).isEqualTo(expiresAt);
    }

    @Test
    void createAgent_e2eOriginWithoutExpiry_returns400() throws Exception {
        mvc.perform(post("/api/v1/agents")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("name", "leaky", "agentType", "ADK", "origin", "E2E"))))
                .andExpect(status().isBadRequest());

        verify(agentService, never()).createAgent(any());
    }

    @Test
    void listAgents_returnsAllActiveAgents() throws Exception {
        when(agentService.listAgents()).thenReturn(List.of(sampleAgent(UUID.randomUUID()),
                sampleAgent(UUID.randomUUID())));

        mvc.perform(get("/api/v1/agents"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[0].name").value("triage-bot"));
    }

    @Test
    void getAgent_returnsBody() throws Exception {
        UUID id = UUID.randomUUID();
        when(agentService.getAgent(id)).thenReturn(sampleAgent(id));

        mvc.perform(get("/api/v1/agents/" + id))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(id.toString()))
                .andExpect(jsonPath("$.role").value("dev"));
    }

    @Test
    void getAgent_unknownId_returns404() throws Exception {
        UUID id = UUID.randomUUID();
        when(agentService.getAgent(id)).thenThrow(new ResourceNotFoundException("Agent", id));

        mvc.perform(get("/api/v1/agents/" + id))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.status").value(404));
    }

    @Test
    void updateAgent_returnsUpdatedBody() throws Exception {
        UUID id = UUID.randomUUID();
        AgentResponse updated = sampleAgent(id);
        updated.setModel("gpt-4o");
        when(agentService.updateAgent(eq(id), any())).thenReturn(updated);

        mvc.perform(put("/api/v1/agents/" + id)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("model", "gpt-4o"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.model").value("gpt-4o"));
    }

    @Test
    void updateAgent_unknownId_returns404() throws Exception {
        UUID id = UUID.randomUUID();
        when(agentService.updateAgent(eq(id), any())).thenThrow(new ResourceNotFoundException("Agent", id));

        mvc.perform(put("/api/v1/agents/" + id)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("model", "gpt-4o"))))
                .andExpect(status().isNotFound());
    }

    @Test
    void updateAgent_patchUpdatesOrcaRoutingFields() throws Exception {
        UUID id = UUID.randomUUID();
        AgentResponse updated = sampleAgent(id);
        updated.setOrcaAgentId("opencode");
        updated.setOrcaModelId("oc-model-1");
        updated.setOrcaEffort("high");
        updated.setWorktreeMode("PERSISTENT");
        updated.setWorktreeSelector("wt-1");
        when(agentService.updateAgent(eq(id), any())).thenReturn(updated);

        mvc.perform(patch("/api/v1/agents/" + id)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("orcaAgentId", "opencode", "orcaModelId", "oc-model-1",
                                "orcaEffort", "high", "worktreeMode", "persistent",
                                "worktreeSelector", "wt-1"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.orcaAgentId").value("opencode"))
                .andExpect(jsonPath("$.orcaModelId").value("oc-model-1"))
                .andExpect(jsonPath("$.orcaEffort").value("high"))
                .andExpect(jsonPath("$.worktreeMode").value("PERSISTENT"))
                .andExpect(jsonPath("$.worktreeSelector").value("wt-1"));

        ArgumentCaptor<UpdateAgentRequest> body = ArgumentCaptor.forClass(UpdateAgentRequest.class);
        verify(agentService).updateAgent(eq(id), body.capture());
        assertThat(body.getValue().getOrcaAgentId()).isEqualTo("opencode");
        assertThat(body.getValue().getWorktreeMode()).isEqualTo("persistent");
    }

    @Test
    void updateAgent_invalidOrcaRoutingFields_return400() throws Exception {
        UUID id = UUID.randomUUID();
        mvc.perform(put("/api/v1/agents/" + id)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("orcaEffort", "turbo"))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value(
                        "orcaEffort: orcaEffort must be one of low, medium, high, xhigh, max"));
        mvc.perform(put("/api/v1/agents/" + id)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(Map.of("worktreeMode", "SHARED"))))
                .andExpect(status().isBadRequest());
        verify(agentService, never()).updateAgent(any(), any());
    }

    @Test
    void retireAgent_returnsRetiredStatus() throws Exception {
        UUID id = UUID.randomUUID();
        AgentResponse retired = sampleAgent(id);
        retired.setHealthStatus(HealthStatus.RETIRED);
        when(agentService.retireAgent(id)).thenReturn(retired);

        mvc.perform(post("/api/v1/agents/" + id + "/retire"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.healthStatus").value("RETIRED"));
        verify(agentService).retireAgent(id);
    }

    // ------------------------------------------------ fleet runtime batch endpoint

    private static ApplyRuntimeRequest runtimeRequest() {
        return new ApplyRuntimeRequest("qoder", ExecutionMode.HOST);
    }

    @Test
    void applyRuntime_convergesTheFleet() throws Exception {
        when(agentService.applyRuntimeToAll("qoder", ExecutionMode.HOST))
                .thenReturn(new ApplyRuntimeResult("qoder", ExecutionMode.HOST, 2));

        mvc.perform(put("/api/v1/agents/runtime")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json(runtimeRequest())))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.runtime.adkProvider").value("qoder"))
                .andExpect(jsonPath("$.runtime.executionMode").value("HOST"))
                .andExpect(jsonPath("$.updated").value(2));

        verify(agentService).applyRuntimeToAll("qoder", ExecutionMode.HOST);
    }

    @Test
    void listTemplates_returnsTemplates() throws Exception {
        when(templateService.listTemplates()).thenReturn(List.of(
                AgentTemplateDTO.builder().id("dev").label("Developer").agentType(AgentType.ADK)
                        .role("dev").model("ali-copilot").provider("alibaba").build(),
                AgentTemplateDTO.builder().id("qa").label("QA").agentType(AgentType.ADK)
                        .role("qa").model("ali-copilot").provider("alibaba").build()));

        mvc.perform(get("/api/v1/agents/templates"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[0].id").value("dev"))
                .andExpect(jsonPath("$[1].role").value("qa"));
    }

    @Test
    void createFromTemplate_returns201() throws Exception {
        UUID id = UUID.randomUUID();
        when(templateService.createFromTemplate("dev")).thenReturn(sampleAgent(id));

        mvc.perform(post("/api/v1/agents/from-template/dev"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").value(id.toString()));
        verify(templateService).createFromTemplate("dev");
    }

    @Test
    void createFromTemplate_unknownTemplate_returns400() throws Exception {
        when(templateService.createFromTemplate("ghost"))
                .thenThrow(new IllegalArgumentException("Unknown template: ghost"));

        mvc.perform(post("/api/v1/agents/from-template/ghost"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400));
    }

}
