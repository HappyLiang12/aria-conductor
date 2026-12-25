package io.aria.conductor.execution.credential;

import io.aria.conductor.common.model.CoreCredential;
import io.aria.conductor.execution.repository.CoreCredentialRepository;
import io.aria.conductor.execution.runtime.SecretBundle;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.AdditionalAnswers.returnsFirstArg;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class CoreCredentialServiceTest {

    private static final String SECRET = "pat-secret-value-1234";

    private final CoreCredentialRepository repository = mock(CoreCredentialRepository.class);
    private final CoreCredentialService service =
            new CoreCredentialService(repository, Clock.systemUTC());

    @BeforeEach
    void saveReturnsWhatWasGiven() {
        when(repository.save(any())).then(returnsFirstArg());
    }

    @Test
    void resolveReturnsSecretBundleForTheFrozenReference() {
        org.mockito.ArgumentCaptor<CoreCredential> saved =
                org.mockito.ArgumentCaptor.forClass(CoreCredential.class);
        service.put(CoreCredentialService.QODER_CORE_ID, SECRET);
        verify(repository).save(saved.capture());
        when(repository.findById(CoreCredentialService.QODER_CORE_ID))
                .thenReturn(Optional.of(saved.getValue()));

        SecretBundle bundle = service.resolve("qoder:operator");

        assertThat(bundle.reference()).isEqualTo("qoder:operator");
        assertThat(bundle.environment())
                .containsEntry("QODER_PERSONAL_ACCESS_TOKEN", SECRET);
        assertThat(bundle.toString()).doesNotContain(SECRET);
    }

    @Test
    void resolveOfMissingCredentialFailsAdmissionLoudlyWithTheProvisioningPath() {
        // F1: the fix is a preflight/hint one -- the qoder CLI's own login on this
        // machine is not adopted, so the hint says so instead of leaving the operator
        // to wonder why a logged-in CLI still cannot start a run.
        assertThatThrownBy(() -> service.resolve("qoder:operator"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Qoder runtime credential is not configured (qoder:operator)."
                        + " Save a Qoder personal access token in Configure > LLM Providers"
                        + " > Qoder runtime credential (API: PUT /api/v1/cores/qoder/credential),"
                        + " then re-dispatch the run."
                        + " A qoder CLI login on this machine is not adopted automatically: the"
                        + " platform sends the saved token itself, so save it once even when the CLI"
                        + " already works here.");
    }

    @Test
    void metadataIsMaskedAndNeverCarriesTheValue() {
        org.mockito.ArgumentCaptor<CoreCredential> saved =
                org.mockito.ArgumentCaptor.forClass(CoreCredential.class);
        service.put(CoreCredentialService.QODER_CORE_ID, SECRET);
        verify(repository).save(saved.capture());
        when(repository.findById(CoreCredentialService.QODER_CORE_ID))
                .thenReturn(Optional.of(saved.getValue()));

        CoreCredentialService.MaskedMetadata metadata = service.metadata("qoder");

        assertThat(metadata.configured()).isTrue();
        assertThat(metadata.maskedSecret()).isEqualTo("****1234");
        assertThat(metadata.toString()).doesNotContain(SECRET);
    }

    @Test
    void putRejectsBlankValuesAndUnknownCores() {
        assertThatThrownBy(() -> service.put("qoder", "  "))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.put("opencode", SECRET))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Unsupported core");
    }

    @Test
    void tryResolveValueReturnsTheStoredCredentialWithoutThrowing() {
        org.mockito.ArgumentCaptor<CoreCredential> saved =
                org.mockito.ArgumentCaptor.forClass(CoreCredential.class);
        service.put(CoreCredentialService.QODER_CORE_ID, SECRET);
        verify(repository).save(saved.capture());
        when(repository.findById(CoreCredentialService.QODER_CORE_ID))
                .thenReturn(Optional.of(saved.getValue()));

        assertThat(service.tryResolveValue("qoder")).contains(SECRET);
        assertThat(service.tryResolve("qoder:operator"))
                .get()
                .satisfies(bundle -> {
                    assertThat(bundle.reference()).isEqualTo("qoder:operator");
                    assertThat(bundle.environment())
                            .containsEntry(CoreCredentialService.QODER_ENVIRONMENT_VARIABLE, SECRET);
                });
    }

    @Test
    void tryResolveValueReturnsEmptyWhenMissingUnsupportedBlankOrUnreadable() {
        when(repository.findById(CoreCredentialService.QODER_CORE_ID)).thenReturn(Optional.empty());
        assertThat(service.tryResolveValue("qoder")).isEmpty();
        assertThat(service.tryResolve("qoder:operator")).isEmpty();
        assertThat(service.tryResolve(null)).isEmpty();
        assertThat(service.tryResolve("  ")).isEmpty();
        assertThat(service.tryResolveValue("opencode")).isEmpty();
        assertThat(service.tryResolveValue(null)).isEmpty();
        assertThat(service.tryResolveValue("  ")).isEmpty();

        CoreCredential blank = CoreCredential.builder()
                .coreId("qoder")
                .environmentVariable(CoreCredentialService.QODER_ENVIRONMENT_VARIABLE)
                .value("   ")
                .build();
        when(repository.findById(CoreCredentialService.QODER_CORE_ID))
                .thenReturn(Optional.of(blank));
        assertThat(service.tryResolveValue("qoder")).isEmpty();

        when(repository.findById(CoreCredentialService.QODER_CORE_ID))
                .thenThrow(new IllegalStateException("credential store unavailable"));
        assertThat(service.tryResolveValue("qoder")).isEmpty();
        assertThat(service.tryResolve("qoder:operator")).isEmpty();
    }

    @Test
    void deleteRemovesTheRow() {
        service.put(CoreCredentialService.QODER_CORE_ID, SECRET);

        service.delete(CoreCredentialService.QODER_CORE_ID);

        org.mockito.Mockito.verify(repository).deleteById("qoder");
    }
}
