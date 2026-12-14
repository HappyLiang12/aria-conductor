package io.aria.conductor.execution.mcp.registry;

import com.fasterxml.jackson.databind.JsonNode;

/** One tool advertised by a remote MCP server's {@code tools/list}. */
public record RemoteTool(String name, String description, JsonNode inputSchema) {
}
