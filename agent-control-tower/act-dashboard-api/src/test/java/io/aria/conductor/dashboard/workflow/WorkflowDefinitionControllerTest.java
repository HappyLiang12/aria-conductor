package io.aria.conductor.dashboard.workflow;

import io.aria.conductor.common.exception.GlobalExceptionHandler;
import io.aria.conductor.common.model.WorkflowDefinition;
import io.aria.conductor.execution.workflow.dsl.WorkflowParseException;
import io.aria.conductor.execution.workflow.engine.WorkflowDefinitionService;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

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
        assertThat(controller.delete("id-1", false).getStatusCode().value()).isEqualTo(204);
        verify(service).delete("id-1", false);
        assertThat(controller.delete("id-1", true).getStatusCode().value()).isEqualTo(204);
        verify(service).delete("id-1", true);
    }

    @Test
    void deleteMapsAnActiveRunConflictTo409ThroughTheScopedAdvice() throws Exception {
        doThrow(new IllegalStateException(
                "workflow definition id-1 has 1 active run(s) (RUNNING); cancel or finish them before deleting"))
                .when(service).delete("id-1", false);
        MockMvc mvc = MockMvcBuilders.standaloneSetup(new WorkflowDefinitionController(service))
                .setControllerAdvice(new GlobalExceptionHandler(new MockEnvironment()),
                        new WorkflowExceptionHandler())
                .build();

        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .delete("/api/v1/workflows/definitions/id-1"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.error").value("CONFLICT"))
                .andExpect(jsonPath("$.message", containsString("active run")));

        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .delete("/api/v1/workflows/definitions/id-1").param("force", "true"))
                .andExpect(status().isNoContent());
    }

    /**
     * UAT defect: invalid YAML (the parser's inline-code rejection) surfaced as a 500
     * because the unscoped global advice caught it first. Exercises the real MVC
     * resolver with BOTH advices registered, so the ordering is what is under test.
     */
    @Test
    void invalidYamlOnCreateReturns400ThroughTheScopedAdvice() throws Exception {
        when(service.createDraft(any(), any(), any(), any(), any(), any()))
                .thenThrow(new WorkflowParseException(
                        "inline code key 'script' is not allowed at $.nodes[0]"));
        MockMvc mvc = MockMvcBuilders.standaloneSetup(new WorkflowDefinitionController(service))
                .setControllerAdvice(new GlobalExceptionHandler(new MockEnvironment()),
                        new WorkflowExceptionHandler())
                .build();

        mvc.perform(post("/api/v1/workflows/definitions")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"slug\":\"bad\",\"name\":\"Bad\",\"category\":\"CUSTOM\","
                                + "\"yaml\":\"slug: bad\\nscript: bad\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error").value("INVALID_WORKFLOW"))
                .andExpect(jsonPath("$.message", containsString("script")));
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
