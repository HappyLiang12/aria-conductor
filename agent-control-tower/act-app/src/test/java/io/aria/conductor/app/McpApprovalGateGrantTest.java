package io.aria.conductor.app;

import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.model.AcpPermissionRequest;
import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.model.AgentType;
import io.aria.conductor.common.model.Approval;
import io.aria.conductor.common.model.ApprovalStatus;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.common.repository.AcpPermissionRequestRepository;
import io.aria.conductor.common.security.ActorPrincipal;
import io.aria.conductor.execution.approval.McpApprovalGate;
import io.aria.conductor.execution.approval.PermissionChoice;
import io.aria.conductor.execution.approval.PermissionCoordinator;
import io.aria.conductor.execution.approval.PermissionDeliveryState;
import io.aria.conductor.execution.approval.WriteGrantService;
import io.aria.conductor.execution.repository.ApprovalRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.awaitility.Awaitility.await;

/**
 * R3 F4: the real approval path — {@code McpApprovalGate} → the production
 * {@link PermissionCoordinator} → the repositories → {@link WriteGrantService} — against the
 * migrated H2 schema. No store is mocked: the gate registers a real ask bound to a real run
 * row (so {@code approvals.run_id NOT NULL} and its foreign key are exercised), the operator
 * decides it through the coordinator, and only that decision lets the gate consume the
 * one-use grant. A replay consumes nothing, and a further decision on the settled row refuses.
 *
 * <p>The payload is synthetic and redacted by construction; no question, credential or
 * document content is used.
 */
class McpApprovalGateGrantTest extends BaseH2IntegrationTest {

    private static final String TOOL = "ask_knowledge";
    private static final String PAYLOAD =
            "{\"tool\":\"ask_knowledge\",\"questionSha256\":\"synthetic\",\"questionLength\":42}";
    private static final Instant CREDENTIAL_EXPIRY = Instant.now().plusSeconds(3_600);

    @Autowired
    private McpApprovalGate gate;

    @Autowired
    private PermissionCoordinator coordinator;

    @Autowired
    private WriteGrantService writeGrants;

    @Autowired
    private ApprovalRepository approvals;

    @Autowired
    private AcpPermissionRequestRepository ledger;

    @Autowired
    private AgentRepository agentRepository;

    @Autowired
    private RunRepository runRepository;

    @Test
    void anOperatorDecisionAuthorizesExactlyOneCallAndReplayFails() throws Exception {
        UUID agentId = agentRepository.save(Agent.builder()
                .id(UUID.randomUUID())
                .name("mcp-approval-gate-agent")
                .description("R3 F4 real gate-to-grant path")
                .agentType(AgentType.ADK)
                .role("tester")
                .model("gpt-4o-mini")
                .provider("openai")
                .config("{}")
                .healthStatus(HealthStatus.HEALTHY)
                .createdAt(Instant.now())
                .build()).getId();
        UUID runId = runRepository.save(Run.builder()
                .agentId(agentId)
                .status(RunStatus.RUNNING)
                .promptSeed("mcp approval gate grant probe")
                .build()).getId();

        Instant deadline = Instant.now().plusSeconds(60);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<McpApprovalGate.ApprovalTicket> waiting = pool.submit(() ->
                    gate.request(ActorPrincipal.worker(runId, CREDENTIAL_EXPIRY), TOOL, PAYLOAD, deadline));

            // The gate's registration is the only producer of this run's approval row.
            await().atMost(20, TimeUnit.SECONDS).until(() ->
                    !approvals.findByRunId(runId).isEmpty());
            Approval pending = approvals.findByRunId(runId).getFirst();
            assertThat(pending.getStatus())
                    .as("the registered ask waits for an operator decision")
                    .isEqualTo(ApprovalStatus.PENDING);
            assertThat(pending.getRunId()).as("the approval is bound to the real run row").isEqualTo(runId);
            assertThat(pending.getToolName()).isEqualTo(TOOL);

            coordinator.decide(pending.getId(), PermissionChoice.ALLOW_ONCE, ActorPrincipal.operator(null));

            McpApprovalGate.ApprovalTicket ticket = waiting.get(30, TimeUnit.SECONDS);
            assertThat(ticket.approvalId()).isEqualTo(pending.getId());
            assertThat(ticket.runId()).isEqualTo(runId);
            assertThat(ticket.digest()).isEqualTo(WriteGrantService.digestOf(PAYLOAD));

            Approval settled = approvals.findById(pending.getId()).orElseThrow();
            assertThat(settled.getStatus()).isEqualTo(ApprovalStatus.APPROVED);
            assertThat(McpApprovalGate.isAutoApproved(settled))
                    .as("the operator decided, not the read-only policy")
                    .isFalse();
            assertThat(ledger.findByApprovalId(pending.getId()).orElseThrow().getDeliveryState())
                    .isEqualTo(PermissionDeliveryState.DELIVERED.name());

            String digest = WriteGrantService.digestOf(PAYLOAD);
            AcpPermissionRequest grant = ledger.findByRunIdAndSessionIdAndRequestId(
                    runId, WriteGrantService.GRANT_SESSION_ID, "grant:" + digest).orElseThrow();
            assertThat(grant.getKind()).isEqualTo(AcpPermissionRequest.Kind.WRITE_GRANT);
            assertThat(grant.getConsumedAt())
                    .as("the gate consumed the one-use grant exactly once")
                    .isNotNull();
            assertThat(ledger.findByRunId(runId).stream()
                    .filter(row -> row.getKind() == AcpPermissionRequest.Kind.WRITE_GRANT)
                    .count())
                    .as("a decision arms exactly one grant row")
                    .isEqualTo(1L);

            assertThat(writeGrants.consume(runId, TOOL, digest))
                    .as("replay of the identical call is refused")
                    .isFalse();
            assertThat(ledger.findByRunIdAndSessionIdAndRequestId(
                    runId, WriteGrantService.GRANT_SESSION_ID, "grant:" + digest).orElseThrow()
                    .getConsumedAt())
                    .as("the first use stays recorded and is never re-armed by the replay")
                    .isEqualTo(grant.getConsumedAt());

            assertThatThrownBy(() -> coordinator.decide(
                    pending.getId(), PermissionChoice.ALLOW_ONCE, ActorPrincipal.operator(null)))
                    .as("a decision on the settled approval refuses")
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("is already APPROVED");

            assertThat(ledger.findByRunId(runId).stream()
                    .filter(row -> row.getKind() == AcpPermissionRequest.Kind.WRITE_GRANT)
                    .count())
                    .as("no refused replay or extra decision arms a second grant")
                    .isEqualTo(1L);
        } finally {
            pool.shutdownNow();
        }
    }
}
