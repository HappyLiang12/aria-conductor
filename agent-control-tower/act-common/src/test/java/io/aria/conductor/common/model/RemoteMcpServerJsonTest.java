package io.aria.conductor.common.model;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class RemoteMcpServerJsonTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void serializationNeverExposesAuthSecretCiphertext() throws Exception {
        RemoteMcpServer server = RemoteMcpServer.builder()
                .id("srv-1")
                .name("tools")
                .endpointUrl("https://mcp.example.test/mcp")
                .transport(RemoteMcpServer.Transport.STREAMABLE_HTTP)
                .authHeaderName("Authorization")
                .authSecretEncrypted("super-secret-ciphertext")
                .enabled(true)
                .healthStatus(RemoteMcpServer.Health.UNKNOWN)
                .build();

        String json = mapper.writeValueAsString(server);
        JsonNode tree = mapper.readTree(json);

        assertThat(json).doesNotContain("authSecretEncrypted");
        assertThat(json).doesNotContain("super-secret-ciphertext");
        assertThat(tree.path("hasAuthSecret").asBoolean()).isTrue();
    }

    @Test
    void hasAuthSecretIsFalseWhenNoSecretIsStored() throws Exception {
        RemoteMcpServer server = RemoteMcpServer.builder()
                .id("srv-2")
                .name("public-tools")
                .endpointUrl("https://mcp.example.test/mcp")
                .transport(RemoteMcpServer.Transport.SSE)
                .enabled(true)
                .build();

        JsonNode tree = mapper.readTree(mapper.writeValueAsString(server));

        assertThat(tree.path("hasAuthSecret").asBoolean()).isFalse();
        assertThat(tree.has("authSecretEncrypted")).isFalse();
    }
}
