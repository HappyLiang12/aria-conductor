package io.aria.conductor.app;

import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.common.model.ToolCall;
import io.aria.conductor.common.model.ToolCallStatus;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.execution.repository.ToolCallRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.context.annotation.Import;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * REST journey over the human-approval flow (#24): a pending approval surfaces in the
 * operator queue enriched with tool details, an APPROVE decision unblocks the tool call
 * (EXECUTING), a DENY decision rejects it (DENIED), and decisions are terminal.
 * <p>
 * Adapted step: there is no REST endpoint that creates an approval (they are created
 * internally by ApprovalGate while an agent loop is blocked), so the run / tool-call /
 * pending approval triplet is seeded through the repositories against a REST-created
 * agent, and the journey continues over the real endpoints from there.
 * <p>
 * Phase 1 removed human authentication: every REST route executes directly as
 * the local operator, so the journey (and the retry/terminal cases) carries no
 * credential at all.
 */
@Import(NoopLlmTestConfig.class)
class ApprovalFlowIntegrationTest extends BaseH2IntegrationTest {

    @Autowired
    TestRestTemplate restTemplate;

    @Autowired
    RunRepository runRepository;

    @Autowired
    ToolCallRepository toolCallRepository;

    @Autowired
    ApprovalRepository approvalRepository;

    // ---- helpers ----

    /** Phase 1: no human authentication — the decision route takes the plain body. */
    private ResponseEntity<Map> decide(UUID approvalId, boolean approved, String reason) {
        return restTemplate.postForEntity(
                "/api/v1/approvals/" + approvalId + "/decide",
                Map.of("approved", approved, "reason", reason), Map.class);
    }

    private String createAgent(String name) {
        Map<String, Object> request = Map.of(
                "name", name,
                "agentType", "ADK",
                "description", "Approval flow test agent"
        );
        ResponseEntity<Map> response = restTemplate.postForEntity(
                "/api/v1/agents", request, Map.class);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        return (String) response.getBody().get("id");
    }

    /** Seeds run -> tool call -> PENDING approval and returns the approval. */
    private Approval seedPendingApproval(String toolName, String arguments) {
        String agentId = createAgent("ApprovalAgent-" + UUID.randomUUID().toString().substring(0, 8));
        Run run = runRepository.save(Run.builder()
                .agentId(UUID.fromString(agentId))
                .status(RunStatus.RUNNING)
                .promptSeed("approval flow test")
                .build());
        ToolCall toolCall = toolCallRepository.save(ToolCall.builder()
                .runId(run.getId())
                .toolName(toolName)
                .arguments(arguments)
                .status(ToolCallStatus.PENDING)
                .build());
        return approvalRepository.save(Approval.builder()
                .runId(run.getId())
                .toolCallId(toolCall.getId())
                .status(ApprovalStatus.PENDING)
                .reason("Agent requests approval to execute " + toolName)
                .expiresAt(Instant.now().plusSeconds(3600))
                .build());
    }

    private List<Map<String, Object>> listPending() {
        ResponseEntity<List<Map<String, Object>>> response = restTemplate.exchange(
                "/api/v1/approvals?status=PENDING", HttpMethod.GET, null,
                new ParameterizedTypeReference<>() {});
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        return response.getBody();
    }

    private Map<String, Object> findById(List<Map<String, Object>> list, UUID id) {
        return list.stream()
                .filter(m -> id.toString().equals(m.get("id")))
                .findFirst()
                .orElse(null);
    }

    // ==================== APPROVE path ====================

    @Test
    void approveJourney_listsPendingDetail_thenApproveUpdatesApprovalAndToolCall() {
        // bash is a native tool the ToolRiskResolver knows (DESTRUCTIVE), unlike an
        // arbitrary live-only name, which an un-persisted row reports as unclassified (H3).
        Approval approval = seedPendingApproval("bash", "{\"cmd\":\"ls\"}");

        // Pending queue exposes the enriched detail for an informed decision
        Map<String, Object> detail = findById(listPending(), approval.getId());
        assertThat(detail).as("seeded approval must appear in pending list").isNotNull();
        assertThat(detail.get("status")).isEqualTo("PENDING");
        assertThat(detail.get("runId")).isEqualTo(approval.getRunId().toString());
        assertThat(detail.get("toolCallId")).isEqualTo(approval.getToolCallId().toString());
        assertThat(detail.get("toolName")).isEqualTo("bash");
        assertThat(detail.get("arguments")).isEqualTo("{\"cmd\":\"ls\"}");
        assertThat(detail.get("riskTier"))
                .as("risk tier is resolved for known tool names")
                .isEqualTo("DESTRUCTIVE");

        // Decide APPROVE (with the operator credential)
        ResponseEntity<Map> decide = decide(approval.getId(), true, "looks safe");
        assertThat(decide.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(decide.getBody().get("approvalId")).isEqualTo(approval.getId().toString());
        assertThat(decide.getBody().get("approved")).isEqualTo(true);
        assertThat(decide.getBody().get("status")).isEqualTo("processed");

        // DB state: approval APPROVED with decision metadata, tool call unblocked to EXECUTING
        Approval decided = approvalRepository.findById(approval.getId()).orElseThrow();
        assertThat(decided.getStatus()).isEqualTo(ApprovalStatus.APPROVED);
        assertThat(decided.getReason()).isEqualTo("looks safe");
        assertThat(decided.getDecidedAt()).isNotNull();
        ToolCall toolCall = toolCallRepository.findById(approval.getToolCallId()).orElseThrow();
        assertThat(toolCall.getStatus()).isEqualTo(ToolCallStatus.EXECUTING);

        // Decided approvals leave the pending queue
        assertThat(findById(listPending(), approval.getId())).isNull();
    }

    // ==================== catalog-derived governance (L2 / B1) ====================

    /**
     * B1 (spec §5.3): the shipped {@code ToolCatalog} is a live bean in the application
     * context, and the same {@code ToolRiskResolver} the approval mappers use must receive
     * it. Without the catalog a platform MCP tool falls back to READ / no policy, so these
     * exact values are what pins the production wiring rather than merely the mapper.
     */
    @Test
    void pendingPlatformTool_carriesTheCatalogDerivedTierAndPolicy() {
        Approval approval = seedPendingApproval("mcp__aria-conductor__decide_memory_proposal", "{}");

        Map<String, Object> detail = findById(listPending(), approval.getId());
        assertThat(detail).as("seeded approval must appear in pending list").isNotNull();
        assertThat(detail.get("riskTier"))
                .as("catalog OPERATOR_ONLY maps to DESTRUCTIVE; the no-catalog fallback is READ")
                .isEqualTo("DESTRUCTIVE");
        assertThat(detail.get("toolPolicy"))
                .as("the catalog's policy is carried; the no-catalog fallback is null")
                .isEqualTo("OPERATOR_ONLY");
    }

    // ==================== unknown name with no persisted tier (H3) ====================

    /**
     * H3: a name the resolver does not know and a row with no persisted tier is
     * reported unclassified (null) instead of inheriting the resolver's READ default,
     * which would label a gated ask as a read the gate never agreed to.
     */
    @Test
    void pendingUnknownTool_withNoPersistedTier_reportsNoRiskTier() {
        Approval approval = seedPendingApproval("shell_exec", "{\"cmd\":\"ls\"}");

        Map<String, Object> detail = findById(listPending(), approval.getId());
        assertThat(detail).as("seeded approval must appear in pending list").isNotNull();
        assertThat(detail.get("riskTier")).as("unknown tool with no persisted tier stays unclassified").isNull();
    }

    // ==================== DENY path ====================

    @Test
    void denyJourney_marksApprovalDeniedAndToolCallDenied() {
        Approval approval = seedPendingApproval("write_file", "{\"path\":\"/etc/passwd\"}");

        ResponseEntity<Map> decide = decide(approval.getId(), false, "too risky");
        assertThat(decide.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(decide.getBody().get("approved")).isEqualTo(false);

        Approval decided = approvalRepository.findById(approval.getId()).orElseThrow();
        assertThat(decided.getStatus()).isEqualTo(ApprovalStatus.DENIED);
        assertThat(decided.getReason()).isEqualTo("too risky");
        assertThat(decided.getDecidedAt()).isNotNull();
        ToolCall toolCall = toolCallRepository.findById(approval.getToolCallId()).orElseThrow();
        assertThat(toolCall.getStatus()).isEqualTo(ToolCallStatus.DENIED);

        // Single-approval GET reflects the terminal decision
        ResponseEntity<Map> get = restTemplate.getForEntity(
                "/api/v1/approvals/" + approval.getId(), Map.class);
        assertThat(get.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(get.getBody().get("status")).isEqualTo("DENIED");
    }

    // ==================== negative paths ====================

    @Test
    void decide_onUnknownApproval_returns400WithError() {
        ResponseEntity<Map> response = decide(UUID.randomUUID(), true, "n/a");
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(response.getBody().get("error")).asString().contains("Approval not found");
    }

    @Test
    void decide_isTerminal_secondDecisionIsIgnored() {
        Approval approval = seedPendingApproval("http_get", "{\"url\":\"https://example.com\"}");

        decide(approval.getId(), true, "first decision");

        // Contradicting second decision returns 200 but must not flip the stored state
        ResponseEntity<Map> second = decide(approval.getId(), false, "second decision");
        assertThat(second.getStatusCode()).isEqualTo(HttpStatus.OK);

        Approval decided = approvalRepository.findById(approval.getId()).orElseThrow();
        assertThat(decided.getStatus()).isEqualTo(ApprovalStatus.APPROVED);
        assertThat(decided.getReason()).isEqualTo("first decision");
        assertThat(toolCallRepository.findById(approval.getToolCallId()).orElseThrow().getStatus())
                .isEqualTo(ToolCallStatus.EXECUTING);
    }

    @Test
    void getApproval_unknownId_returns404() {
        ResponseEntity<Map> response = restTemplate.getForEntity(
                "/api/v1/approvals/" + UUID.randomUUID(), Map.class);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
    }
}
