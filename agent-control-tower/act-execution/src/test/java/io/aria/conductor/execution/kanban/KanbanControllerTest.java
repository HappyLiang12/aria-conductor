package io.aria.conductor.execution.kanban;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.aria.conductor.common.exception.GlobalExceptionHandler;
import io.aria.conductor.common.exception.PickupRejectedException;
import io.aria.conductor.common.exception.ResourceNotFoundException;
import io.aria.conductor.common.model.ApprovalMode;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.core.env.Environment;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.util.List;
import java.util.Map;

import org.mockito.ArgumentCaptor;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class KanbanControllerTest {

    private KanbanService kanbanService;
    private KanbanTransitionService kanbanTransitionService;
    private MockMvc mockMvc;
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final Environment mockEnv = mock(Environment.class);
    {
        when(mockEnv.getActiveProfiles()).thenReturn(new String[0]);
    }

    @BeforeEach
    void setUp() {
        kanbanService = mock(KanbanService.class);
        kanbanTransitionService = mock(KanbanTransitionService.class);
        KanbanController controller = new KanbanController(kanbanService, kanbanTransitionService);
        mockMvc = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new GlobalExceptionHandler(mockEnv))
                .build();
    }

    private KanbanItem sampleItem(String id, KanbanStatus status) {
        return KanbanItem.builder()
                .id(id)
                .title("Sample")
                .status(status)
                .priority(KanbanPriority.MEDIUM)
                .build();
    }

    @Test
    void create_returns201_withBody() throws Exception {
        KanbanItem created = sampleItem("abc-123", KanbanStatus.TODO);
        when(kanbanService.create(any(CreateKanbanItemRequest.class))).thenReturn(created);

        CreateKanbanItemRequest body = CreateKanbanItemRequest.builder()
                .title("Sample")
                .build();

        mockMvc.perform(post("/api/v1/kanban/items")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(body)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.id").value("abc-123"))
                .andExpect(jsonPath("$.status").value("TODO"));
    }

    @Test
    void list_returns200_withItems() throws Exception {
        when(kanbanService.list(null)).thenReturn(List.of(
                sampleItem("a", KanbanStatus.TODO),
                sampleItem("b", KanbanStatus.IN_PROGRESS)
        ));

        mockMvc.perform(get("/api/v1/kanban/items"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[0].id").value("a"));
    }

    @Test
    void list_withStatusParam_filters() throws Exception {
        when(kanbanService.list(KanbanStatus.DONE)).thenReturn(List.of(sampleItem("done-1", KanbanStatus.DONE)));

        mockMvc.perform(get("/api/v1/kanban/items").param("status", "DONE"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].status").value("DONE"));

        verify(kanbanService).list(KanbanStatus.DONE);
    }

    @Test
    void transition_returns200() throws Exception {
        KanbanItem after = sampleItem("xyz", KanbanStatus.IN_PROGRESS);
        when(kanbanTransitionService.transition(eq("xyz"), any(TransitionRequest.class)))
                .thenReturn(after);

        TransitionRequest body = TransitionRequest.builder()
                .status(KanbanStatus.IN_PROGRESS)
                .comment("starting")
                .build();

        mockMvc.perform(post("/api/v1/kanban/items/xyz/transition")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(body)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("IN_PROGRESS"));
    }

    @Test
    void transition_invalid_returns400() throws Exception {
        when(kanbanTransitionService.transition(eq("xyz"), any(TransitionRequest.class)))
                .thenThrow(new IllegalArgumentException("Invalid kanban transition: DONE -> IN_PROGRESS"));

        TransitionRequest body = TransitionRequest.builder()
                .status(KanbanStatus.IN_PROGRESS)
                .build();

        mockMvc.perform(post("/api/v1/kanban/items/xyz/transition")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(body)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.message").value("Invalid kanban transition: DONE -> IN_PROGRESS"));
    }

    @Test
    void transitionDelegatesToOrchestrator() throws Exception {
        KanbanItem after = sampleItem("c1", KanbanStatus.IN_PROGRESS);
        when(kanbanTransitionService.transition(eq("c1"), any(TransitionRequest.class)))
                .thenReturn(after);

        mockMvc.perform(post("/api/v1/kanban/items/c1/transition")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"status\":\"TODO\",\"feedback\":\"redo\",\"agentTemplateId\":\"ba-agent\"}"))
                .andExpect(status().isOk());

        ArgumentCaptor<TransitionRequest> captor = ArgumentCaptor.forClass(TransitionRequest.class);
        verify(kanbanTransitionService).transition(eq("c1"), captor.capture());
        assertThat(captor.getValue().getStatus()).isEqualTo(KanbanStatus.TODO);
        assertThat(captor.getValue().getFeedback()).isEqualTo("redo");
        assertThat(captor.getValue().getAgentTemplateId()).isEqualTo("ba-agent");
    }

    @Test
    void update_returns200_andPassesTheApprovalModeThrough() throws Exception {
        KanbanItem updated = sampleItem("abc", KanbanStatus.TODO);
        updated.setApprovalMode(ApprovalMode.ASK);
        when(kanbanService.update(eq("abc"), any(UpdateKanbanItemRequest.class)))
                .thenReturn(updated);

        mockMvc.perform(put("/api/v1/kanban/items/abc")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"approvalMode\":\"ASK\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.approvalMode").value("ASK"));

        ArgumentCaptor<UpdateKanbanItemRequest> captor =
                ArgumentCaptor.forClass(UpdateKanbanItemRequest.class);
        verify(kanbanService).update(eq("abc"), captor.capture());
        assertThat(captor.getValue().getApprovalMode()).isEqualTo(ApprovalMode.ASK);
    }

    /**
     * A mode change on a dispatched card is refused by the service with the
     * repo's structured 409 (code + details), not silently dropped and not a
     * 500 — the drawer renders that code to explain why the edit bounced.
     */
    @Test
    void update_lockedApprovalModeOnDispatchedCard_returns409WithCode() throws Exception {
        when(kanbanService.update(eq("abc"), any(UpdateKanbanItemRequest.class)))
                .thenThrow(new PickupRejectedException("APPROVAL_MODE_LOCKED",
                        "Cannot change the approval mode after dispatch: card abc is linked to run run-1.",
                        Map.of("linkedRunId", "run-1")));

        mockMvc.perform(put("/api/v1/kanban/items/abc")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"approvalMode\":\"FULL\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("APPROVAL_MODE_LOCKED"))
                .andExpect(jsonPath("$.details.linkedRunId").value("run-1"))
                .andExpect(jsonPath("$.message").value(containsString("approval mode")));
    }

    @Test
    void get_missing_returns404() throws Exception {        when(kanbanService.get("missing"))
                .thenThrow(new ResourceNotFoundException("KanbanItem", "missing"));

        mockMvc.perform(get("/api/v1/kanban/items/missing"))
                .andExpect(status().isNotFound());
    }

    @Test
    void delete_returns204() throws Exception {
        mockMvc.perform(delete("/api/v1/kanban/items/abc"))
                .andExpect(status().isNoContent());

        verify(kanbanService).delete("abc");
    }
}
