package io.aria.conductor.aria.controller;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import io.aria.conductor.agent.repository.AuditEventRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.aria.dto.TimelineEntry;
import io.aria.conductor.aria.repository.ConversationRunRepository;
import io.aria.conductor.aria.service.AriaService;
import io.aria.conductor.common.exception.GlobalExceptionHandler;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalSource;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.common.model.SessionTrajectory;
import io.aria.conductor.common.model.ToolCall;
import io.aria.conductor.common.model.ToolCallStatus;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.execution.repository.SessionTrajectoryRepository;
import io.aria.conductor.execution.repository.ToolCallRepository;
import io.aria.conductor.execution.telemetry.RunTelemetryService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.data.domain.Pageable;
import org.springframework.http.MediaType;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class AriaConversationControllerTest {

    private MockMvc mockMvc;
    private final RunRepository runRepository = mock(RunRepository.class);
    private final ConversationRunRepository conversationRunRepository =
            mock(ConversationRunRepository.class);
    private final SessionTrajectoryRepository trajectoryRepository = mock(SessionTrajectoryRepository.class);
    private final AuditEventRepository auditEventRepository = mock(AuditEventRepository.class);
    private final ToolCallRepository toolCallRepository = mock(ToolCallRepository.class);
    private final AriaService ariaService = mock(AriaService.class);
    private final io.aria.conductor.agent.service.RunService runService =
            mock(io.aria.conductor.agent.service.RunService.class);
    private final ApprovalRepository approvalRepository = mock(ApprovalRepository.class);
    private final io.aria.conductor.aria.persistence.AriaLiveTranscriptRepository liveTranscripts =
            mock(io.aria.conductor.aria.persistence.AriaLiveTranscriptRepository.class);
    private final io.aria.conductor.aria.persistence.AriaConversationTitleRepository conversationTitles =
            mock(io.aria.conductor.aria.persistence.AriaConversationTitleRepository.class);

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.standaloneSetup(new AriaConversationController(
                runRepository, conversationRunRepository, trajectoryRepository, auditEventRepository,
                toolCallRepository, ariaService, runService, approvalRepository, liveTranscripts,
                conversationTitles))
                .setControllerAdvice(new GlobalExceptionHandler(new MockEnvironment()))
                .build();
    }

    private Run run(String conversationId, RunStatus status, Instant createdAt) {
        return Run.builder()
                .id(UUID.randomUUID())
                .conversationId(conversationId)
                .status(status)
                .createdAt(createdAt)
                .build();
    }

    @Test
    void latest_returns204WhenNoRunsExist() throws Exception {
        when(runRepository.findAll()).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/aria/conversations/latest"))
                .andExpect(status().isNoContent());
    }

    @Test
    void latest_ignoresRunsWithoutConversationId() throws Exception {
        when(runRepository.findAll()).thenReturn(List.of(
                run(null, RunStatus.COMPLETED, Instant.now()),
                run("  ", RunStatus.COMPLETED, Instant.now())));

        mockMvc.perform(get("/api/v1/aria/conversations/latest"))
                .andExpect(status().isNoContent());
    }

    @Test
    void latest_picksMostRecentConversationAndCountsItsRuns() throws Exception {
        Instant now = Instant.parse("2026-01-10T10:00:00Z");
        Run older = run("conv-old", RunStatus.COMPLETED, now.minusSeconds(3600));
        Run newer = run("conv-new", RunStatus.COMPLETED, now);
        when(runRepository.findAll()).thenReturn(List.of(older, newer));
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-new"))
                .thenReturn(List.of(newer, run("conv-new", RunStatus.COMPLETED, now.minusSeconds(60))));

        mockMvc.perform(get("/api/v1/aria/conversations/latest"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.conversationId").value("conv-new"))
                .andExpect(jsonPath("$.runCount").value(2));
    }

    @Test
    void timeline_returnsEmptyListForUnknownConversation() throws Exception {
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("nope")).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/aria/conversations/nope"))
                .andExpect(status().isOk())
                .andExpect(content().json("[]"));

        verify(trajectoryRepository, never()).findByRunIdInOrderByTurnNumberAsc(any());
    }

    @Test
    void timeline_ordersEntriesByRunCreationTime() throws Exception {
        Instant now = Instant.parse("2026-01-10T10:00:00Z");
        Run firstRun = run("conv-1", RunStatus.COMPLETED, now.minusSeconds(600));
        Run secondRun = run("conv-1", RunStatus.COMPLETED, now);
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-1"))
                .thenReturn(List.of(firstRun, secondRun));
        // repository returns them interleaved; the controller must re-sort by run createdAt
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(
                List.of(firstRun.getId(), secondRun.getId())))
                .thenReturn(List.of(
                        trajectory(secondRun.getId(), 1, "user", "second question"),
                        trajectory(firstRun.getId(), 1, "user", "first question"),
                        trajectory(firstRun.getId(), 2, "assistant", "first answer")));

        mockMvc.perform(get("/api/v1/aria/conversations/conv-1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(3))
                .andExpect(jsonPath("$[0].content").value("first question"))
                .andExpect(jsonPath("$[1].content").value("first answer"))
                .andExpect(jsonPath("$[2].content").value("second question"))
                .andExpect(jsonPath("$[0].role").value("user"))
                .andExpect(jsonPath("$[1].role").value("assistant"))
                .andExpect(jsonPath("$[2].runId").value(secondRun.getId().toString()));
    }

    @Test
    void timeline_includesALiveTurnThatHasNoRun() throws Exception {
        // Issue #166: a turn the first loop answered without dispatching has no run; its
        // stored transcript is the only replay of it.
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-live")).thenReturn(List.of());
        when(liveTranscripts.findByConversationIdOrderByCreatedAtAsc("conv-live")).thenReturn(List.of(
                new io.aria.conductor.aria.persistence.AriaLiveTranscriptEntity(
                        "conv-live", "user", "今日天氣點？", Instant.parse("2026-12-04T08:00:00Z")),
                new io.aria.conductor.aria.persistence.AriaLiveTranscriptEntity(
                        "conv-live", "assistant", "今日多雲。", Instant.parse("2026-12-04T08:00:02Z"))));

        mockMvc.perform(get("/api/v1/aria/conversations/conv-live"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[0].role").value("user"))
                .andExpect(jsonPath("$[0].content").value("今日天氣點？"))
                .andExpect(jsonPath("$[1].role").value("assistant"))
                .andExpect(jsonPath("$[1].content").value("今日多雲。"));
    }

    @Test
    void timeline_mergesLiveTurnsWithRunsByTime() throws Exception {
        Instant base = Instant.parse("2026-12-04T08:00:00Z");
        Run run = run("conv-mix", RunStatus.COMPLETED, base);
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-mix"))
                .thenReturn(List.of(run));
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(List.of(run.getId())))
                .thenReturn(List.of(trajectory(run.getId(), 1, "user", "dispatched turn")));
        when(liveTranscripts.findByConversationIdOrderByCreatedAtAsc("conv-mix")).thenReturn(List.of(
                new io.aria.conductor.aria.persistence.AriaLiveTranscriptEntity(
                        "conv-mix", "user", "before the run", base.minusSeconds(30)),
                new io.aria.conductor.aria.persistence.AriaLiveTranscriptEntity(
                        "conv-mix", "assistant", "after the run", base.plusSeconds(30))));

        mockMvc.perform(get("/api/v1/aria/conversations/conv-mix"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(3))
                .andExpect(jsonPath("$[0].content").value("before the run"))
                .andExpect(jsonPath("$[1].content").value("dispatched turn"))
                .andExpect(jsonPath("$[2].content").value("after the run"));
    }

    @Test
    void timeline_appendsSyntheticErrorEntryForFailedRun() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        Run completedRun = run("conv-1", RunStatus.COMPLETED, base);
        Run failedRun = Run.builder()
                .id(UUID.randomUUID())
                .conversationId("conv-1")
                .status(RunStatus.FAILED)
                .createdAt(base.plusSeconds(60))
                .completedAt(base.plusSeconds(90))
                .errorMessage("Workspace upload failed for sandbox x: Failed to connect")
                .promptSeed("what next")
                .build();
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-1"))
                .thenReturn(List.of(completedRun, failedRun));
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(
                List.of(completedRun.getId(), failedRun.getId())))
                .thenReturn(List.of(
                        trajectory(completedRun.getId(), 1, "user", "first question"),
                        trajectory(completedRun.getId(), 2, "assistant", "first answer"),
                        trajectory(failedRun.getId(), 1, "user", "second question")));

        String body = mockMvc.perform(get("/api/v1/aria/conversations/conv-1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(4))
                .andExpect(jsonPath("$[0].content").value("first question"))
                .andExpect(jsonPath("$[1].content").value("first answer"))
                .andExpect(jsonPath("$[2].content").value("second question"))
                .andExpect(jsonPath("$[3].role").value("assistant"))
                .andExpect(jsonPath("$[3].content").value(
                        "回合執行失敗：Workspace upload failed for sandbox x: Failed to connect"))
                .andExpect(jsonPath("$[3].error").value(true))
                .andExpect(jsonPath("$[3].retryPrompt").value("what next"))
                .andExpect(jsonPath("$[3].runId").value(failedRun.getId().toString()))
                .andReturn().getResponse().getContentAsString();

        List<TimelineEntry> timeline = timelineFrom(body);
        assertThat(timeline.get(3).getTimestamp()).isEqualTo(base.plusSeconds(90));
    }

    @Test
    void timeline_usesFallbackContentWhenFailedRunHasNoErrorMessage() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        Run failedRun = Run.builder()
                .id(UUID.randomUUID())
                .conversationId("conv-2")
                .status(RunStatus.FAILED)
                .createdAt(base)
                .updatedAt(base.plusSeconds(30))
                .build();
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-2"))
                .thenReturn(List.of(failedRun));
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(List.of(failedRun.getId())))
                .thenReturn(List.of());

        String body = mockMvc.perform(get("/api/v1/aria/conversations/conv-2"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].role").value("assistant"))
                .andExpect(jsonPath("$[0].content").value("回合執行失敗：原因不明"))
                .andExpect(jsonPath("$[0].error").value(true))
                .andReturn().getResponse().getContentAsString();

        List<TimelineEntry> timeline = timelineFrom(body);
        assertThat(timeline.get(0).getTimestamp()).isEqualTo(base.plusSeconds(30));
    }

    @Test
    void timeline_addsNoSyntheticEntryForCompletedRun() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        Run completedRun = run("conv-3", RunStatus.COMPLETED, base);
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-3"))
                .thenReturn(List.of(completedRun));
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(List.of(completedRun.getId())))
                .thenReturn(List.of(
                        trajectory(completedRun.getId(), 1, "user", "hello"),
                        trajectory(completedRun.getId(), 2, "assistant", "hi")));

        mockMvc.perform(get("/api/v1/aria/conversations/conv-3"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[0].error").value(false))
                .andExpect(jsonPath("$[1].error").value(false));
    }

    @Test
    void timeline_placesSyntheticErrorEntryBeforeLaterRunsEntries() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        Run failedRun = Run.builder()
                .id(UUID.randomUUID())
                .conversationId("conv-order")
                .status(RunStatus.FAILED)
                .createdAt(base)
                .completedAt(base.plusSeconds(30))
                .errorMessage("boom")
                .promptSeed("try again")
                .build();
        Run laterRun = run("conv-order", RunStatus.COMPLETED, base.plusSeconds(600));
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-order"))
                .thenReturn(List.of(failedRun, laterRun));
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(
                List.of(failedRun.getId(), laterRun.getId())))
                .thenReturn(List.of(
                        trajectory(failedRun.getId(), 1, "user", "question that killed the run"),
                        trajectory(laterRun.getId(), 1, "user", "new question"),
                        trajectory(laterRun.getId(), 2, "assistant", "new answer")));

        mockMvc.perform(get("/api/v1/aria/conversations/conv-order"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(4))
                .andExpect(jsonPath("$[0].content").value("question that killed the run"))
                .andExpect(jsonPath("$[1].content").value("回合執行失敗：boom"))
                .andExpect(jsonPath("$[1].error").value(true))
                .andExpect(jsonPath("$[1].retryPrompt").value("try again"))
                .andExpect(jsonPath("$[1].runId").value(failedRun.getId().toString()))
                .andExpect(jsonPath("$[2].content").value("new question"))
                .andExpect(jsonPath("$[3].content").value("new answer"));
    }

    @Test
    void timeline_keepsErrorMessageOfExactly300CharsUnchanged() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        String message = "x".repeat(300);
        Run failedRun = Run.builder()
                .id(UUID.randomUUID())
                .conversationId("conv-300")
                .status(RunStatus.FAILED)
                .createdAt(base)
                .completedAt(base.plusSeconds(10))
                .errorMessage(message)
                .build();
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-300"))
                .thenReturn(List.of(failedRun));
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(List.of(failedRun.getId())))
                .thenReturn(List.of());

        mockMvc.perform(get("/api/v1/aria/conversations/conv-300"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].content").value("回合執行失敗：" + message));
    }

    @Test
    void timeline_clipsErrorMessageLongerThan300Chars() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        String message = "y".repeat(301);
        Run failedRun = Run.builder()
                .id(UUID.randomUUID())
                .conversationId("conv-301")
                .status(RunStatus.FAILED)
                .createdAt(base)
                .completedAt(base.plusSeconds(10))
                .errorMessage(message)
                .build();
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-301"))
                .thenReturn(List.of(failedRun));
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(List.of(failedRun.getId())))
                .thenReturn(List.of());

        mockMvc.perform(get("/api/v1/aria/conversations/conv-301"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].content").value("回合執行失敗：" + message.substring(0, 300)));
    }

    @Test
    void timeline_usesFallbackContentWhenFailedRunHasBlankErrorMessage() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        Run failedRun = Run.builder()
                .id(UUID.randomUUID())
                .conversationId("conv-blank")
                .status(RunStatus.FAILED)
                .createdAt(base)
                .completedAt(base.plusSeconds(10))
                .errorMessage("   ")
                .build();
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-blank"))
                .thenReturn(List.of(failedRun));
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(List.of(failedRun.getId())))
                .thenReturn(List.of());

        mockMvc.perform(get("/api/v1/aria/conversations/conv-blank"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].content").value("回合執行失敗：原因不明"))
                .andExpect(jsonPath("$[0].error").value(true));
    }

    @Test
    void timeline_carriesTheToolStatusAndToolCallIdOfEachRestoredToolRow() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        Run run = run("conv-tools", RunStatus.COMPLETED, base);
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-tools"))
                .thenReturn(List.of(run));
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(List.of(run.getId())))
                .thenReturn(List.of(
                        trajectory(run.getId(), 1, "tool", "tool_call: bash {\"cmd\":\"rm -rf /\"}", "call-a"),
                        trajectory(run.getId(), 2, "tool", "denied by policy", "call-a"),
                        trajectory(run.getId(), 3, "tool", "tool_call: list_agents {}", "call-b"),
                        trajectory(run.getId(), 4, "tool", "{\"ok\":true}", "call-b")));
        when(toolCallRepository.findByRunId(run.getId())).thenReturn(List.of(
                toolCall(run.getId(), "call-a", ToolCallStatus.DENIED),
                toolCall(run.getId(), "call-b", ToolCallStatus.COMPLETED)));

        mockMvc.perform(get("/api/v1/aria/conversations/conv-tools"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(4))
                .andExpect(jsonPath("$[0].toolCallId").value("call-a"))
                .andExpect(jsonPath("$[0].toolStatus").value("DENIED"))
                .andExpect(jsonPath("$[1].toolCallId").value("call-a"))
                .andExpect(jsonPath("$[1].toolStatus").value("DENIED"))
                .andExpect(jsonPath("$[2].toolCallId").value("call-b"))
                .andExpect(jsonPath("$[2].toolStatus").value("COMPLETED"))
                .andExpect(jsonPath("$[3].toolCallId").value("call-b"))
                .andExpect(jsonPath("$[3].toolStatus").value("COMPLETED"));
    }

    @Test
    void timeline_replaysARecordedToolCallThatHasNoTrajectoryRows() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        Run run = run("conv-recorded-tool", RunStatus.COMPLETED, base);
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-recorded-tool"))
                .thenReturn(List.of(run));
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(List.of(run.getId())))
                .thenReturn(List.of(
                        trajectory(run.getId(), 1, "user", "call get_run"),
                        trajectory(run.getId(), 2, "assistant", "It failed")));
        when(toolCallRepository.findByRunId(run.getId())).thenReturn(List.of(
                ToolCall.builder()
                        .id(RunTelemetryService.toolCallRowId(run.getId(), "call-fail"))
                        .runId(run.getId())
                        .toolName("mcp_call")
                        .arguments("{\"input\":{\"toolName\":\"get_run\"}}")
                        .result("{\"ok\":false,\"error\":\"Run not found\"}")
                        .status(ToolCallStatus.FAILED)
                        .createdAt(base.plusSeconds(30))
                        .build()));

        mockMvc.perform(get("/api/v1/aria/conversations/conv-recorded-tool"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(4))
                .andExpect(jsonPath("$[2].role").value("tool"))
                .andExpect(jsonPath("$[2].content").value(
                        "tool_call: mcp_call {\"input\":{\"toolName\":\"get_run\"}}"))
                .andExpect(jsonPath("$[2].toolStatus").value("FAILED"))
                .andExpect(jsonPath("$[3].content").value(
                        "{\"ok\":false,\"error\":\"Run not found\"}"))
                .andExpect(jsonPath("$[3].toolCallId").value(
                        RunTelemetryService.toolCallRowId(run.getId(), "call-fail").toString()));
    }

    @Test
    void timeline_rehydratesTheJsonFailureBodyWithoutAnErrorFlag() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        Run run = run("conv-rehydrate-failure", RunStatus.COMPLETED, base);
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-rehydrate-failure"))
                .thenReturn(List.of(run));
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(List.of(run.getId())))
                .thenReturn(List.of(
                        trajectory(run.getId(), 1, "user", "call get_run"),
                        trajectory(run.getId(), 2, "assistant", "It failed")));
        String failureBody = "{\"ok\":false,\"errorType\":\"NOT_FOUND\",\"error\":\"Run not found\"}";
        when(toolCallRepository.findByRunId(run.getId())).thenReturn(List.of(
                ToolCall.builder()
                        .id(RunTelemetryService.toolCallRowId(run.getId(), "call-json"))
                        .runId(run.getId())
                        .toolName("mcp_call")
                        .arguments("{\"input\":{\"toolName\":\"get_run\"}}")
                        .result(failureBody)
                        .status(ToolCallStatus.COMPLETED)
                        .createdAt(base.plusSeconds(30))
                        .build()));

        mockMvc.perform(get("/api/v1/aria/conversations/conv-rehydrate-failure"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(4))
                .andExpect(jsonPath("$[2].toolStatus").value("COMPLETED"))
                .andExpect(jsonPath("$[3].content").value(failureBody))
                // No explicit error flag: the UI must classify the JSON body.
                .andExpect(jsonPath("$[3].error").value(false));
    }

    @Test
    void timeline_reportsAnInFlightStatusVerbatimInsteadOfCallingItASuccess() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        Run run = run("conv-running", RunStatus.RUNNING, base);
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-running"))
                .thenReturn(List.of(run));
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(List.of(run.getId())))
                .thenReturn(List.of(
                        trajectory(run.getId(), 1, "tool", "tool_call: bash {\"cmd\":\"sleep 60\"}", "call-c")));
        when(toolCallRepository.findByRunId(run.getId())).thenReturn(List.of(
                toolCall(run.getId(), "call-c", ToolCallStatus.EXECUTING)));

        mockMvc.perform(get("/api/v1/aria/conversations/conv-running"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].toolStatus").value("EXECUTING"))
                .andExpect(jsonPath("$[0].toolCallId").value("call-c"));
    }

    @Test
    void timeline_omitsBothFieldsForAToolRowWithoutAToolCallId() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        Run run = run("conv-anon", RunStatus.COMPLETED, base);
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-anon"))
                .thenReturn(List.of(run));
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(List.of(run.getId())))
                .thenReturn(List.of(
                        trajectory(run.getId(), 1, "tool", "tool_call: bash {}", "  "),
                        trajectory(run.getId(), 2, "tool", "some output", null)));
        when(toolCallRepository.findByRunId(run.getId())).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/aria/conversations/conv-anon"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[0].toolStatus").doesNotExist())
                .andExpect(jsonPath("$[0].toolCallId").doesNotExist())
                .andExpect(jsonPath("$[1].toolStatus").doesNotExist())
                .andExpect(jsonPath("$[1].toolCallId").doesNotExist());
    }

    @Test
    void timeline_omitsTheStatusRatherThanGuessingItWhenNoToolCallRowExists() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        Run run = run("conv-nocalls", RunStatus.COMPLETED, base);
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-nocalls"))
                .thenReturn(List.of(run));
        when(trajectoryRepository.findByRunIdInOrderByTurnNumberAsc(List.of(run.getId())))
                .thenReturn(List.of(
                        trajectory(run.getId(), 1, "tool", "tool_call: bash {}", "call-d"),
                        trajectory(run.getId(), 2, "tool", "output", "call-d")));
        when(toolCallRepository.findByRunId(run.getId())).thenReturn(List.of());

        // The id is the trajectory row's own column, so it stands on its own; the status
        // is only ever read off a tool_calls row, and a missing one is not a success.
        mockMvc.perform(get("/api/v1/aria/conversations/conv-nocalls"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[0].toolStatus").doesNotExist())
                .andExpect(jsonPath("$[0].toolCallId").value("call-d"))
                .andExpect(jsonPath("$[1].toolStatus").doesNotExist());
    }

    // ==================== active run (H1: reload continuity) ====================

    private Approval approval(Run run, ApprovalStatus status, Approval.AskType askType) {
        return Approval.builder()
                .id(UUID.randomUUID())
                .runId(run.getId())
                .status(status)
                .askType(askType)
                .source(ApprovalSource.ACP_PERMISSION)
                .toolName("mcp__aria-conductor__recall_memory")
                .riskTier("READ")
                .optionsJson("[{\"optionId\":\"proceed_once\",\"choice\":\"ALLOW_ONCE\"}]")
                .expiresAt(Instant.parse("2026-01-10T11:00:00Z"))
                .requestedAt(Instant.parse("2026-01-10T10:00:00Z"))
                .build();
    }

    @Test
    void activeRun_returns204WhenTheConversationHasNothingInFlight() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-1"))
                .thenReturn(List.of(run("conv-1", RunStatus.COMPLETED, base)));

        mockMvc.perform(get("/api/v1/aria/conversations/conv-1/active-run"))
                .andExpect(status().isNoContent());
    }

    /**
     * H1: a reload mid-run used to draw an idle chat while the run was still
     * RUNNING on a pending decision. The read names the newest in-flight run and
     * only the decisions still waiting on it.
     */
    @Test
    void activeRun_returnsTheNewestInFlightRunAndItsPendingDecisions() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        Run settled = run("conv-1", RunStatus.COMPLETED, base.minusSeconds(600));
        Run parked = run("conv-1", RunStatus.RUNNING, base);
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-1"))
                .thenReturn(List.of(settled, parked));
        Approval waiting = approval(parked, ApprovalStatus.PENDING, Approval.AskType.APPROVAL);
        Approval alreadyDecided = approval(parked, ApprovalStatus.APPROVED, Approval.AskType.APPROVAL);
        Approval chainSignOff = approval(parked, ApprovalStatus.PENDING, Approval.AskType.FINAL_REVIEW);
        when(approvalRepository.findByRunId(parked.getId()))
                .thenReturn(List.of(waiting, alreadyDecided, chainSignOff));

        mockMvc.perform(get("/api/v1/aria/conversations/conv-1/active-run"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.runId").value(parked.getId().toString()))
                .andExpect(jsonPath("$.status").value("RUNNING"))
                .andExpect(jsonPath("$.approvals.length()").value(1))
                .andExpect(jsonPath("$.approvals[0].approvalId").value(waiting.getId().toString()))
                .andExpect(jsonPath("$.approvals[0].toolName").value("mcp__aria-conductor__recall_memory"))
                .andExpect(jsonPath("$.approvals[0].riskTier").value("READ"))
                .andExpect(jsonPath("$.approvals[0].askType").value("APPROVAL"))
                .andExpect(jsonPath("$.approvals[0].source").value("ACP_PERMISSION"))
                .andExpect(jsonPath("$.approvals[0].expiresAt").exists());
    }

    /** A question parked in WAITING_INPUT is the chat's clarification card, not an approval. */
    @Test
    void activeRun_returnsTheParkedRunsQuestionSoTheChatCanRenderIt() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        Run parked = run("conv-1", RunStatus.WAITING_INPUT, base);
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-1"))
                .thenReturn(List.of(parked));
        Approval question = approval(parked, ApprovalStatus.PENDING, Approval.AskType.QUESTION);
        question.setContent("Which environment should I deploy to?");
        when(approvalRepository.findByRunId(parked.getId())).thenReturn(List.of(question));

        mockMvc.perform(get("/api/v1/aria/conversations/conv-1/active-run"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("WAITING_INPUT"))
                .andExpect(jsonPath("$.approvals[0].askType").value("QUESTION"))
                .andExpect(jsonPath("$.approvals[0].content").value("Which environment should I deploy to?"));
    }

    @Test
    void activeRun_returns204WhenOnlyTerminalRunsRemain() throws Exception {
        Instant base = Instant.parse("2026-01-10T10:00:00Z");
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-1"))
                .thenReturn(List.of(run("conv-1", RunStatus.COMPLETED, base),
                        run("conv-1", RunStatus.FAILED, base.plusSeconds(60))));

        mockMvc.perform(get("/api/v1/aria/conversations/conv-1/active-run"))
                .andExpect(status().isNoContent());
    }

    @Test
    void delete_returns404WhenConversationHasNoRuns() throws Exception {
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("ghost")).thenReturn(List.of());

        mockMvc.perform(delete("/api/v1/aria/conversations/ghost"))
                .andExpect(status().isNotFound());

        verify(toolCallRepository, never()).deleteByRunIdIn(any());
        verify(conversationRunRepository, never()).detachByConversationId(any());
    }

    @Test
    void delete_cancelsActiveRunsAndPurgesChildData() throws Exception {
        Run running = run("conv-1", RunStatus.RUNNING, Instant.now());
        Run pending = run("conv-1", RunStatus.PENDING, Instant.now());
        Run completed = run("conv-1", RunStatus.COMPLETED, Instant.now());
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-1"))
                .thenReturn(List.of(running, pending, completed));

        mockMvc.perform(delete("/api/v1/aria/conversations/conv-1"))
                .andExpect(status().isNoContent());

        // The active runs go through the verified cancel path; the delete never
        // writes CANCELLED directly (I3).
        verify(runService).cancelRun(running.getId());
        verify(runService).cancelRun(pending.getId());
        verify(runService, never()).cancelRun(completed.getId());
        verify(runRepository, never()).save(any(Run.class));

        List<UUID> allIds = List.of(running.getId(), pending.getId(), completed.getId());
        verify(toolCallRepository).deleteByRunIdIn(allIds);
        verify(trajectoryRepository).deleteByRunIdIn(allIds);
        verify(auditEventRepository).deleteByConversationId("conv-1");
        // The conversation link is cleared for every run that still carries it -- keyed to
        // the conversation, so a run created while the verified cancels above were running
        // is detached too (T50 F-2) -- so /latest and the timeline can no longer resolve
        // this conversation (the end-to-end effect is pinned on the real repositories in
        // ConversationClearContractTest and ConversationClearWriterWindowTest).
        verify(conversationRunRepository).detachByConversationId("conv-1");
        verify(conversationTitles).deleteByConversationId("conv-1");
    }

    @Test
    void delete_whenAVerifiedCancelIsRefused_returns409AndPurgesNothing() throws Exception {
        Run running = run("conv-1", RunStatus.RUNNING, Instant.now());
        Run pending = run("conv-1", RunStatus.PENDING, Instant.now());
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-1"))
                .thenReturn(List.of(running, pending));
        String reason = "Run " + pending.getId()
                + " was not stopped: core reported RUNNING (verified=false)";
        when(runService.cancelRun(pending.getId()))
                .thenThrow(new IllegalStateException(reason));

        mockMvc.perform(delete("/api/v1/aria/conversations/conv-1"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.message").value(reason));

        // The refusal aborts the delete before any child data is purged: nothing
        // was relabelled and no history was destroyed.
        verify(runService).cancelRun(running.getId());
        verify(runService).cancelRun(pending.getId());
        verify(runRepository, never()).save(any(Run.class));
        verify(toolCallRepository, never()).deleteByRunIdIn(any());
        verify(trajectoryRepository, never()).deleteByRunIdIn(any());
        verify(auditEventRepository, never()).deleteByConversationId(any());
        verify(conversationRunRepository, never()).detachByConversationId(any());
    }

    @Test
    void synthesize_returnsComposedPromptForTheLatestGroupWhenBodyIsAbsent() throws Exception {
        when(ariaService.composeSynthesisPrompt("conv-1", null))
                .thenReturn(Optional.of("COMPOSED PROMPT"));

        mockMvc.perform(post("/api/v1/aria/conversations/conv-1/synthesize"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.prompt").value("COMPOSED PROMPT"));

        verify(ariaService).composeSynthesisPrompt("conv-1", null);
    }

    @Test
    void synthesize_treatsAnEmptyObjectBodyAsNoExplicitGroup() throws Exception {
        when(ariaService.composeSynthesisPrompt("conv-1", null))
                .thenReturn(Optional.of("COMPOSED PROMPT"));

        mockMvc.perform(post("/api/v1/aria/conversations/conv-1/synthesize")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.prompt").value("COMPOSED PROMPT"));

        verify(ariaService).composeSynthesisPrompt("conv-1", null);
    }

    @Test
    void synthesize_passesTheExplicitDispatchedByRunIdFromTheBody() throws Exception {
        UUID groupId = UUID.randomUUID();
        when(ariaService.composeSynthesisPrompt("conv-1", groupId))
                .thenReturn(Optional.of("COMPOSED PROMPT"));

        mockMvc.perform(post("/api/v1/aria/conversations/conv-1/synthesize")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"dispatchedByRunId\":\"" + groupId + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.prompt").value("COMPOSED PROMPT"));

        verify(ariaService).composeSynthesisPrompt("conv-1", groupId);
    }

    @Test
    void synthesize_returns404WhenNoDispatchGroupResolves() throws Exception {
        when(ariaService.composeSynthesisPrompt("ghost", null)).thenReturn(Optional.empty());

        mockMvc.perform(post("/api/v1/aria/conversations/ghost/synthesize"))
                .andExpect(status().isNotFound());
    }

    @Test
    void synthesize_returns400WhenDispatchedByRunIdIsNotAUuid() throws Exception {
        mockMvc.perform(post("/api/v1/aria/conversations/conv-1/synthesize")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"dispatchedByRunId\":\"not-a-uuid\"}"))
                .andExpect(status().isBadRequest());

        verify(ariaService, never()).composeSynthesisPrompt(any(), any());
    }

    @Test
    void list_returnsEmptyListWhenNoConversationExists() throws Exception {
        when(runRepository.findConversationAggregates(any(Pageable.class))).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/aria/conversations"))
                .andExpect(status().isOk())
                .andExpect(content().json("[]"));

        verify(runRepository, never()).findByConversationIdInOrderByCreatedAtAsc(any());
    }

    @Test
    void list_mapsEachAggregateWithTheFirstNonBlankPromptAsTitle() throws Exception {
        Instant newest = Instant.parse("2026-11-20T10:00:00Z");
        Instant older = Instant.parse("2026-11-19T10:00:00Z");
        RunRepository.ConversationAggregate first = aggregate("conv-a", newest, 3L);
        RunRepository.ConversationAggregate second = aggregate("conv-b", older, 1L);
        when(runRepository.findConversationAggregates(any(Pageable.class))).thenReturn(List.of(first, second));
        when(runRepository.findByConversationIdInOrderByCreatedAtAsc(List.of("conv-a", "conv-b")))
                .thenReturn(List.of(
                        runWithSeed("conv-a", null, older),
                        runWithSeed("conv-a", "Deploy the crew\nthen verify the runs", newest),
                        runWithSeed("conv-b", "  ", older)));

        mockMvc.perform(get("/api/v1/aria/conversations"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(2))
                .andExpect(jsonPath("$[0].conversationId").value("conv-a"))
                .andExpect(jsonPath("$[0].title").value("Deploy the crew"))
                .andExpect(jsonPath("$[0].runCount").value(3))
                .andExpect(jsonPath("$[0].lastMessageAt").value(newest.getEpochSecond()))
                .andExpect(jsonPath("$[1].conversationId").value("conv-b"))
                .andExpect(jsonPath("$[1].title").value("Untitled"));
    }

    @Test
    void list_clipsALongTitleAtSixtyCharacters() throws Exception {
        Instant now = Instant.parse("2026-11-21T10:00:00Z");
        String longSeed = "x".repeat(80);
        when(runRepository.findConversationAggregates(any(Pageable.class)))
                .thenReturn(List.of(aggregate("conv-long", now, 1L)));
        when(runRepository.findByConversationIdInOrderByCreatedAtAsc(List.of("conv-long")))
                .thenReturn(List.of(runWithSeed("conv-long", longSeed, now)));

        mockMvc.perform(get("/api/v1/aria/conversations"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].title").value("x".repeat(60) + "…"));
    }

    @Test
    void list_clampsTheLimitIntoTheSupportedRange() throws Exception {
        when(runRepository.findConversationAggregates(any(Pageable.class))).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/aria/conversations").param("limit", "1000"))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/v1/aria/conversations").param("limit", "0"))
                .andExpect(status().isOk());

        ArgumentCaptor<Pageable> pageable = ArgumentCaptor.forClass(Pageable.class);
        verify(runRepository, org.mockito.Mockito.times(2)).findConversationAggregates(pageable.capture());
        assertThat(pageable.getAllValues().get(0).getPageSize()).isEqualTo(100);
        assertThat(pageable.getAllValues().get(1).getPageSize()).isEqualTo(1);
    }

    @Test
    void list_prefersAnOperatorAssignedTitleOverTheFirstPromptSeed() throws Exception {
        Instant now = Instant.parse("2026-11-22T10:00:00Z");
        when(runRepository.findConversationAggregates(any(Pageable.class)))
                .thenReturn(List.of(aggregate("conv-renamed", now, 1L)));
        when(runRepository.findByConversationIdInOrderByCreatedAtAsc(List.of("conv-renamed")))
                .thenReturn(List.of(runWithSeed("conv-renamed", "original prompt", now)));
        when(conversationTitles.findByConversationIdIn(List.of("conv-renamed")))
                .thenReturn(List.of(new io.aria.conductor.aria.persistence.AriaConversationTitleEntity(
                        "conv-renamed", "Renamed by operator", now)));

        mockMvc.perform(get("/api/v1/aria/conversations"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].conversationId").value("conv-renamed"))
                .andExpect(jsonPath("$[0].title").value("Renamed by operator"));
    }

    @Test
    void rename_updatesTheStoredTitleAndReturnsTheSwitcherRow() throws Exception {
        Instant now = Instant.parse("2026-11-22T10:00:00Z");
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("conv-1"))
                .thenReturn(List.of(runWithSeed("conv-1", "first prompt", now)));

        mockMvc.perform(patch("/api/v1/aria/conversations/conv-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"title\":\"  Deploy release  \"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.conversationId").value("conv-1"))
                .andExpect(jsonPath("$.title").value("Deploy release"))
                .andExpect(jsonPath("$.runCount").value(1));

        ArgumentCaptor<io.aria.conductor.aria.persistence.AriaConversationTitleEntity> saved =
                ArgumentCaptor.forClass(io.aria.conductor.aria.persistence.AriaConversationTitleEntity.class);
        verify(conversationTitles).save(saved.capture());
        assertThat(saved.getValue().getConversationId()).isEqualTo("conv-1");
        assertThat(saved.getValue().getTitle()).isEqualTo("Deploy release");
    }

    @Test
    void rename_rejectsABlankTitleWith400() throws Exception {
        mockMvc.perform(patch("/api/v1/aria/conversations/conv-1")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"title\":\"   \"}"))
                .andExpect(status().isBadRequest());
        verify(conversationTitles, never()).save(any());
    }

    @Test
    void rename_returns404ForAnUnknownConversation() throws Exception {
        when(runRepository.findByConversationIdOrderByCreatedAtAsc("ghost")).thenReturn(List.of());
        when(liveTranscripts.findByConversationIdOrderByCreatedAtAsc("ghost")).thenReturn(List.of());

        mockMvc.perform(patch("/api/v1/aria/conversations/ghost")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"title\":\"Nope\"}"))
                .andExpect(status().isNotFound());
    }

    private RunRepository.ConversationAggregate aggregate(String conversationId, Instant lastMessageAt, long runCount) {
        return new RunRepository.ConversationAggregate() {
            @Override
            public String getConversationId() {
                return conversationId;
            }

            @Override
            public Instant getLastMessageAt() {
                return lastMessageAt;
            }

            @Override
            public long getRunCount() {
                return runCount;
            }
        };
    }

    private Run runWithSeed(String conversationId, String promptSeed, Instant createdAt) {
        return Run.builder()
                .id(UUID.randomUUID())
                .conversationId(conversationId)
                .promptSeed(promptSeed)
                .status(RunStatus.COMPLETED)
                .createdAt(createdAt)
                .build();
    }

    private SessionTrajectory trajectory(UUID runId, int turn, String role, String content) {
        return SessionTrajectory.builder()
                .id(UUID.randomUUID()).runId(runId).turnNumber(turn)
                .role(role).content(content).createdAt(Instant.now())
                .build();
    }

    private SessionTrajectory trajectory(UUID runId, int turn, String role, String content, String toolCallId) {
        SessionTrajectory row = trajectory(runId, turn, role, content);
        row.setToolCallId(toolCallId);
        return row;
    }

    /** A persisted tool call, keyed by the same derivation the telemetry service writes. */
    private ToolCall toolCall(UUID runId, String rawToolCallId, ToolCallStatus status) {
        return ToolCall.builder()
                .id(RunTelemetryService.toolCallRowId(runId, rawToolCallId))
                .runId(runId)
                .toolName("bash")
                .status(status)
                .createdAt(Instant.now())
                .build();
    }

    /** Deserialize the timeline response; standalone MockMvc writes Instants as epoch seconds. */
    private List<TimelineEntry> timelineFrom(String body) throws Exception {
        ObjectMapper objectMapper = new ObjectMapper().registerModule(new JavaTimeModule());
        return objectMapper.readValue(body, new TypeReference<List<TimelineEntry>>() {});
    }
}
