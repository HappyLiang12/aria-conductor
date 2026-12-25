package io.aria.conductor.app.starter;

import io.aria.conductor.common.model.WorkflowDefinition;
import io.aria.conductor.common.repository.WorkflowDefinitionRepository;
import io.aria.conductor.execution.workflow.dsl.InputParamSpec;
import io.aria.conductor.execution.workflow.dsl.NodeSpec;
import io.aria.conductor.execution.workflow.dsl.WorkflowSpec;
import io.aria.conductor.execution.workflow.dsl.WorkflowYamlParser;
import io.aria.conductor.execution.workflow.engine.WorkflowDefinitionService;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class StarterWorkflowInitializerTest {

    private final WorkflowDefinitionRepository definitions = mock(WorkflowDefinitionRepository.class);
    private final WorkflowDefinitionService definitionService = mock(WorkflowDefinitionService.class);
    private final StarterWorkflowInitializer initializer =
            new StarterWorkflowInitializer(definitions, definitionService);

    @Test
    void everyStarterTemplatePassesTheParserAndTheValidator() {
        WorkflowYamlParser parser = new WorkflowYamlParser();

        assertThat(StarterWorkflowInitializer.STARTERS).hasSize(3);
        assertThat(StarterWorkflowInitializer.STARTERS).allSatisfy(starter ->
                assertThat(parser.parseAndValidate(starter.yaml()).slug())
                        .as("starter %s", starter.slug())
                        .isEqualTo(starter.slug()));
    }

    @Test
    void sddHomelabUatV3DeclaresDraftPrArtifactContextAndFailClosedEscalation() {
        WorkflowYamlParser parser = new WorkflowYamlParser();
        String yaml = StarterWorkflowInitializer.STARTERS.stream()
                .filter(starter -> "sdd-homelab-uat".equals(starter.slug()))
                .findFirst().orElseThrow().yaml();

        WorkflowSpec spec = parser.parseAndValidate(yaml);

        assertThat(yaml)
                .doesNotContain("list_agents")
                .doesNotContain("deploy_uat");
        assertThat(spec.inputs()).extracting(InputParamSpec::name)
                .containsExactly("task", "repo_url", "branch", "uat_url");
        assertThat(spec.inputs()).filteredOn(input -> "task".equals(input.name()))
                .singleElement()
                .satisfies(input -> {
                    assertThat(input.required()).isTrue();
                    assertThat(input.description())
                            .isEqualTo("What feature or bug fix should be implemented?");
                });
        assertThat(spec.inputs()).filteredOn(input -> "branch".equals(input.name()))
                .singleElement()
                .satisfies(input -> assertThat(input.defaultValue()).isEqualTo("main"));
        assertThat(spec.inputs()).filteredOn(input -> "uat_url".equals(input.name()))
                .singleElement()
                .satisfies(input -> {
                    assertThat(input.required()).isFalse();
                    assertThat(input.defaultValue())
                            .isEqualTo("http://aria-frontend:3000");
                });
        assertThat(spec.nodes()).extracting(NodeSpec::id)
                .containsExactly("sandbox_dev", "qa_verify", "qa_report",
                        "merge_gate", "escalate_gate");
        assertThat(spec.nodes()).filteredOn(node -> "sandbox_dev".equals(node.id()))
                .singleElement()
                .satisfies(node -> {
                    assertThat(node.agent()).isEqualTo("dev");
                    assertThat(node.prompt())
                            .contains("gh pr create --draft --base {{inputs.branch}}")
                            .contains("aria-upload <file>")
                            .contains("ARIA_API_URL")
                            .contains("ARIA_WORKFLOW_RUN_ID")
                            .contains("ARIA_NODE_RUN_ID")
                            .doesNotContain("upload_workflow_artifact")
                            .contains("require('playwright')")
                            .contains("NODE_PATH")
                            .contains("{{inputs.uat_url}}")
                            .contains("last text message")
                            .contains("BLOCKED");
                    assertThat(node.routes()).satisfiesExactly(
                            route -> {
                                assertThat(route.when()).isEqualTo("output.status == 'READY'");
                                assertThat(route.gotoTarget()).isEqualTo("qa_verify");
                            },
                            route -> {
                                assertThat(route.when()).isEqualTo("true");
                                assertThat(route.gotoTarget()).isEqualTo("escalate_gate");
                            });
                });
        assertThat(spec.nodes()).filteredOn(node -> "qa_verify".equals(node.id()))
                .singleElement()
                .satisfies(node -> {
                    assertThat(node.agent()).isEqualTo("qa");
                    assertThat(node.prompt())
                            .contains("gh pr view")
                            .contains("gh pr diff")
                            .contains("aria-upload <file>")
                            .contains("ARIA_WORKFLOW_RUN_ID")
                            .doesNotContain("upload_workflow_artifact")
                            .contains("{{nodes.sandbox_dev.output.prUrl}}")
                            .contains("{{nodes.sandbox_dev.output.branch}}")
                            .contains("{{inputs.task}}");
                    assertThat(node.routes()).satisfiesExactly(
                            route -> {
                                assertThat(route.when()).isEqualTo("output.verdict == 'PASS'");
                                assertThat(route.gotoTarget()).isEqualTo("qa_report");
                            },
                            route -> {
                                assertThat(route.when()).isEqualTo("true");
                                assertThat(route.gotoTarget()).isEqualTo("sandbox_dev");
                                assertThat(route.maxAttempts()).isEqualTo(2);
                                assertThat(route.onExhausted()).isEqualTo("escalate_gate");
                            });
                });
        assertThat(spec.nodes()).filteredOn(node -> "qa_report".equals(node.id()))
                .singleElement()
                .satisfies(node -> {
                    assertThat(node.report()).isEqualTo("sdd-qa-summary");
                    assertThat(node.prompt())
                            .contains("Task", "Draft PR", "Branch", "Commit",
                                    "DEV summary", "QA verdict", "QA feedback")
                            .contains("{{nodes.sandbox_dev.output.prUrl}}")
                            .contains("{{nodes.sandbox_dev.output.branch}}")
                            .contains("{{nodes.sandbox_dev.output.commitSha}}")
                            .contains("{{nodes.sandbox_dev.output.summary}}")
                            .contains("{{nodes.qa_verify.output.verdict}}")
                            .contains("{{nodes.qa_verify.output.feedback}}");
                    assertThat(node.next()).isEqualTo("merge_gate");
                });
        assertThat(spec.nodes()).filteredOn(node -> "merge_gate".equals(node.id()))
                .singleElement()
                .satisfies(node -> {
                    assertThat(node.prompt())
                            .contains("{{nodes.sandbox_dev.output.prUrl}}")
                            .contains("{{nodes.qa_report.output.name}}")
                            .contains("Decision Queue")
                            .doesNotContain("{{nodes.qa_report.output.artifactId}}");
                    assertThat(node.gate().title()).isEqualTo("Merge Draft PR: {{inputs.task}}");
                    assertThat(node.gate().riskTier()).isEqualTo("PUSH");
                    assertThat(node.gate().summaryMarkdown())
                            .contains("{{nodes.sandbox_dev.output.summary}}")
                            .contains("{{nodes.qa_verify.output.verdict}}")
                            .doesNotContain("{{nodes.qa_report.output.artifactId}}");
                    assertThat(node.gate().links())
                            .extracting(link -> link.label())
                            .containsExactly("Draft PR", "QA report");
                    assertThat(node.gate().links().get(0).url())
                            .isEqualTo("{{nodes.sandbox_dev.output.prUrl}}");
                    assertThat(node.gate().metrics())
                            .extracting(metric -> metric.label())
                            .containsExactly("Branch", "Commit", "QA verdict");
                    assertThat(node.gate().approveLabel()).isEqualTo("Approve & merge");
                    assertThat(node.gate().rejectLabel()).isEqualTo("Request changes");
                    assertThat(node.gate().approveEffect()).contains("COMPLETED");
                    assertThat(node.gate().rejectEffect()).contains("sandbox_dev");
                });
        assertThat(spec.nodes()).filteredOn(node -> "human_preview".equals(node.id()))
                .isEmpty();
        assertThat(StarterWorkflowInitializer.STARTERS).filteredOn(starter ->
                        "factory-3d-print".equals(starter.slug()))
                .singleElement()
                .satisfies(starter -> {
                    NodeSpec preview = parser.parseAndValidate(starter.yaml()).nodes().stream()
                            .filter(node -> "human_preview".equals(node.id()))
                            .findFirst().orElseThrow();
                    assertThat(preview.gate().title()).isEqualTo("Approve model for dispatch");
                    assertThat(preview.gate().riskTier()).isEqualTo("MEDIUM");
                    assertThat(preview.gate().summaryMarkdown())
                            .contains("{{nodes.vlm_geometry_audit.output.verdict}}");
                    assertThat(preview.gate().metrics()).hasSize(1);
                    assertThat(preview.gate().approveLabel()).isEqualTo("Approve dispatch");
                    assertThat(preview.gate().rejectLabel()).isEqualTo("Reject");
                    assertThat(preview.gate().approveEffect()).contains("dispatch");
                    assertThat(preview.gate().rejectEffect()).contains("not dispatched");
                });
        assertThat(spec.nodes()).filteredOn(node -> "escalate_gate".equals(node.id()))
                .singleElement()
                .satisfies(node -> {
                    assertThat(node.prompt())
                            .contains("{{inputs.task}}")
                            .contains("ends the run")
                            .doesNotContain("{{nodes.qa_report")
                            .doesNotContain("{{nodes.sandbox_dev")
                            .doesNotContain("{{nodes.qa_verify");
                    assertThat(node.routes()).satisfiesExactly(
                            route -> {
                                assertThat(route.when()).isEqualTo("decision == 'APPROVED'");
                                assertThat(route.gotoTarget()).isEqualTo("END");
                            },
                            route -> {
                                assertThat(route.when()).isEqualTo("decision == 'REJECTED'");
                                assertThat(route.gotoTarget()).isEqualTo("END");
                            });
                });
    }

    @Test
    void upgradesAnExistingV2SddRevisionSeededByAriaToV3() {
        when(definitions.findBySlugOrderByVersionDesc("sdd-homelab-uat"))
                .thenReturn(List.of(WorkflowDefinition.builder()
                        .id("sdd-v2")
                        .slug("sdd-homelab-uat")
                        .version(2)
                        .status(WorkflowDefinition.Status.ACTIVE)
                        .createdBy(WorkflowDefinition.CreatedBy.ARIA)
                        .inputsSchemaJson("[{\"name\":\"task\",\"required\":true},"
                                + "{\"name\":\"repo_url\"},{\"name\":\"branch\",\"default\":\"main\"}]")
                        .definitionYaml("slug: sdd-homelab-uat\nentry: sandbox_dev\n")
                        .build()));
        stubOtherSlugsExisting();
        when(definitionService.createDraft(eq("sdd-homelab-uat"), any(), any(), any(), any(), any()))
                .thenReturn(WorkflowDefinition.builder()
                        .id("sdd-v3")
                        .slug("sdd-homelab-uat")
                        .version(3)
                        .status(WorkflowDefinition.Status.DRAFT)
                        .build());

        assertThat(initializer.seed()).isEqualTo(1);

        verify(definitionService).archive("sdd-v2");
        verify(definitionService).createDraft(eq("sdd-homelab-uat"), any(), any(), any(), any(),
                eq(WorkflowDefinition.CreatedBy.ARIA));
        verify(definitionService).publishStarterTemplate("sdd-v3");
    }

    @Test
    void upgradesAnExistingV1SddStubWithEmptyInputsArrayToV3() {
        assertSddStubUpgrades("[]");
    }

    @Test
    void upgradesAnExistingV1SddStubWithMissingInputsSchemaToV3() {
        assertSddStubUpgrades(null);
    }

    @Test
    void upgradesAnExistingAriaSeededV3WithStaleFailOpenYaml() {
        when(definitions.findBySlugOrderByVersionDesc("sdd-homelab-uat"))
                .thenReturn(List.of(WorkflowDefinition.builder()
                        .id("sdd-v3-old")
                        .slug("sdd-homelab-uat")
                        .version(3)
                        .status(WorkflowDefinition.Status.ACTIVE)
                        .createdBy(WorkflowDefinition.CreatedBy.ARIA)
                        .inputsSchemaJson("[{\"name\":\"task\",\"required\":true},"
                                + "{\"name\":\"uat_url\",\"default\":\"http://aria-frontend:3000\"}]")
                        .definitionYaml("slug: sdd-homelab-uat\nroutes: fail-open\n")
                        .build()));
        stubOtherSlugsExisting();
        when(definitionService.createDraft(eq("sdd-homelab-uat"), any(), any(), any(), any(), any()))
                .thenReturn(WorkflowDefinition.builder()
                        .id("sdd-v4")
                        .slug("sdd-homelab-uat")
                        .version(4)
                        .status(WorkflowDefinition.Status.DRAFT)
                        .build());

        assertThat(initializer.seed()).isEqualTo(1);

        verify(definitionService).archive("sdd-v3-old");
        verify(definitionService).createDraft(eq("sdd-homelab-uat"), any(), any(), any(), any(),
                eq(WorkflowDefinition.CreatedBy.ARIA));
        verify(definitionService).publishStarterTemplate("sdd-v4");
    }

    @Test
    void anActiveSddRevisionMatchingTheCurrentStarterYamlIsNotUpgraded() {
        when(definitions.findBySlugOrderByVersionDesc("sdd-homelab-uat"))
                .thenReturn(List.of(WorkflowDefinition.builder()
                        .id("sdd-v3")
                        .slug("sdd-homelab-uat")
                        .version(3)
                        .status(WorkflowDefinition.Status.ACTIVE)
                        .createdBy(WorkflowDefinition.CreatedBy.ARIA)
                        .inputsSchemaJson("[{\"name\":\"task\",\"required\":true},"
                                + "{\"name\":\"uat_url\",\"default\":\"http://aria-frontend:3000\"}]")
                        .definitionYaml(sddStarterYaml())
                        .build()));
        stubOtherSlugsExisting();

        assertThat(initializer.seed()).isZero();

        verify(definitionService, never()).archive(anyString());
        verify(definitionService, never()).createDraft(any(), any(), any(), any(), any(), any());
    }

    private static String sddStarterYaml() {
        return StarterWorkflowInitializer.STARTERS.stream()
                .filter(starter -> "sdd-homelab-uat".equals(starter.slug()))
                .findFirst().orElseThrow().yaml();
    }

    @Test
    void aUserAuthoredLegacySddRevisionIsNotReplaced() {
        when(definitions.findBySlugOrderByVersionDesc("sdd-homelab-uat"))
                .thenReturn(List.of(WorkflowDefinition.builder()
                        .id("sdd-user-v2")
                        .slug("sdd-homelab-uat")
                        .version(2)
                        .status(WorkflowDefinition.Status.ACTIVE)
                        .createdBy(WorkflowDefinition.CreatedBy.USER)
                        .inputsSchemaJson("[{\"name\":\"task\",\"required\":true}]")
                        .build()));
        stubOtherSlugsExisting();

        assertThat(initializer.seed()).isZero();

        verify(definitionService, never()).archive(anyString());
        verify(definitionService, never()).createDraft(any(), any(), any(), any(), any(), any());
    }

    private void assertSddStubUpgrades(String inputsSchemaJson) {
        when(definitions.findBySlugOrderByVersionDesc("sdd-homelab-uat"))
                .thenReturn(List.of(WorkflowDefinition.builder()
                        .id("sdd-v1")
                        .slug("sdd-homelab-uat")
                        .version(1)
                        .status(WorkflowDefinition.Status.ACTIVE)
                        .createdBy(WorkflowDefinition.CreatedBy.ARIA)
                        .inputsSchemaJson(inputsSchemaJson)
                        .build()));
        stubOtherSlugsExisting();
        when(definitionService.createDraft(eq("sdd-homelab-uat"), any(), any(), any(), any(), any()))
                .thenReturn(WorkflowDefinition.builder()
                        .id("sdd-v3")
                        .slug("sdd-homelab-uat")
                        .version(3)
                        .status(WorkflowDefinition.Status.DRAFT)
                        .build());

        assertThat(initializer.seed()).isEqualTo(1);

        verify(definitionService).archive("sdd-v1");
        verify(definitionService).createDraft(eq("sdd-homelab-uat"), any(), any(), any(), any(),
                eq(WorkflowDefinition.CreatedBy.ARIA));
        verify(definitionService).publishStarterTemplate("sdd-v3");
    }

    private void stubOtherSlugsExisting() {
        when(definitions.findBySlugOrderByVersionDesc(
                org.mockito.ArgumentMatchers.argThat(slug -> !"sdd-homelab-uat".equals(slug))))
                .thenReturn(List.of(WorkflowDefinition.builder()
                        .slug("existing")
                        .status(WorkflowDefinition.Status.ACTIVE)
                        .inputsSchemaJson("[{\"name\":\"x\"}]")
                        .build()));
    }

    @Test
    void seedsAndPublishesEveryStarterOnAnEmptyInstall() {
        when(definitions.findBySlugOrderByVersionDesc(anyString())).thenReturn(List.of());
        when(definitionService.createDraft(any(), any(), any(), any(), any(), any()))
                .thenAnswer(invocation -> WorkflowDefinition.builder()
                        .id("id-" + invocation.getArgument(0))
                        .slug(invocation.getArgument(0))
                        .version(1)
                        .name(invocation.getArgument(1))
                        .category(invocation.getArgument(3))
                        .definitionYaml(invocation.getArgument(4))
                        .status(WorkflowDefinition.Status.DRAFT)
                        .build());

        assertThat(initializer.seed()).isEqualTo(3);

        verify(definitionService, times(3)).createDraft(any(), any(), any(), any(), any(),
                eq(WorkflowDefinition.CreatedBy.ARIA));
        verify(definitionService).publishStarterTemplate("id-pa-daily-brief");
        verify(definitionService).publishStarterTemplate("id-sdd-homelab-uat");
        verify(definitionService).publishStarterTemplate("id-factory-3d-print");
    }

    @Test
    void anExistingSlugIsNeverReseeded() {
        when(definitions.findBySlugOrderByVersionDesc("pa-daily-brief"))
                .thenReturn(List.of(WorkflowDefinition.builder().slug("pa-daily-brief").build()));
        when(definitions.findBySlugOrderByVersionDesc(
                org.mockito.ArgumentMatchers.argThat(slug -> !"pa-daily-brief".equals(slug))))
                .thenReturn(List.of());
        when(definitionService.createDraft(any(), any(), any(), any(), any(), any()))
                .thenAnswer(invocation -> WorkflowDefinition.builder()
                        .id("id-" + invocation.getArgument(0))
                        .slug(invocation.getArgument(0))
                        .build());

        assertThat(initializer.seed()).isEqualTo(2);

        verify(definitionService, never()).createDraft(eq("pa-daily-brief"), any(), any(), any(), any(), any());
    }

    @Test
    void aFailingStarterDoesNotAbortTheRest() {
        when(definitions.findBySlugOrderByVersionDesc(anyString())).thenReturn(List.of());
        when(definitionService.createDraft(eq("pa-daily-brief"), any(), any(), any(), any(), any()))
                .thenThrow(new IllegalStateException("parser exploded"));
        when(definitionService.createDraft(
                org.mockito.ArgumentMatchers.argThat(slug -> !"pa-daily-brief".equals(slug)),
                any(), any(), any(), any(), any()))
                .thenAnswer(invocation -> WorkflowDefinition.builder()
                        .id("id-" + invocation.getArgument(0))
                        .slug(invocation.getArgument(0))
                        .build());

        assertThat(initializer.seed()).isEqualTo(2);
    }

    @Test
    void aFullySeededInstallSeedsNothing() {
        when(definitions.findBySlugOrderByVersionDesc(anyString()))
                .thenReturn(List.of(WorkflowDefinition.builder().slug("existing").build()));

        assertThat(initializer.seed()).isZero();
        verify(definitionService, never()).createDraft(any(), any(), any(), any(), any(), any());
    }
}
