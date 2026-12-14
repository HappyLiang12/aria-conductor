package io.aria.conductor.execution.mcp;

import java.util.Map;

/**
 * Module-local port the workflow engine calls to invoke a tool by reference. The MCP
 * host module implements the built-in half; {@code act-execution} routes dotted
 * references to remote servers itself.
 */
public interface ToolInvocationPort {

    /**
     * @param toolRef {@code <builtin>} or {@code <server>.<tool>}
     * @param arguments tool arguments (never null in practice; implementations tolerate null)
     * @return the tool result as a JSON document
     */
    String invokeTool(String toolRef, Map<String, Object> arguments);
}
