package io.aria.conductor.execution.mcp.registry;

import com.fasterxml.jackson.databind.JsonNode;

/**
 * Result of a JSON-RPC {@code initialize} handshake: the session id the server wants
 * echoed on later requests (may be null for stateless servers), and the raw result.
 */
public record RemoteMcpSession(String sessionId, JsonNode result) {
}
