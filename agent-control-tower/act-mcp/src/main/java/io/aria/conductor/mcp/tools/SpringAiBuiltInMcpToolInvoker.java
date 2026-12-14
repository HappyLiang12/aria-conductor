package io.aria.conductor.mcp.tools;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.execution.mcp.BuiltInMcpToolInvoker;
import io.aria.conductor.execution.mcp.registry.RemoteMcpException;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.method.MethodToolCallbackProvider;
import org.springframework.stereotype.Component;

import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Dispatches an undotted (built-in) Aria MCP tool name to the registered
 * {@link McpTool} beans through their Spring AI {@link ToolCallback}s.
 *
 * <p>Policy is the reviewed {@link ToolPolicyRegistry}, not a naming heuristic:
 * an unclassified name stays gated, and a tool that owns a per-call approval gate
 * (the ask tools) is refused here — a workflow TOOL node cannot silently bypass
 * an operator approval that the MCP endpoint would have raised.
 */
@Component
public class SpringAiBuiltInMcpToolInvoker implements BuiltInMcpToolInvoker {

    private final Map<String, ToolCallback> callbacks;
    private final ToolPolicyRegistry policyRegistry;
    private final ObjectMapper mapper;

    public SpringAiBuiltInMcpToolInvoker(List<McpTool> tools,
                                         ToolPolicyRegistry policyRegistry,
                                         ObjectMapper mapper) {
        this.policyRegistry = policyRegistry;
        this.mapper = mapper;
        this.callbacks = new LinkedHashMap<>();
        if (tools != null && !tools.isEmpty()) {
            ToolCallback[] built = MethodToolCallbackProvider.builder()
                    .toolObjects(tools.toArray())
                    .build()
                    .getToolCallbacks();
            Arrays.stream(built).forEach(callback ->
                    callbacks.putIfAbsent(callback.getToolDefinition().name(), callback));
        }
    }

    @Override
    public String invoke(String toolName, Map<String, Object> arguments) {
        if (toolName == null || toolName.isBlank()) {
            throw new IllegalArgumentException("built-in tool name is required");
        }
        policyRegistry.requireClassified(toolName);
        if (policyRegistry.isApprovalRequired(toolName)) {
            throw new RemoteMcpException("built-in tool '" + toolName
                    + "' requires a per-call operator approval; invoke it through the MCP endpoint");
        }
        ToolCallback callback = callbacks.get(toolName);
        if (callback == null) {
            throw new RemoteMcpException("built-in MCP tool is not registered: " + toolName);
        }
        try {
            String input = mapper.writeValueAsString(
                    arguments == null ? Map.of() : arguments);
            String result = callback.call(input);
            return result == null ? "{}" : result;
        } catch (JsonProcessingException e) {
            throw new RemoteMcpException("could not encode arguments for built-in tool '"
                    + toolName + "'", e);
        } catch (SecurityException e) {
            throw e;
        } catch (RemoteMcpException e) {
            throw e;
        } catch (RuntimeException e) {
            throw new RemoteMcpException("built-in MCP tool '" + toolName + "' failed: "
                    + e.getMessage(), e);
        }
    }
}
