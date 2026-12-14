package io.aria.conductor.execution.mcp.registry;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.common.model.RemoteMcpServer;
import io.aria.conductor.common.repository.RemoteMcpServerRepository;
import io.aria.conductor.execution.credential.PackCredentialCipher;
import io.aria.conductor.execution.mcp.BuiltInMcpToolInvoker;
import io.aria.conductor.execution.mcp.ToolInvocationPort;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;

import java.util.Map;

/**
 * Routes a tool reference: {@code <server>.<tool>} goes to that registry entry's
 * remote server over MCP; an undotted name is delegated to the embedded MCP host when
 * it registers a {@link BuiltInMcpToolInvoker} bean (act-mcp), so this module never
 * needs a compile-time dependency on act-mcp.
 */
@Component
public class RemoteMcpToolGateway implements ToolInvocationPort {

    private final RemoteMcpServerRepository repository;
    private final RemoteMcpClient client;
    private final PackCredentialCipher cipher;
    private final ObjectProvider<BuiltInMcpToolInvoker> builtIns;
    private final ObjectMapper mapper = new ObjectMapper();

    public RemoteMcpToolGateway(RemoteMcpServerRepository repository,
                                RemoteMcpClient client,
                                PackCredentialCipher cipher,
                                ObjectProvider<BuiltInMcpToolInvoker> builtIns) {
        this.repository = repository;
        this.client = client;
        this.cipher = cipher;
        this.builtIns = builtIns;
    }

    @Override
    public String invokeTool(String toolRef, Map<String, Object> arguments) {
        if (toolRef == null || toolRef.isBlank()) {
            throw new IllegalArgumentException("tool reference is required");
        }
        int dot = toolRef.indexOf('.');
        if (dot < 0) {
            return invokeBuiltIn(toolRef, arguments);
        }
        String serverName = toolRef.substring(0, dot);
        String toolName = toolRef.substring(dot + 1);
        if (serverName.isBlank() || toolName.isBlank()) {
            throw new IllegalArgumentException(
                    "tool reference must be '<builtin>' or '<server>.<tool>': " + toolRef);
        }

        RemoteMcpServer server = repository.findByName(serverName)
                .orElseThrow(() -> new RemoteMcpException(
                        "unknown remote MCP server '" + serverName + "'"));
        if (!server.isEnabled()) {
            throw new RemoteMcpException("remote MCP server '" + serverName + "' is disabled");
        }

        String secret = cipher.decrypt(server.getAuthSecretEncrypted());
        RemoteMcpSession session = client.initialize(
                server.getEndpointUrl(), server.getAuthHeaderName(), secret);
        JsonNode result = client.callTool(server.getEndpointUrl(), session.sessionId(),
                server.getAuthHeaderName(), secret, toolName,
                arguments == null ? Map.of() : arguments);
        return result == null ? "{}" : writeJson(result);
    }

    private String invokeBuiltIn(String toolName, Map<String, Object> arguments) {
        BuiltInMcpToolInvoker invoker = builtIns.getIfAvailable();
        if (invoker == null) {
            throw new RemoteMcpException(
                    "no built-in MCP tool invoker is registered for '" + toolName + "'");
        }
        return invoker.invoke(toolName, arguments == null ? Map.of() : arguments);
    }

    private String writeJson(JsonNode value) {
        try {
            return mapper.writeValueAsString(value);
        } catch (JsonProcessingException e) {
            throw new RemoteMcpException("could not encode MCP tool result", e);
        }
    }
}
