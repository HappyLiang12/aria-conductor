package io.aria.conductor.app;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * V85's chain-scope decision guard, proven against the real schema.
 *
 * <p>Neither MariaDB nor H2 has partial indexes, so the migration emulates one:
 * a generated key that is non-NULL only while a row is an open FINAL_REVIEW,
 * plus a unique index on that key. These cases replay the exact behaviour the
 * emulation claims — one open final review per chain, many NULL keys allowed,
 * and a decided review freeing the slot — rather than trusting the DDL text.
 *
 * <p>Every case runs in a rolled-back transaction, so the seeded rows never
 * leak into another test's view of the shared in-memory database.
 */
class FinalReviewIndexIntegrationTest extends BaseH2IntegrationTest {

    @Autowired
    private JdbcTemplate jdbc;

    private UUID seedRun() {
        UUID agentId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        jdbc.update("INSERT INTO agents (id, name, agent_type, tool_ids, skill_ids, created_at) "
                + "VALUES (?, ?, 'NATIVE', '', '', CURRENT_TIMESTAMP)", agentId, "fr-agent-" + agentId);
        jdbc.update("INSERT INTO runs (id, agent_id, status, created_at) "
                + "VALUES (?, ?, 'COMPLETED', CURRENT_TIMESTAMP)", runId, agentId);
        return runId;
    }

    private void insertAsk(UUID runId, UUID chainId, String status, String askType) {
        jdbc.update("INSERT INTO approvals (id, run_id, status, requested_at, approval_type, ask_type, "
                        + "source, workflow_chain_id) VALUES (?, ?, ?, CURRENT_TIMESTAMP, 'TOOL_CALL', ?, "
                        + "'LEGACY_GATE', ?)",
                UUID.randomUUID(), runId, status, askType, chainId);
    }

    @Test
    @Transactional
    void oneOpenFinalReviewPerChain_andOnlyForFinalReview() {
        UUID runId = seedRun();
        UUID chainId = UUID.randomUUID();

        insertAsk(runId, chainId, "PENDING", "FINAL_REVIEW");
        assertThatThrownBy(() -> insertAsk(runId, chainId, "PENDING", "FINAL_REVIEW"))
                .as("a second open final review for the same chain is refused by the index")
                .isInstanceOf(DataIntegrityViolationException.class);

        // The emulated partial index is scoped to FINAL_REVIEW: an ordinary ask
        // on the same chain, repeated, stays allowed, and so does a NULL chain.
        insertAsk(runId, chainId, "PENDING", "APPROVAL");
        insertAsk(runId, chainId, "PENDING", "APPROVAL");
        insertAsk(runId, null, "PENDING", "APPROVAL");
        insertAsk(runId, null, "PENDING", "APPROVAL");
    }

    @Test
    @Transactional
    void aDecidedFinalReviewFreesTheSlot_forTheNextReview() {
        UUID runId = seedRun();
        UUID chainId = UUID.randomUUID();

        insertAsk(runId, chainId, "APPROVED", "FINAL_REVIEW");
        insertAsk(runId, chainId, "APPROVED", "FINAL_REVIEW");
        insertAsk(runId, chainId, "PENDING", "FINAL_REVIEW");

        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM approvals WHERE workflow_chain_id = ? AND status = 'PENDING' "
                        + "AND ask_type = 'FINAL_REVIEW'", Integer.class, chainId)).isEqualTo(1);
    }

    @Test
    @Transactional
    void workflowChainsDefaultToNoFinalReview() {
        UUID chainId = UUID.randomUUID();
        jdbc.update("INSERT INTO workflow_chains (id, name, status, current_step_index, steps_json, "
                + "created_at, is_template) VALUES (?, ?, 'COMPLETED', 0, '[]', CURRENT_TIMESTAMP, FALSE)",
                chainId, "fr-chain-" + chainId);

        assertThat(jdbc.queryForObject("SELECT final_review FROM workflow_chains WHERE id = ?",
                Boolean.class, chainId))
                .as("an existing workflow has no post-run human gate")
                .isFalse();
    }
}
