package io.aria.conductor.execution.mcp.registry;

/** A remote MCP server could not be reached, returned an error, or is not registered. */
public class RemoteMcpException extends RuntimeException {

    public RemoteMcpException(String message) {
        super(message);
    }

    public RemoteMcpException(String message, Throwable cause) {
        super(message, cause);
    }
}
