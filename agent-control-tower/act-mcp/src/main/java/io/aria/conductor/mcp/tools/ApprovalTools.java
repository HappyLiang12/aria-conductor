package io.aria.conductor.mcp.tools;

import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.execution.approval.ApprovalQueryService;
import io.aria.conductor.execution.approval.PermissionChoice;
import io.aria.conductor.execution.approval.PermissionCoordinator;
import io.aria.conductor.execution.mcp.McpProperties;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.mcp.McpActorContext;
import io.aria.conductor.mcp.catalog.ToolCatalog;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.ai.chat.model.ToolContext;
import org.springframework.ai.tool.annotation.Tool;
import org.springframework.ai.tool.annotation.ToolParam;
import org.springframework.stereotype.Component;

import java.util.UUID;

/**
 * Approval surfaces of the platform MCP endpoint. {@code decide_approval} is
 * DESTRUCTIVE in the reviewed catalog, so the unified policy in front of every
 * MCP tool governs it (FULL executes immediately; ASK/AUTO gate the decision
 * itself). One anti-deadlock guard stays in the tool: the run a call is bound
 * to may never decide that same run's approval, so a caller cannot approve
 * itself even in FULL mode.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class ApprovalTools implements McpTool {

    static final String DECIDE_APPROVAL = "decide_approval";

    private final ApprovalQueryService approvalQueryService;
    private final io.aria.conductor.execution.approval.ApprovalGate approvalGate;
    private final PermissionCoordinator permissionCoordinator;
    private final ApprovalRepository approvalRepository;
    private final McpProperties mcpProperties;

    @Tool(name = "list_approvals",
            description = "List approval gates. Optional status (PENDING/APPROVED/DENIED/EXPIRED). SPEC_REVIEW approvals carry markdown content and knowledgeItemId; toolCallId is null for them.")
    public String listApprovals(
            @ToolParam(description = "ApprovalStatus name or blank for recent (max 200)", required = false) String status) {
        try {
            ApprovalStatus s = status == null || status.isBlank() ? null : parseStatus(status);
            return ToolResponses.ok(approvalQueryService.list(s));
        } catch (IllegalArgumentException e) {
            return ToolResponses.error("VALIDATION", e.getMessage(), e, mcpProperties.isDebug());
        } catch (Exception e) {
            return ToolResponses.error("APPROVAL_LIST_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    @Tool(name = "decide_approval",
            description = "Decide a PENDING approval gate (approve or deny). A caller bound to a run may not decide that same run's approval."
                    + ToolCatalog.DESTRUCTIVE_APPROVAL_CLAUSE)
    public String decideApproval(
            @ToolParam(description = "Approval id") UUID approvalId,
            @ToolParam(description = "true = approve, false = deny") boolean approved,
            @ToolParam(description = "Decision reason (audit note; a native permission ask records its own decision reason)",
                    required = false) String reason,
            ToolContext toolContext) {
        try {
            UUID callerRunId = McpActorContext.runIdOf(toolContext);
            if (callerRunId != null) {
                // The single anti-deadlock guard: a run may decide other runs' gates,
                // never its own.
                UUID ownerRunId = approvalRepository.findById(approvalId)
                        .map(Approval::getRunId)
                        .orElse(null);
                if (callerRunId.equals(ownerRunId)) {
                    throw new SecurityException("Run " + callerRunId + " cannot decide its own approval gate "
                            + approvalId + "; another caller must decide it");
                }
            }
            log.info("MCP approval decision requested: id={}, approved={}, reason={}", approvalId, approved, reason);
            if (permissionCoordinator.isNativePermissionRequest(approvalId)) {
                permissionCoordinator.decide(approvalId,
                        approved ? PermissionChoice.ALLOW_ONCE : PermissionChoice.DENY);
            } else {
                // A gate approval (workflow, kanban, tool call) keeps its decision
                // semantics: the same authority the REST route delegates to, so an
                // external MCP client can drive the whole loop instead of being
                // refused as "not a native permission request".
                approvalGate.decideApproval(approvalId, approved, reason);
            }
            return ToolResponses.ok(java.util.Map.of(
                    "approvalId", approvalId.toString(), "approved", approved, "status", "processed"));
        } catch (SecurityException e) {
            return ToolResponses.error("FORBIDDEN", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalArgumentException e) {
            return ToolResponses.error("NOT_FOUND", e.getMessage(), e, mcpProperties.isDebug());
        } catch (IllegalStateException e) {
            return ToolResponses.error("CONFLICT", e.getMessage(), e, mcpProperties.isDebug());
        } catch (Exception e) {
            return ToolResponses.error("DECISION_FAILED", e.getMessage(), e, mcpProperties.isDebug());
        }
    }

    private static ApprovalStatus parseStatus(String raw) {
        try {
            return ApprovalStatus.valueOf(raw.trim().toUpperCase());
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("Invalid status '" + raw
                    + "'. Valid: PENDING, APPROVED, DENIED, EXPIRED");
        }
    }
}
