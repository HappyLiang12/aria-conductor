package io.aria.conductor.dashboard.runtime;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.execution.adk.TaskExecutionException;
import io.aria.conductor.execution.runtime.core.OrcaHttpClient;
import io.aria.conductor.test.WebMvcTestBase;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class OrcaRuntimeControllerTest extends WebMvcTestBase {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    private final OrcaHttpClient client = mock(OrcaHttpClient.class);
    private final MockMvc mvc = mockMvcFor(new OrcaRuntimeController(client));

    private static JsonNode node(String json) {
        try {
            return MAPPER.readTree(json);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    @Test
    void capabilitiesProxiesTheRuntimePayloadAndRefreshFlag() throws Exception {
        when(client.getCapabilities(false)).thenReturn(node(
                "{\"ok\":true,\"orcaVersion\":\"1.4.318\",\"agents\":[{\"id\":\"opencode\"}],"
                        + "\"pairedDeviceCount\":1}"));
        when(client.getCapabilities(true)).thenReturn(node(
                "{\"ok\":true,\"orcaVersion\":\"1.4.318\",\"agents\":[],\"pairedDeviceCount\":2}"));

        mvc.perform(get("/api/v1/runtime/orca/capabilities"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.orcaVersion").value("1.4.318"))
                .andExpect(jsonPath("$.agents[0].id").value("opencode"))
                .andExpect(jsonPath("$.pairedDeviceCount").value(1));

        mvc.perform(get("/api/v1/runtime/orca/capabilities").param("refresh", "true"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.pairedDeviceCount").value(2));

        verify(client).getCapabilities(false);
        verify(client).getCapabilities(true);
    }

    @Test
    void pairForwardsAddressAndMobileWithoutLoggingPayload() throws Exception {
        when(client.createPairing("100.122.154.65", true)).thenReturn(node(
                "{\"ok\":true,\"endpoint\":\"100.122.154.65:19478\",\"scope\":\"mobile\","
                        + "\"url\":\"orca://pair/secret-code\",\"qr\":\"qr-secret\"}"));

        mvc.perform(post("/api/v1/runtime/orca/pair")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"address\":\"100.122.154.65\",\"mobile\":true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.endpoint").value("100.122.154.65:19478"))
                .andExpect(jsonPath("$.url").value("orca://pair/secret-code"))
                .andExpect(jsonPath("$.qr").value("qr-secret"));

        verify(client).createPairing("100.122.154.65", true);
    }

    @Test
    void pairAcceptsAMissingBody() throws Exception {
        when(client.createPairing(null, false)).thenReturn(node(
                "{\"ok\":true,\"endpoint\":\"100.122.154.65\",\"scope\":\"desktop\",\"url\":null}"));

        mvc.perform(post("/api/v1/runtime/orca/pair"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true));

        verify(client).createPairing(null, false);
    }

    @Test
    void monitorProxiesTheRuntimePayload() throws Exception {
        when(client.getMonitor()).thenReturn(node(
                "{\"ok\":true,\"worktrees\":[{\"id\":\"wt-1\"}],\"agents\":[],"
                        + "\"workers\":[],\"memory\":null,\"checkedAt\":\"2026-12-22T10:00:00Z\"}"));

        mvc.perform(get("/api/v1/runtime/orca/monitor"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(true))
                .andExpect(jsonPath("$.worktrees[0].id").value("wt-1"))
                .andExpect(jsonPath("$.checkedAt").value("2026-12-22T10:00:00Z"));
    }

    @Test
    void unreachableRuntimeDegradesCapabilitiesTo200() throws Exception {
        when(client.getCapabilities(anyBoolean())).thenThrow(new TaskExecutionException(
                TaskExecutionException.Cause.PROVIDER_ERROR,
                "Orca runtime is unreachable at http://localhost:19478 (GET /capabilities: ConnectException)"));

        mvc.perform(get("/api/v1/runtime/orca/capabilities"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.runtimeState").value("unavailable"))
                .andExpect(jsonPath("$.error").value(
                        "Orca runtime is unreachable at http://localhost:19478"
                                + " (GET /capabilities: ConnectException)"))
                .andExpect(jsonPath("$.agents").isArray())
                .andExpect(jsonPath("$.agents").isEmpty())
                .andExpect(jsonPath("$.modelsByAgent").isMap())
                .andExpect(jsonPath("$.modelsByAgent").isEmpty())
                .andExpect(jsonPath("$.worktrees").isArray())
                .andExpect(jsonPath("$.worktrees").isEmpty())
                .andExpect(jsonPath("$.pairedDeviceCount").value(0));
    }

    @Test
    void unreachableRuntimeDegradesMonitorTo200() throws Exception {
        when(client.getMonitor()).thenThrow(new TaskExecutionException(
                TaskExecutionException.Cause.PROVIDER_ERROR,
                "Orca runtime is unreachable at http://localhost:19478 (GET /monitor: ConnectException)"));

        mvc.perform(get("/api/v1/runtime/orca/monitor"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.runtimeState").value("unavailable"))
                .andExpect(jsonPath("$.error").value(
                        "Orca runtime is unreachable at http://localhost:19478"
                                + " (GET /monitor: ConnectException)"))
                .andExpect(jsonPath("$.worktrees").isArray())
                .andExpect(jsonPath("$.worktrees").isEmpty())
                .andExpect(jsonPath("$.agents").isArray())
                .andExpect(jsonPath("$.agents").isEmpty())
                .andExpect(jsonPath("$.workers").isArray())
                .andExpect(jsonPath("$.workers").isEmpty())
                .andExpect(jsonPath("$.memory").doesNotExist());
    }

    @Test
    void timedOutRuntimeDegradesAndRedactsTheErrorMessage() throws Exception {
        when(client.getMonitor()).thenThrow(new TaskExecutionException(
                TaskExecutionException.Cause.TIMEOUT,
                "Orca runtime GET /monitor timed out using token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345"));

        mvc.perform(get("/api/v1/runtime/orca/monitor"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ok").value(false))
                .andExpect(jsonPath("$.runtimeState").value("unavailable"))
                .andExpect(jsonPath("$.error").value(
                        "Orca runtime GET /monitor timed out using token [REDACTED]"));
    }

    @Test
    void pairStillReturns503WhenRuntimeIsUnreachable() throws Exception {
        when(client.createPairing(anyString(), anyBoolean())).thenThrow(new TaskExecutionException(
                TaskExecutionException.Cause.PROVIDER_ERROR,
                "Orca runtime is unreachable at http://localhost:19478 (POST /pair: ConnectException)"));

        mvc.perform(post("/api/v1/runtime/orca/pair")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"address\":\"100.122.154.65\"}"))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.status").value(503))
                .andExpect(jsonPath("$.code").value("ORCA_RUNTIME_UNAVAILABLE"));
    }

    @Test
    void runtimeFailureReturns502WithDetail() throws Exception {
        when(client.getMonitor()).thenThrow(new TaskExecutionException(
                TaskExecutionException.Cause.PROVIDER_ERROR,
                "Orca runtime GET /monitor returned HTTP 502: orca-ide failed"));

        mvc.perform(get("/api/v1/runtime/orca/monitor"))
                .andExpect(status().isBadGateway())
                .andExpect(jsonPath("$.status").value(502))
                .andExpect(jsonPath("$.code").value("ORCA_RUNTIME_ERROR"))
                .andExpect(jsonPath("$.message").value(
                        "Orca runtime GET /monitor returned HTTP 502: orca-ide failed"));
    }

    @Test
    void runtimeBadRequestReturns400() throws Exception {
        when(client.createPairing(anyString(), anyBoolean())).thenThrow(new TaskExecutionException(
                TaskExecutionException.Cause.PROVIDER_ERROR,
                "Orca runtime POST /pair returned HTTP 400: address is required"));

        mvc.perform(post("/api/v1/runtime/orca/pair")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"address\":\"\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value(400))
                .andExpect(jsonPath("$.code").value("ORCA_RUNTIME_BAD_REQUEST"));
    }
}
