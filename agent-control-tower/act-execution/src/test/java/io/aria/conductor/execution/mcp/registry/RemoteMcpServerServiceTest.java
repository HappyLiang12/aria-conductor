package io.aria.conductor.execution.mcp.registry;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.common.model.RemoteMcpServer;
import io.aria.conductor.common.repository.RemoteMcpServerRepository;
import io.aria.conductor.execution.credential.PackCredentialCipher;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class RemoteMcpServerServiceTest {

    private RemoteMcpServerRepository repository;
    private RemoteMcpClient client;
    private PackCredentialCipher cipher;
    private RemoteMcpServerService service;
    private final ObjectMapper mapper = new ObjectMapper();

    @BeforeEach
    void setUp() {
        repository = mock(RemoteMcpServerRepository.class);
        client = mock(RemoteMcpClient.class);
        cipher = mock(PackCredentialCipher.class);
        when(repository.save(any(RemoteMcpServer.class))).thenAnswer(inv -> inv.getArgument(0));
        service = new RemoteMcpServerService(repository, client, cipher);
    }

    @Test
    void createsAServerWithAnEncryptedSecret() {
        when(repository.existsByName("tools")).thenReturn(false);
        when(cipher.encrypt("secret-token")).thenReturn("enc:secret-token");

        RemoteMcpServer server = service.create(new RemoteMcpServerCommand(
                "tools", "https://mcp.example.test/mcp", RemoteMcpServer.Transport.STREAMABLE_HTTP,
                "Authorization", "secret-token", null));

        assertThat(server.getName()).isEqualTo("tools");
        assertThat(server.getAuthSecretEncrypted()).isEqualTo("enc:secret-token");
        assertThat(server.isEnabled()).isTrue();
        assertThat(server.getHealthStatus()).isEqualTo(RemoteMcpServer.Health.UNKNOWN);
    }

    @Test
    void rejectsDuplicateNamesAndInvalidDefinitions() {
        when(repository.existsByName("tools")).thenReturn(true);
        assertThatThrownBy(() -> service.create(new RemoteMcpServerCommand(
                "tools", "https://mcp.example.test/mcp", RemoteMcpServer.Transport.STREAMABLE_HTTP,
                null, null, null)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("already exists");

        when(repository.existsByName("bad name")).thenReturn(false);
        assertThatThrownBy(() -> service.create(new RemoteMcpServerCommand(
                "bad name", "https://mcp.example.test/mcp", RemoteMcpServer.Transport.STREAMABLE_HTTP,
                null, null, null)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("name");

        assertThatThrownBy(() -> service.create(new RemoteMcpServerCommand(
                "ok", "ftp://nope", RemoteMcpServer.Transport.STREAMABLE_HTTP, null, null, null)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("http");
    }

    @Test
    void updateReencryptsANewSecretAndKeepsTheOldOneWhenOmitted() {
        RemoteMcpServer existing = server("id-1", "enc:old");
        when(repository.findById("id-1")).thenReturn(Optional.of(existing));
        when(repository.existsByName("renamed")).thenReturn(false);
        when(cipher.encrypt("new-token")).thenReturn("enc:new");

        RemoteMcpServer updated = service.update("id-1", new RemoteMcpServerCommand(
                "renamed", "https://mcp.example.test/v2", RemoteMcpServer.Transport.SSE,
                "X-Api-Key", "new-token", false));

        assertThat(updated.getName()).isEqualTo("renamed");
        assertThat(updated.getAuthSecretEncrypted()).isEqualTo("enc:new");
        assertThat(updated.isEnabled()).isFalse();

        RemoteMcpServer keptSecret = service.update("id-1", new RemoteMcpServerCommand(
                "renamed", null, null, null, null, null));
        assertThat(keptSecret.getAuthSecretEncrypted()).isEqualTo("enc:new");
    }

    @Test
    void healthCheckStoresDiscoveredToolsAndMarksUp() {
        RemoteMcpServer existing = server("id-1", "enc:token");
        when(repository.findById("id-1")).thenReturn(Optional.of(existing));
        when(cipher.decrypt("enc:token")).thenReturn("token");
        when(client.initialize("https://mcp.example.test/mcp", "Authorization", "token"))
                .thenReturn(new RemoteMcpSession("sess-1", mapper.createObjectNode()));
        when(client.listTools("https://mcp.example.test/mcp", "sess-1", "Authorization", "token"))
                .thenReturn(List.of(new RemoteTool("echo", "Echo", mapper.createObjectNode())));

        HealthCheckResult result = service.healthCheck("id-1");

        assertThat(result.healthy()).isTrue();
        assertThat(result.tools()).extracting(RemoteTool::name).containsExactly("echo");
        ArgumentCaptor<RemoteMcpServer> saved = ArgumentCaptor.forClass(RemoteMcpServer.class);
        verify(repository).save(saved.capture());
        RemoteMcpServer persisted = saved.getValue();
        assertThat(persisted.getHealthStatus()).isEqualTo(RemoteMcpServer.Health.UP);
        assertThat(persisted.getLastCheckedAt()).isNotNull();
        assertThat(persisted.getDiscoveredToolsJson()).contains("\"echo\"");
    }

    @Test
    void healthCheckMarksDownWhenTheServerFails() {
        RemoteMcpServer existing = server("id-1", "enc:token");
        when(repository.findById("id-1")).thenReturn(Optional.of(existing));
        when(cipher.decrypt("enc:token")).thenReturn("token");
        when(client.initialize(any(), any(), any())).thenThrow(new RemoteMcpException("connection refused"));

        HealthCheckResult result = service.healthCheck("id-1");

        assertThat(result.healthy()).isFalse();
        assertThat(result.error()).contains("connection refused");
        ArgumentCaptor<RemoteMcpServer> saved = ArgumentCaptor.forClass(RemoteMcpServer.class);
        verify(repository).save(saved.capture());
        assertThat(saved.getValue().getHealthStatus()).isEqualTo(RemoteMcpServer.Health.DOWN);
        assertThat(saved.getValue().getLastCheckedAt()).isNotNull();
    }

    @Test
    void togglesEnabledAndDeletes() {
        RemoteMcpServer existing = server("id-1", null);
        when(repository.findById("id-1")).thenReturn(Optional.of(existing));

        service.setEnabled("id-1", false);

        assertThat(existing.isEnabled()).isFalse();
        verify(repository).save(existing);

        service.delete("id-1");
        verify(repository).deleteById("id-1");
    }

    @Test
    void listsAllServers() {
        RemoteMcpServer first = server("a", null);
        RemoteMcpServer second = server("b", null);
        when(repository.findAll()).thenReturn(List.of(first, second));

        assertThat(service.list()).hasSize(2);
    }

    @Test
    void getFailsLoudlyForAMissingServer() {
        when(repository.findById("missing")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.get("missing"))
                .isInstanceOf(RemoteMcpNotFoundException.class)
                .hasMessageContaining("missing");
    }

    @Test
    void rejectsMetadataAndLoopbackEndpoints() {
        when(repository.existsByName("meta")).thenReturn(false);
        assertThatThrownBy(() -> service.create(new RemoteMcpServerCommand(
                "meta", "http://169.254.169.254/latest/meta-data",
                RemoteMcpServer.Transport.STREAMABLE_HTTP, null, null, null)))
                .isInstanceOf(IllegalArgumentException.class);

        setAllowLoopback(service, false);
        when(repository.existsByName("local")).thenReturn(false);
        assertThatThrownBy(() -> service.create(new RemoteMcpServerCommand(
                "local", "http://127.0.0.1:8080/mcp",
                RemoteMcpServer.Transport.STREAMABLE_HTTP, null, null, null)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Loopback");
    }

    @Test
    void healthCheckRejectsAStoredMetadataEndpointWithoutCallingTheClient() {
        RemoteMcpServer existing = RemoteMcpServer.builder()
                .id("id-meta")
                .name("meta")
                .endpointUrl("http://169.254.169.254/latest/meta-data")
                .transport(RemoteMcpServer.Transport.STREAMABLE_HTTP)
                .enabled(true)
                .healthStatus(RemoteMcpServer.Health.UNKNOWN)
                .build();
        when(repository.findById("id-meta")).thenReturn(Optional.of(existing));
        when(cipher.decrypt(any())).thenReturn(null);

        HealthCheckResult result = service.healthCheck("id-meta");

        assertThat(result.healthy()).isFalse();
        assertThat(result.error()).isNotBlank();
        org.mockito.Mockito.verifyNoInteractions(client);
    }

    @Test
    void loopsBackIsBlockedForHealthCheckWhenDisabledAndAllowedWhenEnabled() {
        RemoteMcpServer existing = server("id-loop", "enc:token");
        existing.setEndpointUrl("http://127.0.0.1:8080/mcp");
        when(cipher.decrypt("enc:token")).thenReturn("token");
        when(client.initialize(any(), any(), any()))
                .thenReturn(new RemoteMcpSession("sess-1", mapper.createObjectNode()));
        when(client.listTools(any(), any(), any(), any())).thenReturn(List.of());

        setAllowLoopback(service, false);
        assertThat(service.healthCheck("id-loop").healthy()).isFalse();
        org.mockito.Mockito.verifyNoInteractions(client);

        setAllowLoopback(service, true);
        assertThat(service.healthCheck("id-loop").healthy()).isTrue();
    }

    private static void setAllowLoopback(RemoteMcpServerService target, boolean allow) {
        try {
            java.lang.reflect.Field field = RemoteMcpServerService.class
                    .getDeclaredField("allowLoopbackUrls");
            field.setAccessible(true);
            field.setBoolean(target, allow);
        } catch (ReflectiveOperationException e) {
            throw new RuntimeException(e);
        }
    }

    private RemoteMcpServer server(String id, String encryptedSecret) {
        RemoteMcpServer server = RemoteMcpServer.builder()
                .id(id)
                .name("tools-" + id)
                .endpointUrl("https://mcp.example.test/mcp")
                .transport(RemoteMcpServer.Transport.STREAMABLE_HTTP)
                .authHeaderName("Authorization")
                .authSecretEncrypted(encryptedSecret)
                .enabled(true)
                .healthStatus(RemoteMcpServer.Health.UNKNOWN)
                .build();
        when(repository.findById(id)).thenReturn(Optional.of(server));
        return server;
    }
}
