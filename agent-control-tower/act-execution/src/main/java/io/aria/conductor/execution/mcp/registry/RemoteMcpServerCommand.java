package io.aria.conductor.execution.mcp.registry;

import io.aria.conductor.common.model.RemoteMcpServer;

/**
 * Create/update payload for a registry entry. On update, {@code null} leaves the
 * existing value untouched; a blank {@code authSecret} keeps the stored secret.
 */
public record RemoteMcpServerCommand(
        String name,
        String endpointUrl,
        RemoteMcpServer.Transport transport,
        String authHeaderName,
        String authSecret,
        Boolean enabled) {
}
