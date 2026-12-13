package io.aria.conductor.mcp;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.execution.mcp.McpProperties;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.mcp.tools.McpTool;
import io.aria.conductor.mcp.tools.ToolApprovalEnforcer;
import io.aria.conductor.mcp.tools.ToolResponses;
import io.modelcontextprotocol.common.McpTransportContext;
import io.modelcontextprotocol.json.jackson2.JacksonMcpJsonMapper;
import io.modelcontextprotocol.server.McpServer;
import io.modelcontextprotocol.server.McpSyncServer;
import io.modelcontextprotocol.server.transport.WebMvcSseServerTransportProvider;
import io.modelcontextprotocol.server.transport.WebMvcStreamableServerTransportProvider;
import io.modelcontextprotocol.spec.McpSchema;
import org.springframework.ai.chat.model.ToolContext;
import org.springframework.ai.mcp.McpToolUtils;
import org.springframework.ai.mcp.server.autoconfigure.McpServerProperties;
import org.springframework.ai.tool.ToolCallback;
import org.springframework.ai.tool.ToolCallbackProvider;
import org.springframework.ai.tool.definition.ToolDefinition;
import org.springframework.ai.tool.metadata.ToolMetadata;
import org.springframework.ai.tool.method.MethodToolCallbackProvider;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.function.RouterFunction;
import org.springframework.web.servlet.function.ServerRequest;
import org.springframework.web.servlet.function.ServerResponse;

import java.util.Arrays;
import java.util.List;
import java.util.UUID;

/**
 * Backend-embedded MCP endpoint. The starter's own auto-configuration serves the
 * SSE protocol; this configuration gates it behind aria.mcp.enabled (yml maps
 * spring.ai.mcp.server.enabled to the same placeholder), hosts the
 * tool-registration helper, and additionally wires the streamable-HTTP transport
 * at /mcp.
 * Transport note (verified from spring-ai-autoconfigure-mcp-server 1.0.9 metadata): this starter serves SSE only (sse-endpoint/sse-message-endpoint; no streamable protocol key). Spec §3 fallback: opencode's remote MCP client speaks streamable HTTP ONLY (live-verified: 404 on /mcp, no SSE fallback), so the SDK's
 * {@code WebMvcStreamableServerTransportProvider} (present in mcp-spring-webmvc
 * 0.18.3 but unwired by 1.0.9 autoconfigure) is wired manually here, following
 * Spring AI 1.1's own wiring
 * (https://github.com/spring-projects/spring-ai/blob/main/auto-configurations/mcp/spring-ai-autoconfigure-mcp-server-webmvc/src/main/java/org/springframework/ai/mcp/server/webmvc/autoconfigure/McpServerStreamableHttpWebMvcAutoConfiguration.java):
 * provider bean + {@code RouterFunction} bean from {@code getRouterFunction()} +
 * a second {@code McpSyncServer} built with {@code McpServer.sync(streamableProvider)}.
 * Both transports coexist: SSE (GET /sse + POST /mcp/message) stays auto-wired;
 * the audit aspect fires in-process either way (both paths invoke the same
 * proxied {@link McpTool} beans via {@code ToolCallback.call}).
 *
 * <p>Phase 1 replaces human authentication with run context: both transport
 * context extractors read the optional {@code X-Aria-Run-Id} header into the
 * SDK transport context ({@link McpActorContext}), and every registered
 * callback passes through the unified policy
 * ({@link ToolApprovalEnforcer}): {@code READ} executes immediately,
 * {@code WRITE} gates only in {@code ASK}, {@code DESTRUCTIVE} gates in
 * {@code ASK}/{@code AUTO} and executes in {@code FULL}. A malformed or absent
 * header never answers 401/403; it simply means the call acts without a run and
 * the configured fallback mode ({@code aria.approvals.default-mode}) applies.
 * Caller-supplied reserved {@code _*}-prefixed identity fields are still
 * rejected before the tool runs.
 */
@Configuration
@ConditionalOnProperty(prefix = "aria.mcp", name = "enabled", havingValue = "true", matchIfMissing = true)
public class McpServerConfig {

    /** The optional run-context header every run-owned core sends. */
    public static final String RUN_ID_HEADER = "X-Aria-Run-Id";

    private final List<McpTool> mcpTools;
    private final ObjectMapper objectMapper;
    private final ToolApprovalEnforcer approvals;
    private final McpProperties properties;
    private final ApprovalRepository approvalRepository;

    public McpServerConfig(List<McpTool> mcpTools, ObjectMapper objectMapper,
                           ToolApprovalEnforcer approvals, McpProperties properties,
                           ApprovalRepository approvalRepository) {
        this.mcpTools = mcpTools;
        this.objectMapper = objectMapper;
        this.approvals = approvals;
        this.properties = properties;
        this.approvalRepository = approvalRepository;
    }

    /**
     * spring-ai 1.0.9's MCP server auto-configuration consumes ToolCallback /
     * ToolCallbackProvider beans only — @Tool-annotated tool beans are NOT
     * auto-discovered. Every {@link McpTool} bean is bridged into one provider,
     * so new tool modules register by implementing the marker (Task 7: knowledge
     * + approval tools) without touching this configuration. Each callback is
     * wrapped so a caller cannot smuggle identity through tool arguments and so
     * the unified approval policy runs before the tool.
     */
    @Bean
    public ToolCallbackProvider ariaToolCallbackProvider() {
        ToolCallback[] callbacks = MethodToolCallbackProvider.builder()
                .toolObjects(mcpTools.toArray())
                .build()
                .getToolCallbacks();
        return ToolCallbackProvider.from(Arrays.stream(callbacks).map(this::governed).toList());
    }

    /**
     * Streamable-HTTP MCP transport at /mcp (GET establishes the response stream,
     * POST carries messages) — the endpoint a run-owned core negotiates. The
     * jsonMapper mirrors the SSE autoconfiguration's ObjectMapper injection so
     * both transports serialize identically; the contextExtractor publishes the
     * optional run id of the {@code X-Aria-Run-Id} header.
     */
    @Bean
    public WebMvcStreamableServerTransportProvider ariaStreamableTransportProvider() {
        return WebMvcStreamableServerTransportProvider.builder()
                .jsonMapper(new JacksonMcpJsonMapper(objectMapper))
                .mcpEndpoint("/mcp")
                .contextExtractor(this::runTransportContext)
                .build();
    }

    /**
     * Explicit SSE transport with the same run-context extractor. Declaring it (a
     * {@code McpServerTransportProvider}) makes the 1.0.9 webmvc auto-configuration
     * back off entirely, so its RouterFunction is re-declared below; the
     * auto-configured {@code mcpSyncServer} consumes this provider, keeping the
     * SSE tool surface identical.
     */
    @Bean
    public WebMvcSseServerTransportProvider ariaSseTransportProvider(McpServerProperties serverProperties) {
        return WebMvcSseServerTransportProvider.builder()
                .jsonMapper(new JacksonMcpJsonMapper(objectMapper))
                .baseUrl(serverProperties.getBaseUrl())
                .sseEndpoint(serverProperties.getSseEndpoint())
                .messageEndpoint(serverProperties.getSseMessageEndpoint())
                .contextExtractor(this::runTransportContext)
                .build();
    }

    /**
     * Exposes the streamable transport's routes to Spring MVC (RouterFunction
     * mapping) — same registration pattern as the SSE router the 1.0.9
     * autoconfigure declares.
     */
    @Bean
    public RouterFunction<ServerResponse> ariaStreamableMcpRouterFunction(
            WebMvcStreamableServerTransportProvider ariaStreamableTransportProvider) {
        return ariaStreamableTransportProvider.getRouterFunction();
    }

    /** SSE routes (GET /sse + POST /mcp/message) for the explicit SSE provider. */
    @Bean
    public RouterFunction<ServerResponse> ariaSseMcpRouterFunction(
            WebMvcSseServerTransportProvider ariaSseTransportProvider) {
        return ariaSseTransportProvider.getRouterFunction();
    }

    /**
     * Streamable-path MCP server, built from the SAME {@link McpTool} callbacks
     * as the auto-wired SSE server. Tool adaptation uses
     * {@code McpToolUtils.toSyncToolSpecification(ToolCallback)} — the exact
     * adapter Spring AI's own autoconfigure applies to ToolCallbackProviders
     * (https://github.com/spring-projects/spring-ai/blob/v1.1.8/mcp/common/src/main/java/org/springframework/ai/mcp/McpToolUtils.java;
     * identical method ships in 1.0.9's spring-ai-mcp). The SSE
     * autoconfigure's {@code mcpSyncServer} bean is NOT conditional on this bean
     * (v1.0.9 guards it only by server type=SYNC), so both servers coexist.
     */
    @Bean
    public McpSyncServer ariaStreamableMcpServer(WebMvcStreamableServerTransportProvider ariaStreamableTransportProvider,
                                                 ToolCallbackProvider ariaToolCallbackProvider) {
        List<ToolCallback> callbacks = List.of(ariaToolCallbackProvider.getToolCallbacks());
        return McpServer.sync(ariaStreamableTransportProvider)
                .serverInfo("aria-conductor", "0.1.0")
                .capabilities(McpSchema.ServerCapabilities.builder().tools(true).build())
                .tools(McpToolUtils.toSyncToolSpecification(callbacks))
                .build();
    }

    /**
     * Transport-context extractor for both MCP transports: publishes the optional
     * {@code X-Aria-Run-Id} run context. An absent or malformed value publishes
     * nothing and is never an authentication failure.
     */
    private McpTransportContext runTransportContext(ServerRequest request) {
        UUID runId = McpActorContext.parseRunId(request.headers().firstHeader(RUN_ID_HEADER));
        return McpActorContext.transportContext(runId);
    }

    /**
     * Applies the unified approval policy before delegating, and rejects
     * caller-supplied identity claims: the reserved {@code _}-prefixed argument
     * namespace is framework-owned.
     */
    private ToolCallback governed(ToolCallback delegate) {
        ToolDefinition definition = delegate.getToolDefinition();
        String toolName = definition.name();
        return new ToolCallback() {
            @Override
            public ToolDefinition getToolDefinition() {
                return definition;
            }

            @Override
            public ToolMetadata getToolMetadata() {
                return delegate.getToolMetadata();
            }

            @Override
            public String call(String toolInput) {
                return enforcedCall(toolName, delegate, toolInput, null);
            }

            @Override
            public String call(String toolInput, ToolContext toolContext) {
                return enforcedCall(toolName, delegate, toolInput, toolContext);
            }
        };
    }

    private String enforcedCall(String toolName, ToolCallback delegate, String toolInput,
                                ToolContext toolContext) {
        McpActorContext.rejectSuppliedIdentity(toolInput, objectMapper);
        UUID runId = McpActorContext.runIdOf(toolContext);
        // A run in ASK/AUTO would otherwise block on the meta-approval gate raised
        // for its own decide_approval call before ever reaching ApprovalTools'
        // anti-deadlock guard. Refuse self-decisions here so the run cannot deadlock
        // on its own gate.
        if ("decide_approval".equals(toolName) && runId != null) {
            UUID approvalId = parseApprovalId(toolInput);
            if (approvalId != null
                    && approvalRepository.findById(approvalId).map(Approval::getRunId).filter(runId::equals).isPresent()) {
                return ToolResponses.error("FORBIDDEN",
                        "Run " + runId + " cannot decide its own approval gate " + approvalId
                                + "; another caller must decide it",
                        null, properties.isDebug());
            }
        }
        try {
            approvals.enforce(toolName, runId, toolInput == null ? "" : toolInput);
        } catch (SecurityException e) {
            return ToolResponses.error("FORBIDDEN", e.getMessage(), e, properties.isDebug());
        }
        return toolContext == null ? delegate.call(toolInput) : delegate.call(toolInput, toolContext);
    }

    /** The approvalId argument of a decide_approval payload; null when absent or unparseable. */
    private UUID parseApprovalId(String toolInput) {
        if (toolInput == null || toolInput.isBlank()) {
            return null;
        }
        try {
            JsonNode node = objectMapper.readTree(toolInput).get("approvalId");
            return node == null || node.isNull() ? null : UUID.fromString(node.asText());
        } catch (Exception e) {
            // Malformed input is left to the tool's own validation.
            return null;
        }
    }
}
