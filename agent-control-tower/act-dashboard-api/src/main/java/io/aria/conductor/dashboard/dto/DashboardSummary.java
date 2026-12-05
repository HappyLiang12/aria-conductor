package io.aria.conductor.dashboard.dto;

/**
 * The dashboard summary shape returned by {@code GET /api/v1/dashboard/summary}
 * and the MCP {@code get_dashboard_summary} tool. Both paths share this shape
 * and count {@code RUNNING} plus {@code WAITING_INPUT} runs as
 * {@code runningRuns}.
 *
 * <p>{@code pendingDecisions} is the one authoritative "waiting on you" count:
 * every PENDING human decision (approval, question/clarification, chain final
 * review), read from a single repository query. {@code pendingReviews} is the
 * legacy post-run {@code REVIEW_REQUEST} count, reported separately because it
 * blocks nothing and belongs to the board's REVIEW lane (zero after V86).
 *
 * @param activeAgents      the live fleet the KPI headlines: {@code HEALTHY + DEGRADED}.
 *                          Degraded agents are active work the dashboard details as
 *                          "Healthy · N degraded"; UNHEALTHY agents are not counted here
 *                          (they are surfaced on the crew page, which lists every
 *                          non-retired agent)
 * @param pendingDecisions  open human decisions, from {@code
 *                          ApprovalRepository#countPendingDecisions()}; never derived
 *                          per surface
 * @param pendingReviews    PENDING legacy {@code REVIEW_REQUEST} rows, a board review
 *                          count and not a decision
 * @param totalTokensBurned the sum over runs that reported usage (Task 7 / spec 5.4),
 *                          never a fabricated zero: a run that reported nothing
 *                          contributes nothing
 * @param runsWithoutUsage  how many runs reported no usable measurement, so a zero
 *                          {@code totalTokensBurned} is distinguishable from a zero cost
 * @param runsWithoutUsageToday the same silence count scoped to the current UTC day,
 *                          for surfaces whose label says "today"
 */
public record DashboardSummary(
        long activeAgents,
        long healthyAgents,
        long degradedAgents,
        long runningRuns,
        long pendingDecisions,
        long pendingReviews,
        long totalTokensBurned,
        long runsWithoutUsage,
        long runsWithoutUsageToday
) {}
