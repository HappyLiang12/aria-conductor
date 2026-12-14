package io.aria.conductor.execution.mcp;

import java.util.Map;

/**
 * Implemented by the embedded MCP host module ({@code act-mcp}) so the remote gateway
 * in {@code act-execution} can delegate non-dotted tool names without a dependency
 * from {@code act-execution} back to {@code act-mcp}.
 */
public interface BuiltInMcpToolInvoker {

    /** @return the tool result as a JSON document */
    String invoke(String toolName, Map<String, Object> arguments);
}
