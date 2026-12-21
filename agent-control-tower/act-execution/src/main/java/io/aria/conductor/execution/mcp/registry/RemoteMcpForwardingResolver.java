package io.aria.conductor.execution.mcp.registry;

import io.aria.conductor.common.AriaConstants;
import io.aria.conductor.common.model.RemoteMcpServer;
import io.aria.conductor.common.model.WorkflowDefinition;
import io.aria.conductor.common.model.WorkflowNodeRun;
import io.aria.conductor.common.model.WorkflowRun;
import io.aria.conductor.common.repository.RemoteMcpServerRepository;
import io.aria.conductor.common.repository.WorkflowDefinitionRepository;
import io.aria.conductor.common.repository.WorkflowNodeRunRepository;
import io.aria.conductor.common.repository.WorkflowRunRepository;
import io.aria.conductor.execution.credential.PackCredentialCipher;
import io.aria.conductor.execution.runtime.core.OrcaHttpClient;
import io.aria.conductor.execution.workflow.dsl.NodeKind;
import io.aria.conductor.execution.workflow.dsl.NodeSpec;
import io.aria.conductor.execution.workflow.dsl.WorkflowSpec;
import io.aria.conductor.execution.workflow.dsl.WorkflowYamlParser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * Resolves which registered remote MCP servers a run's runtime may reach.
 *
 * <p>Dual-track contract: the Aria main agent receives every enabled server; a
 * workflow AGENT node with a non-empty {@code mcp_servers} allowlist receives only
 * the allowlisted enabled servers; every other run receives none. Auth headers are
 * decrypted into the launch payload but never logged.
 */
@Component
public class RemoteMcpForwardingResolver {

    private static final Logger log = LoggerFactory.getLogger(RemoteMcpForwardingResolver.class);

    private final RemoteMcpServerRepository servers;
    private final WorkflowNodeRunRepository workflowNodeRuns;
    private final WorkflowRunRepository workflowRuns;
    private final WorkflowDefinitionRepository workflowDefinitions;
    private final WorkflowYamlParser workflowYamlParser;
    private final PackCredentialCipher cipher;

    public RemoteMcpForwardingResolver(RemoteMcpServerRepository servers,
                                       WorkflowNodeRunRepository workflowNodeRuns,
                                       WorkflowRunRepository workflowRuns,
                                       WorkflowDefinitionRepository workflowDefinitions,
                                       WorkflowYamlParser workflowYamlParser,
                                       PackCredentialCipher cipher) {
        this.servers = servers;
        this.workflowNodeRuns = workflowNodeRuns;
        this.workflowRuns = workflowRuns;
        this.workflowDefinitions = workflowDefinitions;
        this.workflowYamlParser = workflowYamlParser;
        this.cipher = cipher;
    }

    public List<OrcaHttpClient.RemoteMcpServerConfig> resolveForRun(UUID runId, UUID agentId) {
        if (servers == null) {
            return List.of();
        }
        try {
            List<RemoteMcpServer> enabled = servers.findByEnabledTrueOrderByNameAsc();
            if (enabled == null || enabled.isEmpty()) {
                return List.of();
            }
            if (AriaConstants.ARIA_AGENT_ID.equals(agentId)) {
                return enabled.stream()
                        .map(this::toConfig)
                        .filter(java.util.Objects::nonNull)
                        .toList();
            }
            Set<String> allowlist = resolveWorkflowAllowlist(runId);
            if (allowlist.isEmpty()) {
                return List.of();
            }
            return enabled.stream()
                    .filter(server -> server != null
                            && ((server.getName() != null && allowlist.contains(server.getName().trim()))
                                || (server.getId() != null && allowlist.contains(server.getId().trim()))))
                    .map(this::toConfig)
                    .filter(java.util.Objects::nonNull)
                    .toList();
        } catch (RuntimeException e) {
            log.warn("Could not resolve remote MCP servers for run {}: {}",
                    runId, e.getClass().getSimpleName());
            return List.of();
        }
    }

    private Set<String> resolveWorkflowAllowlist(UUID runId) {
        if (runId == null || workflowNodeRuns == null) {
            return Set.of();
        }
        WorkflowNodeRun nodeRun = workflowNodeRuns.findFirstByAgentRunId(runId.toString()).orElse(null);
        if (nodeRun == null || nodeRun.getWorkflowRunId() == null || workflowRuns == null) {
            return Set.of();
        }
        WorkflowRun workflowRun = workflowRuns.findById(nodeRun.getWorkflowRunId()).orElse(null);
        if (workflowRun == null || workflowDefinitions == null) {
            return Set.of();
        }
        WorkflowDefinition definition = workflowDefinitions.findById(workflowRun.getDefinitionId())
                .orElse(null);
        if (definition == null || definition.getDefinitionYaml() == null) {
            return Set.of();
        }
        WorkflowSpec spec = workflowYamlParser.parse(definition.getDefinitionYaml());
        if (spec == null || spec.nodes() == null) {
            return Set.of();
        }
        NodeSpec node = spec.nodes().stream()
                .filter(candidate -> candidate != null
                        && nodeRun.getNodeId() != null
                        && nodeRun.getNodeId().equals(candidate.id()))
                .findFirst()
                .orElse(null);
        if (node == null || node.kind() != NodeKind.AGENT || node.mcpServers() == null) {
            return Set.of();
        }
        return node.mcpServers().stream()
                .filter(entry -> entry != null && !entry.isBlank())
                .map(String::trim)
                .collect(Collectors.toSet());
    }

    private OrcaHttpClient.RemoteMcpServerConfig toConfig(RemoteMcpServer server) {
        if (server == null || server.getName() == null || server.getName().isBlank()
                || server.getEndpointUrl() == null || server.getEndpointUrl().isBlank()) {
            return null;
        }
        Map<String, String> headers = new LinkedHashMap<>();
        String headerName = trimToNull(server.getAuthHeaderName());
        String encrypted = trimToNull(server.getAuthSecretEncrypted());
        if (headerName != null && encrypted != null && cipher != null) {
            try {
                String secret = cipher.decrypt(encrypted);
                if (secret != null && !secret.isBlank()) {
                    headers.put(headerName, secret);
                }
            } catch (RuntimeException e) {
                log.warn("Could not decrypt the auth secret for remote MCP server '{}': {}",
                        server.getName(), e.getClass().getSimpleName());
            }
        }
        return new OrcaHttpClient.RemoteMcpServerConfig(
                server.getName().trim(), server.getEndpointUrl().trim(), headers);
    }

    private static String trimToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }
}
