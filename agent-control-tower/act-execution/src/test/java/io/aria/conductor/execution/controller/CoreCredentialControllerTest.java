package io.aria.conductor.execution.controller;

import io.aria.conductor.common.model.CoreCredential;
import io.aria.conductor.execution.credential.CoreCredentialService;
import io.aria.conductor.execution.credential.CredentialProbe;
import io.aria.conductor.execution.repository.CoreCredentialRepository;
import io.aria.conductor.execution.runtime.SecretBundle;
import io.aria.conductor.execution.runtime.UsageSnapshot;
import io.aria.conductor.execution.runtime.core.OrcaHttpClient;
import io.aria.conductor.test.WebMvcTestBase;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.hamcrest.Matchers.nullValue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Masking contract of the plain core credential surface (2026-10-05
 * simplification; Phase 1 runs every route directly as the local operator):
 * masked reads that never echo the stored value, revocation, and a bounded test
 * that is the only model-spending path.
 */
class CoreCredentialControllerTest extends WebMvcTestBase {

    private static final String SECRET = "pat-secret-value-1234";
    private static final Instant NOW = Instant.parse("2026-09-23T10:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);

    private final CoreCredentialRepository repository = mock(CoreCredentialRepository.class);
    /** The store behind the mocked repository, so put -> metadata round trips are real. */
    private final Map<String, CoreCredential> store = new HashMap<>();
    private final CoreCredentialService credentials = new CoreCredentialService(repository, CLOCK);
    private final CredentialProbe probe = mock(CredentialProbe.class);
    private MockMvc mvc;

    @BeforeEach
    void rig() {
        when(repository.save(any(CoreCredential.class))).thenAnswer(invocation -> {
            CoreCredential row = invocation.getArgument(0);
            store.put(row.getCoreId(), row);
            return row;
        });
        when(repository.findById(anyString())).thenAnswer(
                invocation -> Optional.ofNullable(store.get(invocation.getArgument(0))));
        doAnswer(invocation -> store.remove((String) invocation.getArgument(0)))
                .when(repository).deleteById(anyString());
        mvc = mockMvcFor(new CoreCredentialController(credentials, probe,
                CoreCredentialController.TEST_TIMEOUT));
    }

    /** The loopback client of a local single-operator deployment. */
    private static RequestPostProcessor loopback() {
        return request -> {
            request.setRemoteAddr("127.0.0.1");
            return request;
        };
    }

    // -------------------------------------------------------------- put and get

    @Test
    void loopbackPutStoresAndReturnsMaskedMetadata() throws Exception {
        mvc.perform(put("/api/v1/cores/qoder/credential").with(loopback())
                        .contentType("application/json")
                        .content(SECRET))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.credentialRef").value("qoder:operator"))
                .andExpect(jsonPath("$.coreId").value("qoder"))
                .andExpect(jsonPath("$.configured").value(true))
                .andExpect(jsonPath("$.maskedSecret").value("****1234"))
                .andExpect(jsonPath("$.environmentVariable").value("QODER_PERSONAL_ACCESS_TOKEN"))
                .andExpect(jsonPath("$.testSupported").value(true))
                .andExpect(content().string(not(containsString(SECRET))));
        verifyNoInteractions(probe);
    }

    @Test
    void getReturnsMaskedMetadataAndNeverTheValue() throws Exception {
        credentials.put("qoder", SECRET);

        mvc.perform(get("/api/v1/cores/qoder/credential").with(loopback()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.configured").value(true))
                .andExpect(jsonPath("$.maskedSecret").value("****1234"))
                .andExpect(content().string(not(containsString(SECRET))));
        verifyNoInteractions(probe);
    }

    @Test
    void blankPutBodyIsRejectedWithAFixedMessage() throws Exception {
        mvc.perform(put("/api/v1/cores/qoder/credential").with(loopback())
                        .contentType("application/json")
                        .content("   "))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("A runtime credential value is required"));
        verify(repository, never()).save(any(CoreCredential.class));
    }

    // ----------------------------------------------------------------- delete

    @Test
    void deleteRevokesFutureResolution() throws Exception {
        credentials.put("qoder", SECRET);

        mvc.perform(delete("/api/v1/cores/qoder/credential").with(loopback()))
                .andExpect(status().isNoContent());

        verify(repository).deleteById("qoder");
        assertThatThrownBy(() -> credentials.resolve("qoder:operator"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Qoder runtime credential is not configured (qoder:operator)."
                        + " Save a Qoder personal access token in Configure > LLM Providers"
                        + " > Qoder runtime credential (API: PUT /api/v1/cores/qoder/credential),"
                        + " then re-dispatch the run."
                        // F1: the message now also rules out adopting the CLI login.
                        + " A qoder CLI login on this machine is not adopted automatically: the"
                        + " platform sends the saved token itself, so save it once even when the CLI"
                        + " already works here.");
        verifyNoInteractions(probe);
    }

    /** The metadata/delete validation (2026-10-05 ruling): a non-qoder core id is a client error. */
    @Test
    void getWithUnsupportedCoreIdIsBadRequest() throws Exception {
        mvc.perform(get("/api/v1/cores/other/credential").with(loopback()))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("Unsupported core credential: other"));
    }

    @Test
    void deleteWithUnsupportedCoreIdIsBadRequest() throws Exception {
        mvc.perform(delete("/api/v1/cores/other/credential").with(loopback()))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("Unsupported core credential: other"));
        verify(repository, never()).deleteById("other");
    }

    // ------------------------------------------------------- runtime sync

    @Test
    void putSyncsQoderCredentialToRuntimeAndReportsDiscoveredModels() throws Exception {
        OrcaHttpClient orca = mock(OrcaHttpClient.class);
        when(orca.syncQoderCredential(SECRET))
                .thenReturn(new OrcaHttpClient.QoderSyncResult(true, 3, null));
        MockMvc syncedMvc = mockMvcFor(new CoreCredentialController(credentials, probe,
                CoreCredentialController.TEST_TIMEOUT, orca));

        syncedMvc.perform(put("/api/v1/cores/qoder/credential").with(loopback())
                        .contentType("application/json")
                        .content(SECRET))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.configured").value(true))
                .andExpect(jsonPath("$.runtimeSynced").value(true))
                .andExpect(jsonPath("$.discoveredModelCount").value(3))
                .andExpect(jsonPath("$.runtimeSyncError").value(nullValue()))
                .andExpect(content().string(not(containsString(SECRET))));
        verify(orca).syncQoderCredential(SECRET);
    }

    @Test
    void putSucceedsWithRedactedRuntimeSyncErrorWhenOrcaIsUnreachable() throws Exception {
        OrcaHttpClient orca = mock(OrcaHttpClient.class);
        when(orca.syncQoderCredential(anyString()))
                .thenThrow(new RuntimeException("connection refused token=" + SECRET));
        MockMvc failingMvc = mockMvcFor(new CoreCredentialController(credentials, probe,
                CoreCredentialController.TEST_TIMEOUT, orca));

        failingMvc.perform(put("/api/v1/cores/qoder/credential").with(loopback())
                        .contentType("application/json")
                        .content(SECRET))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.configured").value(true))
                .andExpect(jsonPath("$.runtimeSynced").value(false))
                .andExpect(jsonPath("$.discoveredModelCount").value(nullValue()))
                .andExpect(jsonPath("$.runtimeSyncError").isNotEmpty())
                .andExpect(jsonPath("$.runtimeSyncError").value(not(containsString(SECRET))))
                .andExpect(content().string(not(containsString(SECRET))));
        assertThat(credentials.metadata("qoder").configured()).isTrue();
    }

    @Test
    void getDoesNotReportRuntimeSyncFields() throws Exception {
        credentials.put("qoder", SECRET);

        mvc.perform(get("/api/v1/cores/qoder/credential").with(loopback()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.runtimeSynced").value(nullValue()))
                .andExpect(jsonPath("$.discoveredModelCount").value(nullValue()))
                .andExpect(jsonPath("$.runtimeSyncError").value(nullValue()));
    }

    @Test
    void deleteAlsoDeletesQoderCredentialFromRuntime() throws Exception {
        OrcaHttpClient orca = mock(OrcaHttpClient.class);
        MockMvc orcaMvc = mockMvcFor(new CoreCredentialController(credentials, probe,
                CoreCredentialController.TEST_TIMEOUT, orca));
        credentials.put("qoder", SECRET);

        orcaMvc.perform(delete("/api/v1/cores/qoder/credential").with(loopback()))
                .andExpect(status().isNoContent());

        verify(orca).deleteQoderCredential();
        assertThat(credentials.metadata("qoder").configured()).isFalse();
    }

    @Test
    void deleteSucceedsWhenRuntimeCleanupFails() throws Exception {
        OrcaHttpClient orca = mock(OrcaHttpClient.class);
        doThrow(new RuntimeException("runtime unavailable")).when(orca).deleteQoderCredential();
        MockMvc orcaMvc = mockMvcFor(new CoreCredentialController(credentials, probe,
                CoreCredentialController.TEST_TIMEOUT, orca));
        credentials.put("qoder", SECRET);

        orcaMvc.perform(delete("/api/v1/cores/qoder/credential").with(loopback()))
                .andExpect(status().isNoContent());

        verify(orca).deleteQoderCredential();
        assertThat(credentials.metadata("qoder").configured()).isFalse();
    }

    // ------------------------------------------------------- bounded test call

    @Test
    void testWithoutCredentialIsConflict() throws Exception {
        mvc.perform(post("/api/v1/cores/qoder/credential/test").with(loopback()))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("RUNTIME_CREDENTIAL_NOT_CONFIGURED"))
                .andExpect(jsonPath("$.surface").value("LLM_PROVIDERS"));
        verifyNoInteractions(probe);
    }

    /**
     * T53 F3 (live bar): the live symptom was a credential rejection surfacing as a control-secret
     * transport error, with {@code testSupported:false} and no way to validate at save time. The
     * pinned Qoder core only validates the token when it starts a run-owned core, which needs a
     * dispatched run, so a real save-time test is not available without that composition. The
     * honest contract is: {@code testSupported} stays false and the view says why, without
     * referencing removed ACP session internals, and names the marker the failed run will carry.
     */
    @Test
    void withoutAProbeTheViewStatesWhySaveTimeValidationIsUnavailable() throws Exception {
        credentials.put("qoder", SECRET);
        MockMvc noProbeMvc = mockMvcFor(new CoreCredentialController(credentials,
                null, CoreCredentialController.TEST_TIMEOUT));

        noProbeMvc.perform(get("/api/v1/cores/qoder/credential").with(loopback()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.testSupported").value(false))
                .andExpect(jsonPath("$.testUnavailableReason").isNotEmpty())
                .andExpect(jsonPath("$.testUnavailableReason").value(containsString("run-owned core")))
                .andExpect(jsonPath("$.testUnavailableReason").value(not(containsString("session/new"))))
                .andExpect(jsonPath("$.testUnavailableReason").value(containsString("E_CREDENTIAL_REJECTED")))
                .andExpect(content().string(not(containsString(SECRET))));
    }

    /**
     * T56 F2 (the shipped payload): the production wiring has no probe, and an operator may not
     * have stored a credential yet. The view then serves {@code configured:false},
     * {@code testSupported:false} AND a non-null {@code testUnavailableReason} — the probe reason
     * is not conditioned on {@code configured}. Pinned here because the dashboard fixture must
     * represent this shape, and because the card must not let that reason displace the "save one
     * first" guidance (a frontend concern, tested in RuntimeCredentialsCard.test.tsx).
     */
    @Test
    void withoutAProbeAnUnconfiguredCredentialStillCarriesTheUnavailableReason() throws Exception {
        MockMvc noProbeMvc = mockMvcFor(new CoreCredentialController(credentials,
                null, CoreCredentialController.TEST_TIMEOUT));

        noProbeMvc.perform(get("/api/v1/cores/qoder/credential").with(loopback()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.configured").value(false))
                .andExpect(jsonPath("$.testSupported").value(false))
                .andExpect(jsonPath("$.testUnavailableReason").value(containsString("run-owned core")))
                .andExpect(jsonPath("$.testUnavailableReason").value(not(containsString("session/new"))))
                .andExpect(jsonPath("$.maskedSecret").value(nullValue()));
        verifyNoInteractions(probe);
    }

    /** The other half of the contract: a wired probe means no unavailable reason is reported. */
    @Test
    void withAProbeTheViewReportsNoUnavailableReason() throws Exception {
        credentials.put("qoder", SECRET);

        mvc.perform(get("/api/v1/cores/qoder/credential").with(loopback()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.testSupported").value(true))
                .andExpect(jsonPath("$.testUnavailableReason").value(nullValue()));
    }

    @Test
    void testWithoutProbeMakesNoCallAndReportsNoResult() throws Exception {
        credentials.put("qoder", SECRET);
        MockMvc noProbeMvc = mockMvcFor(new CoreCredentialController(credentials,
                null, CoreCredentialController.TEST_TIMEOUT));

        noProbeMvc.perform(post("/api/v1/cores/qoder/credential/test").with(loopback()))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.tested").value(false));
        verifyNoInteractions(probe);
    }

    @Test
    void testUsesTheBoundedProbeAndReportsUnknownUsageAsUnknown() throws Exception {
        credentials.put("qoder", SECRET);
        when(probe.test(any(SecretBundle.class), any(Duration.class))).thenReturn(
                new CredentialProbe.CredentialTestOutcome(true, "efficient", "session accepted",
                        new UsageSnapshot(null, null, null, "efficient")));

        mvc.perform(post("/api/v1/cores/qoder/credential/test").with(loopback()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.tested").value(true))
                .andExpect(jsonPath("$.authenticated").value(true))
                .andExpect(jsonPath("$.usage.inputTokens").value(nullValue()))
                .andExpect(jsonPath("$.usage.credits").value(nullValue()))
                .andExpect(jsonPath("$.costDisclosure").isNotEmpty())
                .andExpect(content().string(not(containsString(SECRET))));

        ArgumentCaptor<SecretBundle> captor = ArgumentCaptor.forClass(SecretBundle.class);
        verify(probe).test(captor.capture(), eq(CoreCredentialController.TEST_TIMEOUT));
        assertThat(captor.getValue().environment())
                .containsEntry("QODER_PERSONAL_ACCESS_TOKEN", SECRET);
    }
}
