package io.aria.conductor.execution.controller;

import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.ToolCall;
import io.aria.conductor.common.tool.ToolPolicy;
import io.aria.conductor.execution.approval.ApprovalAnswerService;
import io.aria.conductor.execution.approval.ApprovalGate;
import io.aria.conductor.execution.approval.ApprovalQueryService;
import io.aria.conductor.execution.approval.PermissionChoice;
import io.aria.conductor.execution.approval.PermissionCoordinator;
import io.aria.conductor.execution.pipeline.ToolRiskResolver;
import io.aria.conductor.execution.repository.ApprovalRepository;
import io.aria.conductor.execution.repository.ToolCallRepository;
import io.aria.conductor.execution.security.CredentialRedactor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@Slf4j
@RestController
@RequestMapping("/api/v1/approvals")
public class ApprovalController {

    private final ApprovalRepository approvalRepository;
    private final ApprovalGate approvalGate;
    private final ToolCallRepository toolCallRepository;
    private final ToolRiskResolver toolRiskResolver;
    private final ApprovalQueryService approvalQueryService;
    private final ApprovalAnswerService approvalAnswerService;
    private final PermissionCoordinator permissionCoordinator;

    /**
     * Convenience constructor for direct-instantiation tests: builds its own
     * query service and takes the permission/answer-path collaborators explicitly.
     */
    public ApprovalController(ApprovalRepository approvalRepository,
                              ApprovalGate approvalGate,
                              ToolCallRepository toolCallRepository,
                              ToolRiskResolver toolRiskResolver,
                              PermissionCoordinator permissionCoordinator,
                              io.aria.conductor.execution.repository.SessionTrajectoryRepository trajectoryRepository,
                              io.aria.conductor.execution.runtime.RunInputCoordinator runInputs,
                              org.springframework.context.ApplicationEventPublisher events) {
        this(approvalRepository, approvalGate, toolCallRepository, toolRiskResolver,
                new ApprovalQueryService(approvalRepository, toolCallRepository, toolRiskResolver),
                new ApprovalAnswerService(approvalRepository, runInputs, trajectoryRepository, events),
                permissionCoordinator);
    }

    @org.springframework.beans.factory.annotation.Autowired
    public ApprovalController(ApprovalRepository approvalRepository,
                              ApprovalGate approvalGate,
                              ToolCallRepository toolCallRepository,
                              ToolRiskResolver toolRiskResolver,
                              ApprovalQueryService approvalQueryService,
                              ApprovalAnswerService approvalAnswerService,
                              PermissionCoordinator permissionCoordinator) {
        this.approvalRepository = approvalRepository;
        this.approvalGate = approvalGate;
        this.toolCallRepository = toolCallRepository;
        this.toolRiskResolver = toolRiskResolver;
        this.approvalQueryService = approvalQueryService;
        this.approvalAnswerService = approvalAnswerService;
        this.permissionCoordinator = permissionCoordinator;
    }

    /**
     * Approval view enriched with the underlying tool name, arguments and governance risk tier
     * (#24), so operators can make an informed approve/deny decision instead of approving blind.
     * Superset of the previous raw {@link Approval} payload (backward compatible).
     */
    public record ApprovalDetail(
            UUID id,
            UUID runId,
            UUID toolCallId,
            ApprovalStatus status,
            String reason,
            Instant requestedAt,
            Instant decidedAt,
            Instant expiresAt,
            String approvalType,
            String content,
            String contentKind,
            UUID knowledgeItemId,
            String toolName,
            String arguments,
            String riskTier,
            // HITL ask fields: the Review panel renders the QUESTION prompt,
            // options and recorded answer from these (kanban card surface).
            String kanbanItemId,
            String askType,
            // Provenance (2026-10-05): the Review panel routes a CLARIFICATION ask
            // to Answer & continue + Finalize instead of Approve/Deny.
            String source,
            String contextMd,
            String optionsJson,
            String answer,
            // B1 (spec §5.3): the reviewed ToolPolicy the one catalog classifies the
            // tool with (WORKER_READ/WORKER_WRITE/OPERATOR_ONLY/GATED), resolved at read
            // time. Null when the catalog does not know the name, so the card can say
            // "unclassified" instead of guessing an authority class.
            String toolPolicy,
            // V90 workflow decision-gate payload: artifact references and the rendered
            // markdown context an operator sees on the workflow approval card.
            String artifactIdsJson,
            String contextMarkdown,
            // V92 structured decision-gate context (title, risk tier, links, metrics,
            // action labels and effects); null for legacy gates and non-gate asks.
            Map<String, Object> gateContext) {

        /** Pre-V92 shape, kept so existing positional callers compile unchanged. */
        public ApprovalDetail(UUID id, UUID runId, UUID toolCallId, ApprovalStatus status,
                              String reason, Instant requestedAt, Instant decidedAt,
                              Instant expiresAt, String approvalType, String content,
                              String contentKind, UUID knowledgeItemId, String toolName,
                              String arguments, String riskTier, String kanbanItemId,
                              String askType, String source, String contextMd,
                              String optionsJson, String answer, String toolPolicy,
                              String artifactIdsJson, String contextMarkdown) {
            this(id, runId, toolCallId, status, reason, requestedAt, decidedAt, expiresAt,
                    approvalType, content, contentKind, knowledgeItemId, toolName, arguments,
                    riskTier, kanbanItemId, askType, source, contextMd, optionsJson, answer,
                    toolPolicy, artifactIdsJson, contextMarkdown, null);
        }

        /** Pre-V90 shape, kept so existing positional callers compile unchanged. */
        public ApprovalDetail(UUID id, UUID runId, UUID toolCallId, ApprovalStatus status,
                              String reason, Instant requestedAt, Instant decidedAt,
                              Instant expiresAt, String approvalType, String content,
                              String contentKind, UUID knowledgeItemId, String toolName,
                              String arguments, String riskTier, String kanbanItemId,
                              String askType, String source, String contextMd,
                              String optionsJson, String answer, String toolPolicy) {
            this(id, runId, toolCallId, status, reason, requestedAt, decidedAt, expiresAt,
                    approvalType, content, contentKind, knowledgeItemId, toolName, arguments,
                    riskTier, kanbanItemId, askType, source, contextMd, optionsJson, answer,
                    toolPolicy, null, null, null);
        }
    }

    /**
     * List approvals, optionally filtered by {@link ApprovalStatus} or by the kanban card the
     * ask is surfaced on ({@code ?kanbanItemId=} takes precedence over {@code status}). With no
     * filter the endpoint returns a bounded, most-recent-first page (F21) instead of an
     * unbounded {@code findAll()}, so the approvals/history UI keeps working against a large
     * table. Assembly (entity -> {@link ApprovalDetail} enrichment) is shared with the MCP
     * ApprovalTools via {@link ApprovalQueryService}.
     */
    @GetMapping
    public ResponseEntity<List<ApprovalDetail>> listApprovals(
            @RequestParam(required = false) ApprovalStatus status,
            @RequestParam(required = false) String kanbanItemId,
            @RequestParam(required = false) UUID runId) {
        if (kanbanItemId != null && !kanbanItemId.isBlank()) {
            return ResponseEntity.ok(approvalQueryService.listByKanbanItem(kanbanItemId));
        }
        if (runId != null) {
            // Policy-settled asks can settle before the review-card mirror links
            // them, so they keep kanbanItemId=null. A card that already owns a
            // run reads its labels by the run, never by the missing link.
            return ResponseEntity.ok(approvalQueryService.listByRun(runId));
        }
        return ResponseEntity.ok(approvalQueryService.list(status));
    }

    @GetMapping("/{id}")
    public ResponseEntity<ApprovalDetail> getApproval(@PathVariable UUID id) {
        return approvalRepository.findById(id)
                .map(a -> {
                    ToolCall tc = a.getToolCallId() != null
                            ? toolCallRepository.findById(a.getToolCallId()).orElse(null)
                            : null;
                    return ResponseEntity.ok(toDetail(a, tc));
                })
                .orElse(ResponseEntity.notFound().build());
    }

    /**
     * Decide an approval. Phase 1 removed human authentication, so every REST
     * route executes directly as the local operator: the route dispatches to the
     * permission coordinator (which re-checks state and expiry inside one
     * transaction) or to the gate's decision semantics for every other approval.
     */
    @PostMapping("/{id}/decide")
    public ResponseEntity<Map<String, Object>> decideApproval(
            @PathVariable UUID id,
            @RequestBody(required = false) DecideApprovalRequest body) {
        if (body == null || body.approved() == null) {
            return ResponseEntity.badRequest()
                    .body(Map.of("error", "Field 'approved' (boolean) is required"));
        }
        boolean approved = body.approved();
        log.info("Approval decision: id={}, approved={}", id, approved);

        try {
            if (permissionCoordinator.isNativePermissionRequest(id)) {
                permissionCoordinator.decide(id,
                        approved ? PermissionChoice.ALLOW_ONCE : PermissionChoice.DENY);
            } else {
                approvalGate.decideApproval(id, approved, body.reason());
            }
            return ResponseEntity.ok(Map.of(
                    "approvalId", id,
                    "approved", approved,
                    "status", "processed"
            ));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        } catch (IllegalStateException e) {
            return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("error", e.getMessage()));
        } catch (SecurityException e) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).body(Map.of("error", e.getMessage()));
        }
    }

    private ApprovalDetail toDetail(Approval a, ToolCall tc) {
        // Same precedence as ApprovalQueryService: the linked tool call enriches a
        // legacy gate approval, while an ACP ask carries its own payload (F7).
        String toolName = tc != null ? tc.getToolName() : a.getToolName();
        String arguments = CredentialRedactor.redact(tc != null ? tc.getArguments() : a.getArguments());
        // Authority is a second axis: the same catalog classification the tier comes from,
        // reported as the reviewed policy name (null for an unclassified tool).
        ToolPolicy policy = toolName != null ? toolRiskResolver.policyOf(toolName) : null;
        // Same precedence as ApprovalQueryService: only a name the resolver does not know at
        // all (a live-only write tool) falls back to the row's own reviewed tier; a known name
        // (configured row, catalog or native bash/edit/write) keeps the resolver's tier so a
        // reclassification after the ask is not masked by a stale stored tier. A row with
        // neither stays unclassified (null): `resolve` defaults an unknown name to READ, and
        // showing that would label a gated ask as a read the gate never agreed to (H3).
        String riskTier;
        if (toolName == null) {
            riskTier = a.getRiskTier();
        } else if (toolRiskResolver.knows(toolName)) {
            riskTier = toolRiskResolver.resolve(toolName).name();
        } else {
            riskTier = a.getRiskTier();
        }
        String toolPolicy = policy != null ? policy.name() : null;
        return new ApprovalDetail(
                a.getId(), a.getRunId(), a.getToolCallId(), a.getStatus(), a.getReason(),
                a.getRequestedAt(), a.getDecidedAt(), a.getExpiresAt(),
                a.getApprovalType() != null ? a.getApprovalType().name() : "TOOL_CALL",
                a.getContent(),
                a.getContentKind() != null ? a.getContentKind().name() : null,
                a.getKnowledgeItemId(),
                toolName, arguments, riskTier,
                a.getKanbanItemId(),
                a.getAskType() != null ? a.getAskType().name() : null,
                a.getSource() == null ? null : a.getSource().name(),
                a.getContextMd(), a.getOptionsJson(), a.getAnswer(), toolPolicy,
                a.getArtifactIdsJson(), a.getContextMarkdown(),
                ApprovalQueryService.parseGateContext(a.getGateContextJson()));
    }

    /**
     * Records the operator's answer to a HITL QUESTION ask (spec 4.4): free-text
     * answer, optionally marking the ask APPROVED/DENIED. Delegates to
     * {@link ApprovalAnswerService} — lighter than the gate's decide flow (no
     * gate resume, no workflow side effects). Gate approvals (APPROVAL /
     * REVIEW_REQUEST asks) must use {@code /decide} instead; only PENDING asks are
     * answerable here and a decided ask is rejected.
     *
     * <p>A CLARIFICATION ask (2026-10-05 spec §5) is the exception that wakes a
     * parked run: the answer settles it APPROVED and the run re-prompts. When the
     * run is not waiting for operator input in this process — already finalized, a
     * concurrent answer won, or the park was lost to a restart — the settlement
     * rolls back and this route answers 409 with the coordinator's refusal.
     */
    @PostMapping("/{id}/answer")
    public ResponseEntity<Object> answer(@PathVariable UUID id,
                                         @RequestBody AnswerRequest request) {
        try {
            return ResponseEntity.ok(approvalAnswerService.answer(
                    id, request.answer(), request.approved(), request.reason()));
        } catch (IllegalStateException e) {
            // The wake refused after the transactional settlement rolled back:
            // nothing was persisted, and the caller must not believe it landed.
            return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("error", e.getMessage()));
        }
    }

    public record AnswerRequest(String answer, Boolean approved, String reason) {}

    public record DecideApprovalRequest(Boolean approved, String reason) {}
}
