package io.aria.conductor.mcp;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.modelcontextprotocol.common.McpTransportContext;
import org.springframework.ai.chat.model.ToolContext;
import org.springframework.ai.mcp.McpToolUtils;

import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Transport-owned run context of an MCP call (Phase 1: no human authentication).
 *
 * <p>The only identity the platform MCP surface accepts is the run a caller acts
 * for, carried as the optional HTTP header {@code X-Aria-Run-Id} and published
 * into the SDK's transport context by the transport extractors. An absent or
 * malformed header is not an error: it simply yields {@code runId = null}, and
 * the unified tool policy ({@link io.aria.conductor.mcp.tools.ToolApprovalEnforcer})
 * then applies the configured fallback approval mode. Nothing here ever answers
 * 401/403 — authorization is the policy's job, not the transport's.
 *
 * <p>Tool arguments are never a source of identity: the platform's underscore
 * argument namespace is reserved, and callers supplying reserved fields are
 * rejected before the tool runs.
 */
public final class McpActorContext {

    /** Transport-context key the run id is published under. */
    public static final String RUN_ID_KEY = "aria.runId";

    private static final String RESERVED_PREFIX = "_";

    private McpActorContext() {
    }

    /**
     * The run id of the invoking MCP session, or empty when the call carried no
     * {@code X-Aria-Run-Id} header (or a malformed one).
     */
    public static Optional<UUID> findRunId(ToolContext context) {
        if (context == null) {
            return Optional.empty();
        }
        return McpToolUtils.getMcpExchange(context)
                .map(exchange -> exchange.transportContext().get(RUN_ID_KEY))
                .map(McpActorContext::asRunId);
    }

    /** The run id of the call, or {@code null} when none was transported. */
    public static UUID runIdOf(ToolContext context) {
        return findRunId(context).orElse(null);
    }

    /** Parses an {@code X-Aria-Run-Id} header value; invalid or absent yields {@code null}. */
    public static UUID parseRunId(String headerValue) {
        if (headerValue == null || headerValue.isBlank()) {
            return null;
        }
        try {
            return UUID.fromString(headerValue.trim());
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    /** Publishes a run id into a transport context; a call without one stays empty. */
    public static McpTransportContext transportContext(UUID runId) {
        return runId == null
                ? McpTransportContext.EMPTY
                : McpTransportContext.create(Map.of(RUN_ID_KEY, runId));
    }

    /**
     * Rejects caller-supplied identity claims. The {@code _}-prefixed argument
     * namespace is reserved for framework-injected values (e.g. {@code _runId}),
     * so an external caller supplying {@code _runId}, {@code _sessionId} or
     * similar is rejected instead of being interpreted.
     */
    public static void rejectSuppliedIdentity(String rawArgumentsJson, ObjectMapper objectMapper) {
        if (rawArgumentsJson == null || rawArgumentsJson.isBlank()) {
            return;
        }
        JsonNode arguments;
        try {
            arguments = objectMapper.readTree(rawArgumentsJson);
        } catch (Exception e) {
            // Malformed arguments are the transport's validation problem, not an identity claim.
            return;
        }
        if (arguments == null || !arguments.isObject()) {
            return;
        }
        arguments.fieldNames().forEachRemaining(name -> {
            if (name.startsWith(RESERVED_PREFIX)) {
                throw new SecurityException("MCP tool argument '" + name
                        + "' is reserved: identity is transport-owned, not caller-supplied");
            }
        });
    }

    private static UUID asRunId(Object value) {
        if (value instanceof UUID runId) {
            return runId;
        }
        if (value instanceof String text) {
            return parseRunId(text);
        }
        return null;
    }
}
