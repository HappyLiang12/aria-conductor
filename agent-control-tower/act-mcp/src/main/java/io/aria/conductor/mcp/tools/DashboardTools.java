package io.aria.conductor.mcp.tools;

import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.dashboard.dto.DashboardSummary;
import io.aria.conductor.execution.mcp.McpProperties;
import io.aria.conductor.execution.repository.ApprovalRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.time.temporal.ChronoUnit;

/**
 * Dashboard summary tool. DashboardController computes the REST summary from
 * repositories directly (there is no dashboard service), so this wrapper injects
 * the same repositories and returns the same DashboardSummary DTO — MCP and REST
 * stay at parity on field names and values.
 */
@Component
@RequiredArgsConstructor
public class DashboardTools implements McpTool {

    private final AgentRepository agentRepository;
    private final RunRepository runRepository;
    private final ApprovalRepository approvalRepository;
    private final McpProperties mcpProperties;

    @Tool(name = "get_dashboard_summary",
            description = "Get the dashboard summary: active (healthy + degraded) agents, the healthy/degraded split, running runs, the one pending-decisions count (all open human decisions), the legacy post-run review count, and recorded tokens. Same shape and definitions as GET /api/v1/dashboard/summary.")
    public String getDashboardSummary() {
        try {
            long healthyAgents = agentRepository.countByHealthStatus(HealthStatus.HEALTHY);
            long degradedAgents = agentRepository.countByHealthStatus(HealthStatus.DEGRADED);
            // Same active-set definition as DashboardController: the headline count
            // includes degraded agents, the way the UI details it.
            long activeAgents = healthyAgents + degradedAgents;
            // Same definitions as DashboardController: a parked WAITING_INPUT run
            // is live work, only blocking asks count, and runs own token usage.
            long runningRuns = runRepository.countByStatus(RunStatus.RUNNING)
                    + runRepository.countByStatus(RunStatus.WAITING_INPUT);
            // Same definitions as DashboardController: one authority for open
            // decisions, with the legacy post-run REVIEW_REQUEST counted separately.
            long pendingDecisions = approvalRepository.countPendingDecisions();
            long pendingReviews = approvalRepository.countByStatusAndAskType(
                    ApprovalStatus.PENDING, Approval.AskType.REVIEW_REQUEST);
            long totalTokensBurned = runRepository.sumReportedUsage();
            long runsWithoutUsage = runRepository.countWithoutReportedUsage();
            long runsWithoutUsageToday = runRepository.countWithoutReportedUsageSince(
                    Instant.now().truncatedTo(ChronoUnit.DAYS));

            return ToolResponses.ok(new DashboardSummary(activeAgents, healthyAgents, degradedAgents,
                    runningRuns, pendingDecisions, pendingReviews, totalTokensBurned,
                    runsWithoutUsage, runsWithoutUsageToday));
        } catch (Exception e) {
            return ToolResponses.error("DASHBOARD_SUMMARY_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }
}
