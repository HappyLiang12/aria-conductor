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
import io.aria.conductor.execution.workflow.dsl.WorkflowYamlParser;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class RemoteMcpForwardingResolverTest {

    private RemoteMcpServerRepository servers;
    private WorkflowNodeRunRepository nodeRuns;
    private WorkflowRunRepository workflowRuns;
    private WorkflowDefinitionRepository definitions;
    private PackCredentialCipher cipher;
    private RemoteMcpForwardingResolver resolver;

    @BeforeEach
    void setUp() {
        servers = mock(RemoteMcpServerRepository.class);
        nodeRuns = mock(WorkflowNodeRunRepository.class);
        workflowRuns = mock(WorkflowRunRepository.class);
        definitions = mock(WorkflowDefinitionRepository.class);
        cipher = mock(PackCredentialCipher.class);
        resolver = new RemoteMcpForwardingResolver(servers, nodeRuns, workflowRuns, definitions,
                new WorkflowYamlParser(), cipher);
    }

    private RemoteMcpServer server(String id, String name, String header, String encrypted) {
        return RemoteMcpServer.builder()
                .id(id)
                .name(name)
                .endpointUrl("https://" + name + ".example/mcp")
                .transport(RemoteMcpServer.Transport.STREAMABLE_HTTP)
                .authHeaderName(header)
                .authSecretEncrypted(encrypted)
                .enabled(true)
                .build();
    }

    private void seedWorkflowNode(String nodeId, String nodeBody) {
        String yaml = """
                slug: mcp-flow
                name: MCP Flow
                category: CUSTOM
                entry: %s
                nodes:
                  - id: %s
                    %s
                """.formatted(nodeId, nodeId, nodeBody);
        when(nodeRuns.findFirstByAgentRunId(org.mockito.ArgumentMatchers.anyString()))
                .thenReturn(Optional.of(
                        WorkflowNodeRun.builder()
                                .id("node-run-1")
                                .workflowRunId("wf-run-1")
                                .nodeId(nodeId)
                                .kind("AGENT")
                                .status("RUNNING")
                                .build()));
        when(workflowRuns.findById("wf-run-1")).thenReturn(Optional.of(
                WorkflowRun.builder()
                        .id("wf-run-1")
                        .definitionId("def-1")
                        .definitionSlug("slug")
                        .definitionVersion(1)
                        .title("Run")
                        .status("RUNNING")
                        .triggeredBy("USER")
                        .build()));
        when(definitions.findById("def-1")).thenReturn(Optional.of(
                WorkflowDefinition.builder()
                        .id("def-1")
                        .slug("slug")
                        .version(1)
                        .status(WorkflowDefinition.Status.ACTIVE)
                        .name("Workflow")
                        .category(WorkflowDefinition.Category.CUSTOM)
                        .definitionYaml(yaml)
                        .createdBy(WorkflowDefinition.CreatedBy.USER)
                        .build()));
    }

    @Test
    void ariaMainAgentReceivesAllEnabledServersWithDecryptedHeaders() {
        when(servers.findByEnabledTrueOrderByNameAsc()).thenReturn(List.of(
                server("s1", "tools", "Authorization", "enc:token"),
                server("s2", "plain", null, null)));
        when(cipher.decrypt("enc:token")).thenReturn("Bearer host-secret-123");

        List<OrcaHttpClient.RemoteMcpServerConfig> configs =
                resolver.resolveForRun(UUID.randomUUID(), AriaConstants.ARIA_AGENT_ID);

        assertThat(configs).hasSize(2);
        assertThat(configs.get(0).name()).isEqualTo("tools");
        assertThat(configs.get(0).headers()).containsEntry("Authorization", "Bearer host-secret-123");
        assertThat(configs.get(1).headers()).isEmpty();
        assertThat(configs.get(0).toString()).doesNotContain("host-secret-123");
    }

    @Test
    void standardAgentWithoutWorkflowAllowlistReceivesNone() {
        when(servers.findByEnabledTrueOrderByNameAsc())
                .thenReturn(List.of(server("s1", "tools", null, null)));
        when(nodeRuns.findFirstByAgentRunId(org.mockito.ArgumentMatchers.anyString()))
                .thenReturn(Optional.empty());

        assertThat(resolver.resolveForRun(UUID.randomUUID(), UUID.randomUUID())).isEmpty();
    }

    @Test
    void workflowAgentReceivesOnlyAllowlistedEnabledServersByNameOrId() {
        seedWorkflowNode("build", "kind: AGENT\n    agent: worker\n    mcp_servers:\n      - tools\n      - server-id-2\n    next: END");
        when(servers.findByEnabledTrueOrderByNameAsc()).thenReturn(List.of(
                server("s1", "tools", null, null),
                server("server-id-2", "homelab", null, null),
                server("s3", "unlisted", null, null)));

        List<OrcaHttpClient.RemoteMcpServerConfig> configs =
                resolver.resolveForRun(UUID.randomUUID(), UUID.randomUUID());

        assertThat(configs).extracting(OrcaHttpClient.RemoteMcpServerConfig::name)
                .containsExactly("tools", "homelab");
    }

    @Test
    void workflowAgentWithoutAllowlistReceivesNone() {
        seedWorkflowNode("build", "kind: AGENT\n    agent: worker\n    next: END");
        when(servers.findByEnabledTrueOrderByNameAsc())
                .thenReturn(List.of(server("s1", "tools", null, null)));

        assertThat(resolver.resolveForRun(UUID.randomUUID(), UUID.randomUUID())).isEmpty();
    }

    @Test
    void missingWorkflowRunDefinitionOrNodeYieldsNone() {
        when(servers.findByEnabledTrueOrderByNameAsc())
                .thenReturn(List.of(server("s1", "tools", null, null)));
        when(nodeRuns.findFirstByAgentRunId(org.mockito.ArgumentMatchers.anyString()))
                .thenReturn(Optional.of(WorkflowNodeRun.builder()
                        .id("n1").workflowRunId("missing-run").nodeId("build").kind("AGENT").build()));
        when(workflowRuns.findById("missing-run")).thenReturn(Optional.empty());

        assertThat(resolver.resolveForRun(UUID.randomUUID(), UUID.randomUUID())).isEmpty();

        when(workflowRuns.findById("missing-run")).thenReturn(Optional.of(
                WorkflowRun.builder().id("missing-run").definitionId("missing-def")
                        .definitionSlug("s").definitionVersion(1).title("t").status("RUNNING")
                        .triggeredBy("USER").build()));
        when(definitions.findById("missing-def")).thenReturn(Optional.empty());
        assertThat(resolver.resolveForRun(UUID.randomUUID(), UUID.randomUUID())).isEmpty();
    }

    @Test
    void decryptFailureSkipsOnlyTheHeaderAndRepositoryFailureReturnsEmpty() {
        when(nodeRuns.findFirstByAgentRunId(org.mockito.ArgumentMatchers.anyString())).thenReturn(Optional.empty());
        when(servers.findByEnabledTrueOrderByNameAsc()).thenReturn(List.of(
                server("s1", "tools", "Authorization", "enc:broken"),
                server("s2", " ", null, null)));
        when(cipher.decrypt("enc:broken")).thenThrow(new IllegalStateException("bad key"));

        List<OrcaHttpClient.RemoteMcpServerConfig> configs =
                resolver.resolveForRun(UUID.randomUUID(), AriaConstants.ARIA_AGENT_ID);

        assertThat(configs).singleElement()
                .satisfies(config -> assertThat(config.headers()).isEmpty());

        when(servers.findByEnabledTrueOrderByNameAsc()).thenThrow(new IllegalStateException("db down"));
        assertThat(resolver.resolveForRun(UUID.randomUUID(), AriaConstants.ARIA_AGENT_ID)).isEmpty();
    }

    @Test
    void emptyRepositoryAndNullRepositoryReturnEmpty() {
        when(servers.findByEnabledTrueOrderByNameAsc()).thenReturn(List.of());
        assertThat(resolver.resolveForRun(UUID.randomUUID(), AriaConstants.ARIA_AGENT_ID)).isEmpty();

        RemoteMcpForwardingResolver noRepository = new RemoteMcpForwardingResolver(
                null, nodeRuns, workflowRuns, definitions, new WorkflowYamlParser(), cipher);
        assertThat(noRepository.resolveForRun(UUID.randomUUID(), AriaConstants.ARIA_AGENT_ID)).isEmpty();
    }
}
