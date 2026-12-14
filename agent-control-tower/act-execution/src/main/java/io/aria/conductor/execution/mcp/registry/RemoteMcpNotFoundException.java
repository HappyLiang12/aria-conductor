package io.aria.conductor.execution.mcp.registry;

/** The registry has no row with this id. */
public class RemoteMcpNotFoundException extends RuntimeException {

    public RemoteMcpNotFoundException(String serverId) {
        super("remote MCP server not found: " + serverId);
    }
}
