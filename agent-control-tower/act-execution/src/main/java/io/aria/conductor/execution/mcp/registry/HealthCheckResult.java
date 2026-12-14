package io.aria.conductor.execution.mcp.registry;

import java.util.List;

/** Outcome of a registry health probe. */
public record HealthCheckResult(boolean healthy, String error, List<RemoteTool> tools) {
}
