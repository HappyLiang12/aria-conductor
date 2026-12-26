package io.aria.conductor.execution.llm;

import com.github.tomakehurst.wiremock.junit5.WireMockRuntimeInfo;
import com.github.tomakehurst.wiremock.junit5.WireMockTest;
import io.aria.conductor.agent.repository.LlmProviderRepository;
import io.aria.conductor.agent.service.SystemConfigService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.List;
import java.util.Optional;

import static com.github.tomakehurst.wiremock.client.WireMock.aResponse;
import static com.github.tomakehurst.wiremock.client.WireMock.post;
import static com.github.tomakehurst.wiremock.client.WireMock.stubFor;
import static com.github.tomakehurst.wiremock.client.WireMock.urlEqualTo;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;

@WireMockTest(httpPort = 0)
@ExtendWith(MockitoExtension.class)
class DefaultLlmClientTest {

    private static final String FAKE_KEY = "sk-test-secret-key-1234567890";

    @Mock private SystemConfigService systemConfigService;
    @Mock private LlmProviderRepository providerRepository;

    private int port;

    @BeforeEach
    void setUp(WireMockRuntimeInfo wm) {
        port = wm.getHttpPort();
        lenient().when(systemConfigService.getInt(eq("llm.request.timeout.seconds"), anyInt(), anyInt(), anyInt()))
                .thenReturn(30);
    }

    @Test
    void httpErrorBodyContainingProviderKeyIsRedactedInTheException() {
        stubFor(post(urlEqualTo("/chat/completions")).willReturn(aResponse()
                .withStatus(401)
                .withBody("{\"error\":\"invalid api key " + FAKE_KEY + "\"}")));
        LlmProperties props = new LlmProperties();
        props.setBaseUrl("http://localhost:" + port);
        props.setApiKey(FAKE_KEY);
        props.setModel("test-model");
        lenient().when(providerRepository.findByActiveTrue()).thenReturn(Optional.empty());
        DefaultLlmClient client = new DefaultLlmClient(props, providerRepository, systemConfigService);
        LlmRequest request = LlmRequest.of("test-model", List.of(LlmMessage.user("hello")), 16);

        assertThatThrownBy(() -> client.complete(request))
                .isInstanceOf(LlmHttpException.class)
                .satisfies(error -> {
                    LlmHttpException http = (LlmHttpException) error;
                    assertThat(http.getStatusCode()).isEqualTo(401);
                    assertThat(http.getResponseBody())
                            .doesNotContain(FAKE_KEY)
                            .contains("[REDACTED]");
                    assertThat(http.getMessage()).doesNotContain(FAKE_KEY);
                });
    }
}
