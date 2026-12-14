package io.aria.conductor.dashboard.workflow;

import io.aria.conductor.common.model.WorkflowDefinition;
import io.aria.conductor.execution.workflow.engine.WorkflowDefinitionService;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class WorkflowDefinitionControllerTest {

    private final WorkflowDefinitionService service = mock(WorkflowDefinitionService.class);
    private final WorkflowDefinitionController controller = new WorkflowDefinitionController(service);

    @Test
    void createReturns201() {
        WorkflowDefinition definition = definition("id-1");
        when(service.createDraft(eq("quote"), eq("Quote"), eq("desc"),
                eq(WorkflowDefinition.Category.PA), eq("yaml"), eq(WorkflowDefinition.CreatedBy.USER)))
                .thenReturn(definition);

        var response = controller.create(new WorkflowDefinitionController.CreateWorkflowRequest(
                "quote", "Quote", "desc", "PA", "yaml", null));

        assertThat(response.getStatusCode().value()).isEqualTo(201);
        assertThat(response.getBody()).isSameAs(definition);
    }

    @Test
    void listGetUpdateDeleteValidatePublishArchiveDelegate() {
        WorkflowDefinition definition = definition("id-1");
        when(service.listAll("PA", "DRAFT")).thenReturn(List.of(definition));
        when(service.getById("id-1")).thenReturn(definition);
        when(service.updateDraft(eq("id-1"), eq("N"), eq("D"),
                eq(WorkflowDefinition.Category.DEV), eq("yaml"))).thenReturn(definition);
        when(service.validateDefinition("id-1"))
                .thenReturn(new WorkflowDefinitionService.ValidationResult(true, List.of()));
        when(service.validateYaml("yaml"))
                .thenReturn(new WorkflowDefinitionService.ValidationResult(false, List.of("bad")));
        when(service.publish("id-1")).thenReturn(definition);
        when(service.archive("id-1")).thenReturn(definition);

        assertThat(controller.list("PA", "DRAFT").getBody()).containsExactly(definition);
        assertThat(controller.get("id-1").getBody()).isSameAs(definition);
        assertThat(controller.update("id-1", new WorkflowDefinitionController.UpdateWorkflowRequest(
                "N", "D", "DEV", "yaml")).getBody()).isSameAs(definition);
        assertThat(controller.validate("id-1").getBody().valid()).isTrue();
        assertThat(controller.validateYaml(
                new WorkflowDefinitionController.ValidateYamlRequest("yaml")).getBody().errors())
                .containsExactly("bad");
        assertThat(controller.publish("id-1").getBody()).isSameAs(definition);
        assertThat(controller.archive("id-1").getBody()).isSameAs(definition);
        assertThat(controller.delete("id-1").getStatusCode().value()).isEqualTo(204);
        verify(service).deleteDraft("id-1");
    }

    private static WorkflowDefinition definition(String id) {
        return WorkflowDefinition.builder()
                .id(id)
                .slug("quote")
                .version(1)
                .status(WorkflowDefinition.Status.DRAFT)
                .name("Quote")
                .category(WorkflowDefinition.Category.PA)
                .definitionYaml("yaml")
                .createdBy(WorkflowDefinition.CreatedBy.USER)
                .build();
    }
}
