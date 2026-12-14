package io.aria.conductor.execution.mcp.registry;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.common.model.RemoteMcpServer;
import io.aria.conductor.common.repository.RemoteMcpServerRepository;
import io.aria.conductor.execution.credential.PackCredentialCipher;
import org.springframework.stereotype.Service;

import java.net.URI;
import java.time.Instant;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Registry of remote MCP servers: CRUD, enable/disable, and a health probe that runs
 * the JSON-RPC {@code initialize} + {@code tools/list} handshake and caches the
 * discovered tool list. The auth secret is encrypted at rest with the same cipher the
 * pack credentials use.
 */
@Service
public class RemoteMcpServerService {

    private static final Pattern SERVER_NAME = Pattern.compile("^[A-Za-z0-9_-]{1,120}$");

    private final RemoteMcpServerRepository repository;
    private final RemoteMcpClient client;
    private final PackCredentialCipher cipher;
    private final ObjectMapper mapper = new ObjectMapper();

    public RemoteMcpServerService(RemoteMcpServerRepository repository,
                                  RemoteMcpClient client,
                                  PackCredentialCipher cipher) {
        this.repository = repository;
        this.client = client;
        this.cipher = cipher;
    }

    public List<RemoteMcpServer> list() {
        return repository.findAll();
    }

    public RemoteMcpServer get(String id) {
        return repository.findById(id).orElseThrow(() -> new RemoteMcpNotFoundException(id));
    }

    public RemoteMcpServer create(RemoteMcpServerCommand command) {
        String name = requireName(command.name());
        if (repository.existsByName(name)) {
            throw new IllegalArgumentException("remote MCP server name already exists: " + name);
        }
        String endpoint = requireEndpoint(command.endpointUrl());
        if (command.transport() == null) {
            throw new IllegalArgumentException("remote MCP server transport is required");
        }
        return repository.save(RemoteMcpServer.builder()
                .name(name)
                .endpointUrl(endpoint)
                .transport(command.transport())
                .authHeaderName(blankToNull(command.authHeaderName()))
                .authSecretEncrypted(encrypt(command.authSecret()))
                .enabled(command.enabled() == null || command.enabled())
                .healthStatus(RemoteMcpServer.Health.UNKNOWN)
                .build());
    }

    public RemoteMcpServer update(String id, RemoteMcpServerCommand command) {
        RemoteMcpServer server = get(id);
        if (command.name() != null && !command.name().equals(server.getName())) {
            String name = requireName(command.name());
            if (repository.existsByName(name)) {
                throw new IllegalArgumentException("remote MCP server name already exists: " + name);
            }
            server.setName(name);
        }
        if (command.endpointUrl() != null) {
            server.setEndpointUrl(requireEndpoint(command.endpointUrl()));
        }
        if (command.transport() != null) {
            server.setTransport(command.transport());
        }
        if (command.authHeaderName() != null) {
            server.setAuthHeaderName(blankToNull(command.authHeaderName()));
        }
        if (command.authSecret() != null && !command.authSecret().isBlank()) {
            server.setAuthSecretEncrypted(encrypt(command.authSecret()));
        }
        if (command.enabled() != null) {
            server.setEnabled(command.enabled());
        }
        return repository.save(server);
    }

    public RemoteMcpServer setEnabled(String id, boolean enabled) {
        RemoteMcpServer server = get(id);
        server.setEnabled(enabled);
        return repository.save(server);
    }

    public void delete(String id) {
        repository.deleteById(id);
    }

    /** The cached {@code tools/list} result of the last successful health probe. */
    public List<RemoteTool> tools(String id) {
        RemoteMcpServer server = get(id);
        String cached = server.getDiscoveredToolsJson();
        if (cached == null || cached.isBlank()) {
            return List.of();
        }
        try {
            return mapper.readValue(cached, new TypeReference<List<RemoteTool>>() { });
        } catch (JsonProcessingException e) {
            throw new RemoteMcpException("could not decode cached MCP tool list", e);
        }
    }

    public HealthCheckResult healthCheck(String id) {
        RemoteMcpServer server = get(id);
        String secret = cipher.decrypt(server.getAuthSecretEncrypted());
        try {
            RemoteMcpSession session = client.initialize(
                    server.getEndpointUrl(), server.getAuthHeaderName(), secret);
            List<RemoteTool> tools = client.listTools(
                    server.getEndpointUrl(), session.sessionId(), server.getAuthHeaderName(), secret);
            server.setDiscoveredToolsJson(writeJson(tools));
            server.setHealthStatus(RemoteMcpServer.Health.UP);
            server.setLastCheckedAt(Instant.now());
            repository.save(server);
            return new HealthCheckResult(true, null, tools);
        } catch (RuntimeException e) {
            server.setHealthStatus(RemoteMcpServer.Health.DOWN);
            server.setLastCheckedAt(Instant.now());
            repository.save(server);
            return new HealthCheckResult(false, e.getMessage(), List.of());
        }
    }

    private String encrypt(String secret) {
        if (secret == null || secret.isBlank()) {
            return null;
        }
        return cipher.encrypt(secret);
    }

    private String writeJson(Object value) {
        try {
            return mapper.writeValueAsString(value);
        } catch (JsonProcessingException e) {
            throw new RemoteMcpException("could not encode discovered MCP tools", e);
        }
    }

    private static String requireName(String name) {
        if (name == null || !SERVER_NAME.matcher(name).matches()) {
            throw new IllegalArgumentException(
                    "remote MCP server name must match [A-Za-z0-9_-]{1,120}: " + name);
        }
        return name;
    }

    private static String requireEndpoint(String endpointUrl) {
        if (endpointUrl == null || endpointUrl.isBlank()) {
            throw new IllegalArgumentException("remote MCP server endpoint is required");
        }
        URI uri;
        try {
            uri = URI.create(endpointUrl);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException(
                    "remote MCP server endpoint must be an absolute http(s) URL: " + endpointUrl);
        }
        String scheme = uri.getScheme();
        boolean httpScheme = "http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme);
        if (!httpScheme || uri.getHost() == null) {
            throw new IllegalArgumentException(
                    "remote MCP server endpoint must be an absolute http(s) URL: " + endpointUrl);
        }
        return endpointUrl;
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value;
    }
}
