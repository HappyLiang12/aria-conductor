package io.aria.conductor.execution.mcp;

import lombok.Data;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;

/**
 * Backend-embedded MCP endpoint configuration (aria.mcp.*).
 * Consumed by act-execution (opencode.json wiring) and act-mcp (server config).
 *
 * <p>Phase 1 has no transport authentication: a run-owned core identifies itself
 * with the plain {@code X-Aria-Run-Id} header, and tool authorization is the
 * unified approval policy ({@code aria.approvals.default-mode} × risk tier).
 */
@Data
@Component
@ConfigurationProperties(prefix = "aria.mcp")
public class McpProperties {

    private boolean enabled = true;

    /**
     * When true, a failed tool call logs its cause with the full stack server-side.
     * A tool error response itself is always the uniform
     * {@code ok/errorType/message} envelope and never carries the stack.
     */
    private boolean debug = false;

    /** Sandbox-reachable host for run-owned cores; blank leaves the run without the platform MCP (the address is never guessed). */
    private String sandboxHostAddress = "";

    /** Backend port the sandbox-side MCP client targets. */
    private int port = 8080;

    /**
     * Read-only tools the Aria assistant's own coordinated runs may call
     * without a per-call operator ask (operator decision 2026-09-29, spec
     * amendment; extended 2026-10-04 with the cores' own read-only web tools,
     * D5; extended 2026-11-11 with the five read-only memory tools, operator
     * amendment B4). The list names the platform's own read-only MCP tools — the
     * {@code PLATFORM_MCP} delivery and the live native shape a core reports
     * for a platform MCP call ({@code mcp__aria-conductor__<tool>}) — and the
     * cores' own read-only tools (e.g. the CLI's {@code WebSearch} and
     * {@code WebFetch}, which carry no platform prefix by construction); for a
     * bare native name the explicit listing here is the provenance gate. Every
     * name on the list auto-settles only through the one-option allow-once
     * path; every ask it does not cover — and every other run — keeps the
     * per-call operator approval. Only reviewed read-only tools belong here: a
     * mutating, operator-only or unclassified tool must never be added without
     * an explicit operator decision. An empty list disables the policy.
     */
    private List<String> autoApproveReadTools = new ArrayList<>(List.of(
            "list_agents", "get_agent", "list_approvals", "list_notifications",
            "get_unread_notification_count", "list_scheduled_jobs", "get_latest_conversation",
            "get_conversation_timeline", "get_dashboard_summary",
            "list_kanban_items", "list_knowledge", "query_knowledge", "list_llm_providers",
            "get_llm_provider", "list_reports", "list_runs", "list_running_runs", "get_run",
            "list_skills", "get_skill", "list_agent_skills",
            // 2026-11-23 live voice turn: the clock is read-only and stateless.
            "get_time",
            // 2026-12-14 W4: declarative workflow, lesson, and registry reads.
            "list_workflow_definitions", "validate_workflow_yaml", "get_workflow_run",
            "list_workflow_runs", "list_workflow_artifacts", "list_remote_mcp_servers",
            "list_lessons_learned",
            "recall_memory", "list_memory_entities", "get_memory_entity",
            "list_memory_proposals", "get_context_manifest",
            // 2026-11-21 glasses: ar_render changes no platform state (D3).
            "ar_render",
            "WebSearch", "WebFetch"));
}
