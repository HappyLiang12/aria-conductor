package io.aria.conductor.mcp.tools;

import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.execution.approval.ApprovalQueryService;
import io.aria.conductor.execution.approval.PermissionChoice;
import io.aria.conductor.execution.approval.PermissionCoordinator;
import io.aria.conductor.execution.controller.ApprovalController.ApprovalDetail;
import io.aria.conductor.execution.mcp.McpProperties;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.mcp.McpActorContext;
import io.modelcontextprotocol.server.McpSyncServerExchange;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.ai.chat.model.ToolContext;
import org.springframework.ai.mcp.McpToolUtils;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * The MCP approval boundary. {@code decide_approval} is DESTRUCTIVE (the
 * unified policy gates it before the tool runs), and the tool keeps the single
 * anti-deadlock guard: the run a call is bound to may never decide that same
 * run's approval. A call without a run id carries no such binding.
 */
@ExtendWith(MockitoExtension.class)
class ApprovalToolsTest {

    private static final UUID RUN_ID = UUID.fromString("00000000-0000-0000-0000-000000000401");
    private static final UUID OTHER_RUN = UUID.fromString("00000000-0000-0000-0000-000000000402");

    @Mock ApprovalQueryService approvalQueryService;
    @Mock PermissionCoordinator permissionCoordinator;
    /** The gate authority the tool falls back to for non-native asks. */
    @Mock io.aria.conductor.execution.approval.ApprovalGate approvalGate;
    @Mock ApprovalRepository approvalRepository;
    McpProperties mcpProperties;
    ApprovalTools tools;

    @BeforeEach
    void setUp() {
        mcpProperties = new McpProperties();
        tools = new ApprovalTools(approvalQueryService, approvalGate, permissionCoordinator,
                approvalRepository, mcpProperties);
    }

    private ApprovalDetail detail(UUID id, String type, String status) {
        return detail(id, type, status, null);
    }

    private ApprovalDetail detail(UUID id, String type, String status, String toolPolicy) {
        return new ApprovalDetail(id, UUID.randomUUID(), null, ApprovalStatus.valueOf(status),
                "Spec resubmitted", Instant.now(), null, Instant.now().plusSeconds(1800),
                type, "## spec", "MARKDOWN", UUID.randomUUID(), null, null, null,
                null, null, null, null, null, null, toolPolicy);
    }

    private ToolContext contextWithRun(UUID runId) {
        McpSyncServerExchange exchange = mock(McpSyncServerExchange.class);
        when(exchange.transportContext()).thenReturn(McpActorContext.transportContext(runId));
        return new ToolContext(Map.of(McpToolUtils.TOOL_CONTEXT_MCP_EXCHANGE_KEY, exchange));
    }

    private static ToolContext noRunContext() {
        return new ToolContext(Map.of());
    }

    @Test
    void listApprovals_filtersPendingSpecReviews() {
        UUID id = UUID.randomUUID();
        when(approvalQueryService.list(ApprovalStatus.PENDING))
                .thenReturn(List.of(detail(id, "SPEC_REVIEW", "PENDING")));

        String json = tools.listApprovals("PENDING");

        assertThat(json).contains("SPEC_REVIEW").contains(id.toString());
    }

    /**
     * B1 (spec §5.3): the payload the approval card renders also carries the reviewed tool
     * policy, resolved from the one catalog, so a {@code remember_fact} / {@code
     * decide_memory_proposal} card can say WORKER_WRITE / OPERATOR_ONLY instead of read-only.
     */
    @Test
    void listApprovals_carriesTheReviewedToolPolicyOfTheAsk() {
        UUID id = UUID.randomUUID();
        when(approvalQueryService.list(ApprovalStatus.PENDING))
                .thenReturn(List.of(detail(id, "TOOL_CALL", "PENDING", "OPERATOR_ONLY")));

        String json = tools.listApprovals("PENDING");

        assertThat(json).contains("\"toolPolicy\":\"OPERATOR_ONLY\"");

        // Negative on the same serialized path: an unclassified ask must not emit a policy string
        // (the positive above is the control).
        UUID unclassified = UUID.randomUUID();
        when(approvalQueryService.list(ApprovalStatus.PENDING))
                .thenReturn(List.of(detail(unclassified, "TOOL_CALL", "PENDING")));
        assertThat(tools.listApprovals("PENDING"))
                .as("an unclassified ask has no policy rather than an invented one")
                .doesNotContain("\"toolPolicy\":\"");
    }

    /**
     * The single anti-deadlock guard: a call bound to run A may not decide run A's own
     * approval, and nothing reaches the coordinator.
     */
    @Test
    void aCallBoundToTheApprovalsOwnRunCannotDecideIt() {
        UUID id = UUID.randomUUID();
        when(approvalRepository.findById(id)).thenReturn(Optional.of(
                Approval.builder().id(id).runId(RUN_ID).build()));

        String json = tools.decideApproval(id, true, "self-approval", contextWithRun(RUN_ID));

        assertThat(json).contains("\"ok\":false")
                .contains("\"errorType\":\"FORBIDDEN\"")
                .contains("cannot decide its own approval gate");
        verifyNoInteractions(permissionCoordinator);
    }

    /** The positive control: a call of another run may decide this approval. */
    @Test
    void aCallBoundToAnotherRunCanDecideIt() {
        UUID id = UUID.randomUUID();
        when(approvalRepository.findById(id)).thenReturn(Optional.of(
                Approval.builder().id(id).runId(RUN_ID).build()));
        when(permissionCoordinator.isNativePermissionRequest(id)).thenReturn(true);

        String json = tools.decideApproval(id, true, "lgtm", contextWithRun(OTHER_RUN));

        assertThat(json).contains("\"ok\":true").contains("\"status\":\"processed\"");
        verify(permissionCoordinator).decide(id, PermissionChoice.ALLOW_ONCE);
    }

    /** A runless MCP client is not bound to any run, so the anti-deadlock guard does not fire. */
    @Test
    void aCallWithoutARunDecidesThroughTheCoordinator() {
        UUID id = UUID.randomUUID();
        when(permissionCoordinator.isNativePermissionRequest(id)).thenReturn(true);

        String json = tools.decideApproval(id, false, "no", noRunContext());

        verify(permissionCoordinator).decide(id, PermissionChoice.DENY);
        assertThat(json).contains("\"ok\":true").contains("\"approved\":false");
    }

    @Test
    void aSettledRequestIsReportedAsAConflict() {
        UUID id = UUID.randomUUID();
        when(permissionCoordinator.isNativePermissionRequest(id)).thenReturn(true);
        org.mockito.Mockito.doThrow(new IllegalStateException("Approval " + id + " is already APPROVED; a decision on a settled request is refused"))
                .when(permissionCoordinator).decide(id, PermissionChoice.ALLOW_ONCE);

        String json = tools.decideApproval(id, true, "again", noRunContext());

        assertThat(json).contains("\"ok\":false")
                .contains("\"errorType\":\"CONFLICT\"")
                .contains("a decision on a settled request is refused");
    }

    @Test
    void aLegacyApprovalIsDecidedThroughTheGate() {
        UUID id = UUID.randomUUID();

        String json = tools.decideApproval(id, false, "nope", noRunContext());

        // A gate approval keeps its decision semantics on the MCP surface too — the
        // same authority the REST route delegates to — so an external MCP client can
        // drive a workflow gate instead of being refused as "not a native ask".
        verify(approvalGate).decideApproval(id, false, "nope");
        verify(permissionCoordinator, org.mockito.Mockito.never())
                .decide(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any());
        assertThat(json).contains("\"ok\":true").contains("\"status\":\"processed\"");
    }
}
