package io.aria.conductor.dashboard.controller;

import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.agent.repository.AuditEventRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.exception.GlobalExceptionHandler;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.AuditEvent;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.execution.repository.ApprovalRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Standalone MockMvc tests for {@link DashboardController} wired with the production
 * {@link GlobalExceptionHandler}. Focuses on the controller's aggregation/mapping logic
 * (healthy/degraded agent counting, token summing, activity mapping, telemetry
 * {@code Number} coercion) rather than the repositories, which are mocked.
 */
class DashboardControllerTest {

    private AgentRepository agentRepository;
    private RunRepository runRepository;
    private ApprovalRepository approvalRepository;
    private AuditEventRepository auditEventRepository;
    private MockMvc mockMvc;

    @BeforeEach
    void setUp() {
        agentRepository = mock(AgentRepository.class);
        runRepository = mock(RunRepository.class);
        approvalRepository = mock(ApprovalRepository.class);
        auditEventRepository = mock(AuditEventRepository.class);
        DashboardController controller = new DashboardController(agentRepository, runRepository,
                approvalRepository, auditEventRepository);
        mockMvc = MockMvcBuilders.standaloneSetup(controller)
                .setControllerAdvice(new GlobalExceptionHandler(new MockEnvironment()))
                .build();
    }

    @Test
    void getSummary_reportsHealthyAndDegradedAgentsSeparately() throws Exception {
        when(agentRepository.countByHealthStatus(HealthStatus.HEALTHY)).thenReturn(3L);
        when(agentRepository.countByHealthStatus(HealthStatus.DEGRADED)).thenReturn(2L);
        when(runRepository.countByStatus(RunStatus.RUNNING)).thenReturn(4L);
        // One authority: open decisions come from a single repository query; the
        // legacy post-run reviews are a separate board count.
        when(approvalRepository.countPendingDecisions()).thenReturn(12L);
        when(approvalRepository.countByStatusAndAskType(ApprovalStatus.PENDING,
                Approval.AskType.REVIEW_REQUEST)).thenReturn(3L);
        // Task 7: usage comes from the runs' reported counters, not the prompt_calls table
        // (whose only production writer is self-improvement, so it is blind to agent runs).
        when(runRepository.sumReportedUsage()).thenReturn(165L);
        when(runRepository.countWithoutReportedUsage()).thenReturn(2L);
        when(runRepository.countWithoutReportedUsageSince(any())).thenReturn(1L);

        mockMvc.perform(get("/api/v1/dashboard/summary"))
                .andExpect(status().isOk())
                // activeAgents is the live fleet: HEALTHY + DEGRADED (5), matching the
                // UI detail "Healthy · N degraded" — degraded agents must not vanish.
                .andExpect(jsonPath("$.activeAgents").value(5))
                .andExpect(jsonPath("$.healthyAgents").value(3))
                .andExpect(jsonPath("$.degradedAgents").value(2))
                .andExpect(jsonPath("$.runningRuns").value(4))
                .andExpect(jsonPath("$.pendingDecisions").value(12))
                .andExpect(jsonPath("$.pendingReviews").value(3))
                .andExpect(jsonPath("$.totalTokensBurned").value(165))
                .andExpect(jsonPath("$.runsWithoutUsage").value(2))
                .andExpect(jsonPath("$.runsWithoutUsageToday").value(1));
    }

    @Test
    void getSummary_withNoData_returnsZeros() throws Exception {
        when(agentRepository.countByHealthStatus(HealthStatus.HEALTHY)).thenReturn(0L);
        when(agentRepository.countByHealthStatus(HealthStatus.DEGRADED)).thenReturn(0L);
        when(runRepository.countByStatus(RunStatus.RUNNING)).thenReturn(0L);
        when(approvalRepository.countPendingDecisions()).thenReturn(0L);

        mockMvc.perform(get("/api/v1/dashboard/summary"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.activeAgents").value(0))
                .andExpect(jsonPath("$.totalTokensBurned").value(0))
                .andExpect(jsonPath("$.runsWithoutUsage").value(0));
    }

    @Test
    void getSummary_whenRepositoryThrows_maps500ViaGlobalHandler() throws Exception {
        when(agentRepository.countByHealthStatus(HealthStatus.HEALTHY))
                .thenThrow(new RuntimeException("db offline"));

        mockMvc.perform(get("/api/v1/dashboard/summary"))
                .andExpect(status().isInternalServerError())
                .andExpect(jsonPath("$.status").value(500))
                .andExpect(jsonPath("$.message").value(
                        "An unexpected error occurred. Check the backend log for the stack trace."));
    }

    @Test
    void getRecentActivity_mapsAuditEventFields() throws Exception {
        AuditEvent audit = AuditEvent.builder()
                .eventType("agent.created")
                .resourceType("Agent")
                .resourceId("a-1")
                .action("CREATE")
                .createdAt(Instant.parse("2025-01-01T12:00:00Z"))
                .conversationId("conv-1")
                .details("details here")
                .build();
        when(auditEventRepository.findTop20ByOrderByCreatedAtDesc()).thenReturn(List.of(audit));

        mockMvc.perform(get("/api/v1/dashboard/activity"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].eventType").value("agent.created"))
                .andExpect(jsonPath("$[0].resourceType").value("Agent"))
                .andExpect(jsonPath("$[0].resourceId").value("a-1"))
                .andExpect(jsonPath("$[0].action").value("CREATE"))
                .andExpect(jsonPath("$[0].conversationId").value("conv-1"))
                .andExpect(jsonPath("$[0].details").value("details here"));
    }

    @Test
    void getRecentActivity_withNoEvents_returnsEmptyArray() throws Exception {
        when(auditEventRepository.findTop20ByOrderByCreatedAtDesc()).thenReturn(List.of());

        mockMvc.perform(get("/api/v1/dashboard/activity"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(0));
    }

    @Test
    void getAgentTelemetry_coercesNumberColumnsToLong() throws Exception {
        UUID agentId = UUID.fromString("33333333-3333-3333-3333-333333333333");
        // row[1] is a Long, row[2] is an Integer -> both must be coerced via Number#longValue().
        Object[] row = new Object[]{agentId, 1200L, 8};
        when(runRepository.aggregateTokensByAgentSince(org.mockito.ArgumentMatchers.any(Instant.class)))
                .thenReturn(List.<Object[]>of(row));

        mockMvc.perform(get("/api/v1/dashboard/agent-telemetry"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].agentId").value(agentId.toString()))
                .andExpect(jsonPath("$[0].totalTokensToday").value(1200))
                .andExpect(jsonPath("$[0].runCountToday").value(8));
    }

    @Test
    void getAgentTelemetry_withNoRows_returnsEmptyArray() throws Exception {
        when(runRepository.aggregateTokensByAgentSince(org.mockito.ArgumentMatchers.any(Instant.class)))
                .thenReturn(List.of());

        mockMvc.perform(get("/api/v1/dashboard/agent-telemetry"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(0));
    }
}
