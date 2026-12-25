package io.aria.conductor.app;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ScriptUtils;

import javax.sql.DataSource;
import java.sql.Connection;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Guards the seeded role-agent configuration against regression: runs the full
 * Flyway migration chain against a fresh, isolated H2 (MODE=MySQL) database and
 * asserts the remaining seeded configuration:
 * <ul>
 *   <li>Seeded role agents (ba/dev/qa) carry explicit task config with
 *       taskApprovalRequired=false and maxToolCallRounds=15.</li>
 *   <li>V69 retires the circuit-breaker configuration it no longer has a reader for.</li>
 *   <li>V80 drops the decide_approval claim from an existing Aria prompt.</li>
 * </ul>
 * The legacy development-workflow template assertions were removed with the SDD
 * workflow engine (V89 drops that template).
 *
 * A standalone Flyway datasource (unique DB name) is used instead of the shared
 * {@code act_test} database so cross-test {@code cleanup-all.sql} truncation cannot
 * mask the migration's data effect.
 */
class V43SeedConfigTest {

    private static JdbcTemplate jdbc;

    @BeforeAll
    static void migrateFreshDatabase() {
        DataSource dataSource = new DriverManagerDataSource(
                "jdbc:h2:mem:v43seed;MODE=MySQL;DB_CLOSE_DELAY=-1;DB_CLOSE_ON_EXIT=FALSE", "sa", "");
        Flyway.configure()
                .dataSource(dataSource)
                .locations("classpath:db/migration")
                // V98 retires/removes these seeded fakes; this test guards the
                // historical V43 seed configuration they carried through V97.
                .target(MigrationVersion.fromVersion("97"))
                .load()
                .migrate();
        jdbc = new JdbcTemplate(dataSource);
    }

    @Test
    void sddRoleAgents_haveExplicitTaskConfig() {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT role, config FROM agents WHERE role IN ('ba','dev','qa')");

        assertThat(rows).hasSize(3);
        assertThat(rows).allSatisfy(row -> {
            String config = String.valueOf(row.get("config"));
            assertThat(config).contains("\"taskApprovalRequired\": false");
            assertThat(config).contains("\"maxToolCallRounds\": 15");
        });
    }

    @Test
    void v80_existingAriaPrompt_dropsTheDecideApprovalClaim() throws Exception {
        // R4: the sync chat path reads the assistant prompt from agents.config, and the
        // create-only initializer never rewrites an existing row. A row created before
        // the prompt correction must lose the decide_approval claim, keep a read-only
        // approvals line, and leave the rest of the operator-visible prompt intact.
        String oldConfig = "{\"systemPrompt\":\"You are Aria.\\n\\n**Approvals:**\\n"
                + "- list_pending_approvals: List actions waiting for human approval\\n"
                + "- decide_approval: Approve or reject a pending action (requires id, decision, reason)\\n"
                + "\\n**Knowledge:**\\n- query_knowledge: Search APPROVED knowledge only\"}";
        jdbc.update("INSERT INTO agents (id, name, agent_type, config, health_status, created_at) "
                        + "VALUES (CAST('00000000-0000-0000-0000-000000000001' AS UUID), 'Aria', 'ADK', ?,"
                        + " 'HEALTHY', CURRENT_TIMESTAMP)",
                oldConfig);
        try (Connection connection = jdbc.getDataSource().getConnection()) {
            ScriptUtils.executeSqlScript(connection,
                    new ClassPathResource("db/migration/V80__aria_prompt_operator_only_approvals.sql"));
        }

        String config = jdbc.queryForObject(
                "SELECT config FROM agents WHERE id = CAST('00000000-0000-0000-0000-000000000001' AS UUID)",
                String.class);
        assertThat(config).doesNotContain("decide_approval");
        assertThat(config).contains("you cannot decide them, and no tool lets you");
        assertThat(config).contains("**Knowledge:**");
    }

    @Test
    void systemConfig_retiredCircuitBreakerKeysAreGone() {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_config WHERE config_key LIKE 'circuit.breaker.%'",
                Integer.class);
        assertThat(count).isZero();
    }
}
