package io.aria.conductor.execution.mcp;

import io.aria.conductor.common.AriaConstants;
import io.aria.conductor.execution.runtime.ExecutionSpec;
import io.aria.conductor.execution.runtime.PreparedEnvironment;
import io.aria.conductor.execution.runtime.sandbox.SandboxBind;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.Objects;
import java.util.Optional;
import java.util.UUID;

/**
 * The platform's own MCP endpoint as one run sees it: the run-scoped wiring of
 * {@code mcp.aria-conductor} into a core launch.
 *
 * <p>The gate is the legacy one: only the Aria assistant agent receives the
 * platform MCP, and only while {@code aria.mcp} is enabled. A HOST run dials the
 * backend on loopback; a SANDBOX run may only use the operator's configured
 * sandbox-reachable host — when it is blank the run is left without the platform
 * MCP (a guessed address is never emitted).
 *
 * <p>Phase 1 carries no credential: the endpoint is identified by the plain
 * {@code X-Aria-Run-Id} header the adapters emit, and the unified approval policy
 * governs every call by the run's recorded approval mode and the tool's risk tier.
 *
 * <p>This gate is deliberate for worker/Kanban runs: a card assigned to a
 * non-Aria agent receives no platform MCP tools. To exercise
 * {@code store_knowledge}/{@code remember_fact} through a dispatched card, the
 * card must be assigned the Aria assistant agent, {@code aria.mcp.enabled=true},
 * and a reachable {@code aria.mcp.port}; the qoder bridge must also be built so
 * its worker-MCP flags are consumed.
 */
@Component
public class RunMcpWiring {

    private static final Logger log = LoggerFactory.getLogger(RunMcpWiring.class);

    private final McpProperties mcp;

    public RunMcpWiring(McpProperties mcp) {
        this.mcp = Objects.requireNonNull(mcp, "mcp");
    }

    /** The run's MCP endpoint URL and the run id every call identifies itself with. */
    public record Endpoint(String url, UUID runId) {
    }

    /**
     * The platform MCP endpoint of {@code spec}'s run, or empty when the endpoint
     * is disabled or the run's agent is not the Aria assistant.
     */
    public Optional<Endpoint> forRun(ExecutionSpec spec, PreparedEnvironment environment) {
        Objects.requireNonNull(spec, "spec");
        Objects.requireNonNull(environment, "environment");
        if (!mcp.isEnabled() || !AriaConstants.ARIA_AGENT_ID.equals(spec.agentId())) {
            return Optional.empty();
        }
        String host;
        if (SandboxBind.isSandboxProxy(environment)) {
            host = mcp.getSandboxHostAddress();
            if (host == null || host.isBlank()) {
                log.warn("Run {} is a sandbox placement but aria.mcp.sandbox-host-address is blank: the sandbox"
                        + " host address not configured; run left without the platform MCP (the address is"
                        + " never guessed)", spec.runId());
                return Optional.empty();
            }
        } else {
            host = SandboxBind.loopbackHost();
        }
        String url = "http://" + host + ":" + mcp.getPort() + "/mcp";
        return Optional.of(new Endpoint(url, spec.runId()));
    }
}
