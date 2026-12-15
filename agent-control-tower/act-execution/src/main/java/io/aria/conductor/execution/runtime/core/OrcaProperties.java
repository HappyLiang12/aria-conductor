package io.aria.conductor.execution.runtime.core;

import lombok.Data;
import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;

/**
 * Connection and lifecycle settings of the split Orca execution plane
 * ({@code aria.orca.endpoint}, default {@code http://localhost:19478}). The
 * bridge token is optional shared-secret auth for the control HTTP API; it is
 * never logged or serialized.
 */
@Data
@ConfigurationProperties(prefix = "aria.orca")
public class OrcaProperties {

    /** Base URL of the orca-runtime control server. */
    private String endpoint = "http://localhost:19478";

    /** Platform MCP endpoint passed to each runtime session (e.g. http://aria-backend:8080/mcp). */
    private String mcpUrl = "";

    /** Optional bearer token protecting the runtime control API. */
    private String bridgeToken = "";

    /** Optional persistent workspace folder (e.g. aria-main) for turns that must reuse a workspace. */
    private String persistentFolder = "";

    /** Short timeout of the GET /health readiness probe. */
    private Duration healthTimeout = Duration.ofSeconds(2);

    /** Cache window of the serviceHealthy() probe result. */
    private Duration healthCacheTtl = Duration.ofSeconds(10);

    /** Timeout of ordinary control-plane HTTP requests. */
    private Duration requestTimeout = Duration.ofSeconds(60);

    /** Delay between session status polls while a turn executes. */
    private Duration pollInterval = Duration.ofMillis(500);

    @Override
    public String toString() {
        return "OrcaProperties[endpoint=" + endpoint + ", mcpUrl=" + mcpUrl
                + ", bridgeToken=redacted]";
    }
}
