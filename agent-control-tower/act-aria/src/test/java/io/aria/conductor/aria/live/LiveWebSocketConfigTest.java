package io.aria.conductor.aria.live;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Phase 3.1: the handshake's browser origins come from {@code aria.live.allowed-origin-patterns},
 * and a hello's optional client kind is normalized without ever being refused.
 */
class LiveWebSocketConfigTest {

    @Test
    void configuredOriginPatternsAreSplitTrimmedAndBlanksIgnored() {
        assertThat(LiveWebSocketConfig.allowedOriginPatterns(
                " http://localhost:5173 , ,https://phone.example:8443 "))
                .containsExactly("http://localhost:5173", "https://phone.example:8443");
    }

    @Test
    void aBlankOrAbsentSettingKeepsTheDefaults() {
        String[] defaults = {"http://localhost:*", "http://127.0.0.1:*", "https://*.ts.net"};

        assertThat(LiveWebSocketConfig.allowedOriginPatterns("   ")).containsExactly(defaults);
        assertThat(LiveWebSocketConfig.allowedOriginPatterns(" , ")).containsExactly(defaults);
        assertThat(LiveWebSocketConfig.allowedOriginPatterns(null)).containsExactly(defaults);
    }

    @Test
    void aKnownClientKindIsNormalized() throws Exception {
        assertThat(LiveFrames.client(node("{\"client\":\" WEB \"}"))).isEqualTo("web");
        assertThat(LiveFrames.client(node("{\"client\":\"glasses\"}"))).isEqualTo("glasses");
    }

    @Test
    void anAbsentUnknownOrNonTextualClientIsNull() throws Exception {
        assertThat(LiveFrames.client(node("{\"type\":\"hello\"}"))).isNull();
        assertThat(LiveFrames.client(node("{\"client\":\"toaster\"}"))).isNull();
        assertThat(LiveFrames.client(node("{\"client\":7}"))).isNull();
        assertThat(LiveFrames.client(null)).isNull();
    }

    private static JsonNode node(String json) throws Exception {
        return new ObjectMapper().readTree(json);
    }
}
