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
    void sddHomelabUatDeclaresTaskInputQaReportAndEscalationGate() {
        WorkflowYamlParser parser = new WorkflowYamlParser();
        String yaml = StarterWorkflowInitializer.STARTERS.stream()
                .filter(starter -> "sdd-homelab-uat".equals(starter.slug()))
                .findFirst().orElseThrow().yaml();

        WorkflowSpec spec = parser.parseAndValidate(yaml);

        assertThat(spec.inputs()).extracting(InputParamSpec::name)
                .containsExactly("task", "repo_url", "branch");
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
        assertThat(spec.nodes()).extracting(NodeSpec::id)
                .contains("sandbox_dev", "deploy_uat", "qa_verify", "qa_report",
                        "merge_gate", "escalate_gate");
        assertThat(spec.nodes()).filteredOn(node -> "qa_verify".equals(node.id()))
                .flatExtracting(NodeSpec::routes)
                .anySatisfy(route -> {
                    assertThat(route.when()).isEqualTo("output.verdict == 'FAIL'");
                    assertThat(route.gotoTarget()).isEqualTo("sandbox_dev");
                    assertThat(route.maxAttempts()).isEqualTo(3);
                    assertThat(route.onExhausted()).isEqualTo("escalate_gate");
                });
    }

    @Test
    void upgradesAnExistingV1SddStubWithEmptyInputsArrayToV2() {
        assertSddStubUpgrades("[]");
    }

    @Test
    void upgradesAnExistingV1SddStubWithMissingInputsSchemaToV2() {
        assertSddStubUpgrades(null);
    }

    @Test
    void anActiveSddRevisionWithInputsIsNotUpgraded() {
        when(definitions.findBySlugOrderByVersionDesc("sdd-homelab-uat"))
                .thenReturn(List.of(WorkflowDefinition.builder()
                        .id("sdd-v2")
                        .slug("sdd-homelab-uat")
                        .version(2)
                        .status(WorkflowDefinition.Status.ACTIVE)
                        .inputsSchemaJson("[{\"name\":\"task\",\"required\":true}]")
                        .build()));
        when(definitions.findBySlugOrderByVersionDesc(
                org.mockito.ArgumentMatchers.argThat(slug -> !"sdd-homelab-uat".equals(slug))))
                .thenReturn(List.of(WorkflowDefinition.builder()
                        .slug("existing")
                        .status(WorkflowDefinition.Status.ACTIVE)
                        .inputsSchemaJson("[{\"name\":\"x\"}]")
                        .build()));

        assertThat(initializer.seed()).isZero();

        verify(definitionService, never()).createDraft(any(), any(), any(), any(), any(), any());
    }

    private void assertSddStubUpgrades(String inputsSchemaJson) {
        when(definitions.findBySlugOrderByVersionDesc("sdd-homelab-uat"))
                .thenReturn(List.of(WorkflowDefinition.builder()
                        .id("sdd-v1")
                        .slug("sdd-homelab-uat")
                        .version(1)
                        .status(WorkflowDefinition.Status.ACTIVE)
                        .inputsSchemaJson(inputsSchemaJson)
                        .build()));
        when(definitions.findBySlugOrderByVersionDesc(
                org.mockito.ArgumentMatchers.argThat(slug -> !"sdd-homelab-uat".equals(slug))))
                .thenReturn(List.of(WorkflowDefinition.builder()
                        .slug("existing")
                        .status(WorkflowDefinition.Status.ACTIVE)
                        .inputsSchemaJson("[{\"name\":\"x\"}]")
                        .build()));
        when(definitionService.createDraft(eq("sdd-homelab-uat"), any(), any(), any(), any(), any()))
                .thenReturn(WorkflowDefinition.builder()
                        .id("sdd-v2")
                        .slug("sdd-homelab-uat")
                        .version(2)
                        .status(WorkflowDefinition.Status.DRAFT)
                        .build());

        assertThat(initializer.seed()).isEqualTo(1);

        verify(definitionService).createDraft(eq("sdd-homelab-uat"), any(), any(), any(), any(),
                eq(WorkflowDefinition.CreatedBy.ARIA));
        verify(definitionService).publish("sdd-v2");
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
        verify(definitionService).publish("id-pa-daily-brief");
        verify(definitionService).publish("id-sdd-homelab-uat");
        verify(definitionService).publish("id-factory-3d-print");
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
