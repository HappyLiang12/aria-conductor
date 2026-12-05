package io.aria.conductor.dashboard.controller;

import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.agent.repository.AuditEventRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.dashboard.dto.ActivityEvent;
import io.aria.conductor.dashboard.dto.AgentTelemetry;
import io.aria.conductor.dashboard.dto.DashboardSummary;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.execution.repository.ApprovalRepository;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.time.Instant;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/dashboard")
public class DashboardController {

    private final AgentRepository agentRepository;
    private final RunRepository runRepository;
    private final ApprovalRepository approvalRepository;
    private final AuditEventRepository auditEventRepository;

    public DashboardController(AgentRepository agentRepository,
                                RunRepository runRepository,
                                ApprovalRepository approvalRepository,
                                AuditEventRepository auditEventRepository) {
        this.agentRepository = agentRepository;
        this.runRepository = runRepository;
        this.approvalRepository = approvalRepository;
        this.auditEventRepository = auditEventRepository;
    }

    @GetMapping("/summary")
    public DashboardSummary getSummary() {
        long healthyAgents = agentRepository.countByHealthStatus(HealthStatus.HEALTHY);
        long degradedAgents = agentRepository.countByHealthStatus(HealthStatus.DEGRADED);
        // The UI headlines activeAgents and details it as "Healthy · N degraded",
        // so a degraded agent is part of the active set — counting only healthy
        // agents made the number contradict its own detail. UNHEALTHY agents are
        // outside this DTO: it has no field for them, and they are not "active".
        long activeAgents = healthyAgents + degradedAgents;
        // A parked (WAITING_INPUT) run still holds its admission slot and live
        // runtime, so the KPI counts it as live work, not as finished.
        long runningRuns = runRepository.countByStatus(RunStatus.RUNNING)
                + runRepository.countByStatus(RunStatus.WAITING_INPUT);
        // One authority for "waiting on you": every PENDING human decision, read by
        // one repository query. The legacy post-run REVIEW_REQUEST is a board review
        // count, not a decision, and is reported separately.
        long pendingDecisions = approvalRepository.countPendingDecisions();
        long pendingReviews = approvalRepository.countByStatusAndAskType(
                ApprovalStatus.PENDING, Approval.AskType.REVIEW_REQUEST);
        // Task 7 (spec 5.4): usage comes from the runs' reported counters through bounded
        // aggregates. The prompt_calls table's only production writer is self-improvement,
        // so summing it here reported a structural zero for every agent run.
        long totalTokensBurned = runRepository.sumReportedUsage();
        long runsWithoutUsage = runRepository.countWithoutReportedUsage();
        Instant startOfToday = ZonedDateTime.now(ZoneOffset.UTC)
                .truncatedTo(ChronoUnit.DAYS)
                .toInstant();
        long runsWithoutUsageToday = runRepository.countWithoutReportedUsageSince(startOfToday);

        return new DashboardSummary(activeAgents, healthyAgents, degradedAgents,
                runningRuns, pendingDecisions, pendingReviews, totalTokensBurned,
                runsWithoutUsage, runsWithoutUsageToday);
    }

    @GetMapping("/activity")
    public List<ActivityEvent> getRecentActivity() {
        return auditEventRepository.findTop20ByOrderByCreatedAtDesc()
                .stream()
                .map(e -> new ActivityEvent(
                        e.getEventType(),
                        e.getResourceType(),
                        e.getResourceId(),
                        e.getAction(),
                        e.getCreatedAt(),
                        e.getConversationId(),
                        e.getDetails()
                ))
                .toList();
    }

    @GetMapping("/agent-telemetry")
    public List<AgentTelemetry> getAgentTelemetry() {
        Instant startOfToday = ZonedDateTime.now(ZoneOffset.UTC)
                .truncatedTo(ChronoUnit.DAYS)
                .toInstant();

        List<Object[]> rows = runRepository.aggregateTokensByAgentSince(startOfToday);

        return rows.stream()
                .map(row -> new AgentTelemetry(
                        (UUID) row[0],
                        ((Number) row[1]).longValue(),
                        ((Number) row[2]).longValue()))
                .toList();
    }
}