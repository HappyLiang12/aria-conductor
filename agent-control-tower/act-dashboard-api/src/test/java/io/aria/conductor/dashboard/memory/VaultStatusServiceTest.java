package io.aria.conductor.dashboard.memory;

import io.aria.conductor.dashboard.memory.dto.VaultSourceStatusView;
import io.aria.conductor.dashboard.memory.dto.VaultStatusView;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * QA M2: Memory and Knowledge pages showed no vault state; the only degradation
 * signal lived in raw tool JSON. The status read must state the real configured
 * mode and, for an enabled read path, the real probe outcome — never a
 * fabricated "healthy" when qmd is off, unconfigured or unreachable.
 */
class VaultStatusServiceTest {

    /** Records every probe so the test can assert what was (not) contacted. */
    private static final class RecordingProbe implements VaultStatusService.HealthProbe {
        /** Suffix with the leading dash, e.g. {@code -timeout}; prefix is added by the probe. */
        final List<String> calls = new ArrayList<>();
        String failure;

        RecordingProbe(String failure) {
            this.failure = failure;
        }

        @Override
        public String failureOf(String url, long timeoutMs, String prefix) {
            calls.add(url);
            return failure == null ? null : prefix + failure;
        }
    }

    private static VaultStatusService service(RecordingProbe probe,
                                              boolean memoryEnabled,
                                              boolean knowledgeEnabled,
                                              boolean weknoraEnabled,
                                              String weknoraUrl,
                                              String weknoraToken) {
        return new VaultStatusService(
                memoryEnabled, "http://127.0.0.1:8181", "memory-verified",
                knowledgeEnabled, "http://127.0.0.1:8181", "knowledge-verified",
                weknoraEnabled, weknoraUrl, weknoraToken,
                800, probe);
    }

    @Test
    void reportsDisabledReadPathsWithoutProbingThem() {
        RecordingProbe probe = new RecordingProbe(null);
        VaultStatusView view = service(probe, false, false, false, "", "").status();

        assertThat(view.sources()).hasSize(3);
        assertThat(view.sources())
                .allSatisfy(source -> {
                    assertThat(source.state()).isEqualTo("DISABLED");
                    assertThat(source.reason()).endsWith("-disabled");
                });
        assertThat(probe.calls).isEmpty();
    }

    @Test
    void anEnabledReachableSourceIsAvailableAndAnUnreachableOneKeepsItsReason() {
        RecordingProbe probe = new RecordingProbe(null);
        VaultStatusView view = service(probe, true, false, false, "", "").status();

        VaultSourceStatusView memory = view.sources().get(0);
        assertThat(memory.state()).isEqualTo("AVAILABLE");
        assertThat(memory.reason()).isNull();
        assertThat(memory.collections()).containsExactly("memory-verified");
        assertThat(probe.calls).containsExactly("http://127.0.0.1:8181/health");

        RecordingProbe failing = new RecordingProbe("-timeout");
        VaultSourceStatusView degraded = service(failing, true, false, false, "", "")
                .status().sources().get(0);
        assertThat(degraded.state()).isEqualTo("DEGRADED");
        assertThat(degraded.reason()).isEqualTo("qmd-timeout");
    }

    @Test
    void anEnabledWeKnoraWithoutEndpointOrTokenIsUnconfiguredNotHealthy() {
        RecordingProbe probe = new RecordingProbe(null);
        VaultStatusView view = service(probe, false, false, true, "", "token").status();

        VaultSourceStatusView weknora = view.sources().get(2);
        assertThat(weknora.state()).isEqualTo("UNCONFIGURED");
        assertThat(weknora.reason()).isEqualTo("weknora-unconfigured");
        assertThat(probe.calls).isEmpty();
    }

    @Test
    void probesAreCachedSoPageLoadsDoNotHammerTheVault() {
        RecordingProbe probe = new RecordingProbe(null);
        VaultStatusService service = service(probe, true, false, false, "", "");

        service.status();
        service.status();

        // One probe per enabled source, not one per read.
        assertThat(probe.calls).containsExactly("http://127.0.0.1:8181/health");
    }
}
