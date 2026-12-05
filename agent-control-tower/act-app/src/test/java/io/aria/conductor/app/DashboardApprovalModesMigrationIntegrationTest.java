package io.aria.conductor.app;

import io.aria.conductor.agent.repository.AgentRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.model.Agent;
import io.aria.conductor.common.model.AgentType;
import io.aria.conductor.common.model.ApprovalMode;
import io.aria.conductor.common.model.HealthStatus;
import io.aria.conductor.common.model.Run;
import io.aria.conductor.common.model.RunStatus;
import io.aria.conductor.execution.kanban.KanbanItem;
import io.aria.conductor.execution.kanban.KanbanRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Verifies the V88 dashboard approval-mode schema end to end:
 * <ul>
 *   <li>both {@code approval_mode} columns exist as nullable {@code VARCHAR(16)};</li>
 *   <li>a row written the way pre-V88 code wrote it reads back {@code NULL}, which the
 *       application interprets as {@code ASK};</li>
 *   <li>the mode round-trips through the {@link Run} and {@link KanbanItem} entities, so
 *       the JPA mapping and the migration cannot drift apart.</li>
 * </ul>
 *
 * <p>Additive only: no existing row is rewritten and a legacy row is never coerced to a
 * default value in the database.
 */
class DashboardApprovalModesMigrationIntegrationTest extends BaseH2IntegrationTest {

    @Autowired
    JdbcTemplate jdbc;

    @Autowired
    AgentRepository agentRepository;

    @Autowired
    RunRepository runRepository;

    @Autowired
    KanbanRepository kanbanRepository;

    private String nullable(JdbcTemplate jdbc, String table) {
        return jdbc.queryForObject(
                "select is_nullable from information_schema.columns "
                        + "where upper(table_name) = upper(?) "
                        + "and upper(column_name) = 'APPROVAL_MODE'",
                String.class, table);
    }

    private int length(JdbcTemplate jdbc, String table) {
        return jdbc.queryForObject(
                "select character_maximum_length from information_schema.columns "
                        + "where upper(table_name) = upper(?) "
                        + "and upper(column_name) = 'APPROVAL_MODE'",
                Integer.class, table);
    }

    private String dataType(JdbcTemplate jdbc, String table) {
        return jdbc.queryForObject(
                "select data_type from information_schema.columns "
                        + "where upper(table_name) = upper(?) "
                        + "and upper(column_name) = 'APPROVAL_MODE'",
                String.class, table);
    }

    @Test
    void approvalModeColumnsAreNullableAndLegacyRowsReadNull() {
        assertThat(nullable(jdbc, "runs")).isEqualTo("YES");
        assertThat(nullable(jdbc, "kanban_items")).isEqualTo("YES");
        assertThat(length(jdbc, "runs")).isEqualTo(16);
        assertThat(length(jdbc, "kanban_items")).isEqualTo(16);
        // H2 reports the standard SQL name CHARACTER VARYING for a VARCHAR column; MariaDB
        // reports VARCHAR. Both are the character type the migration and the entities declare.
        assertThat(dataType(jdbc, "runs")).isIn("VARCHAR", "CHARACTER VARYING");
        assertThat(dataType(jdbc, "kanban_items")).isIn("VARCHAR", "CHARACTER VARYING");
    }

    @Test
    void legacyRowsReadNullApprovalMode() {
        UUID agentId = UUID.randomUUID();
        jdbc.update("INSERT INTO agents (id, name, agent_type, created_at) "
                        + "VALUES (?, ?, 'NATIVE', CURRENT_TIMESTAMP)",
                agentId, "v87-legacy-agent-" + agentId);

        UUID runId = UUID.randomUUID();
        jdbc.update("INSERT INTO runs (id, agent_id, status, created_at) "
                        + "VALUES (?, ?, 'COMPLETED', CURRENT_TIMESTAMP)",
                runId, agentId);
        assertThat(jdbc.queryForList(
                "SELECT approval_mode FROM runs WHERE id = ?", String.class, runId))
                .as("a pre-V88 run reads back with no recorded mode")
                .containsOnlyNulls();

        String itemId = UUID.randomUUID().toString();
        jdbc.update("INSERT INTO kanban_items (id, title, status, priority, created_at) "
                        + "VALUES (?, 'legacy card', 'TODO', 'MEDIUM', CURRENT_TIMESTAMP)",
                itemId);
        assertThat(jdbc.queryForList(
                "SELECT approval_mode FROM kanban_items WHERE id = ?", String.class, itemId))
                .as("a pre-V88 card reads back with no recorded mode")
                .containsOnlyNulls();
    }

    @Test
    void entitiesRoundTripTheRecordedMode() {
        Agent agent = agentRepository.saveAndFlush(Agent.builder()
                .name("v87-mode-agent")
                .agentType(AgentType.ADK)
                .adkProvider("opencode")
                .healthStatus(HealthStatus.HEALTHY)
                .pickupEnabled(Boolean.TRUE)
                .build());

        Run full = runRepository.saveAndFlush(Run.builder()
                .agentId(agent.getId())
                .status(RunStatus.RUNNING)
                .approvalMode(ApprovalMode.FULL)
                .build());
        assertThat(runRepository.findById(full.getId()).orElseThrow().getApprovalMode())
                .isEqualTo(ApprovalMode.FULL);

        Run legacy = runRepository.saveAndFlush(Run.builder()
                .agentId(agent.getId())
                .status(RunStatus.PENDING)
                .build());
        assertThat(runRepository.findById(legacy.getId()).orElseThrow().getApprovalMode())
                .isNull();

        KanbanItem autoCard = kanbanRepository.saveAndFlush(KanbanItem.builder()
                .title("mode card")
                .approvalMode(ApprovalMode.AUTO)
                .build());
        assertThat(kanbanRepository.findById(autoCard.getId()).orElseThrow().getApprovalMode())
                .isEqualTo(ApprovalMode.AUTO);
    }
}
