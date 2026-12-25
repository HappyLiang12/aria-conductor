package io.aria.conductor.app;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import javax.sql.DataSource;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Guards the seeded SDD role-agent lifecycle: V64 repaired their retired
 * 'langchain' provider to 'opencode', and V98 retires them in place when
 * referenced and deletes them outright when nothing references them. A fresh
 * install must never expose the three fake agents as active/pickup-eligible.
 */
class V64SeedCoreRepairTest {

    private static final String BA_ID = "ba000000-0000-0000-0000-000000000001";
    private static final String DEV_ID = "de000000-0000-0000-0000-000000000002";
    private static final String QA_ID = "aa000000-0000-0000-0000-000000000003";

    private static JdbcTemplate jdbc;

    @BeforeAll
    static void migrateFreshDatabase() {
        DataSource dataSource = new DriverManagerDataSource(
                "jdbc:h2:mem:v64seed;MODE=MySQL;DB_CLOSE_DELAY=-1;DB_CLOSE_ON_EXIT=FALSE", "sa", "");
        Flyway.configure()
                .dataSource(dataSource)
                .locations("classpath:db/migration")
                .load()
                .migrate();
        jdbc = new JdbcTemplate(dataSource);
    }

    @Test
    void seededSddRoleAgents_areRetiredOrRemovedAfterV98() {
        Integer active = jdbc.queryForObject(
                "SELECT COUNT(*) FROM agents WHERE id IN "
                        + "(CAST(? AS UUID), CAST(? AS UUID), CAST(? AS UUID)) "
                        + "AND health_status <> 'RETIRED'",
                Integer.class, BA_ID, DEV_ID, QA_ID);

        assertThat(active)
                .as("no seeded SDD role agent may remain active after V98")
                .isZero();
        assertThat(jdbc.queryForList(
                "SELECT adk_provider FROM agents WHERE id IN "
                        + "(CAST(? AS UUID), CAST(? AS UUID), CAST(? AS UUID))",
                String.class, BA_ID, DEV_ID, QA_ID))
                .as("unreferenced seeds are deleted on a fresh database")
                .isEmpty();
    }

    @Test
    void referencedSeededSddRoleAgents_areRetiredRatherThanDeleted() {
        String url = "jdbc:h2:mem:v64v98ref_" + UUID.randomUUID()
                + ";MODE=MySQL;DB_CLOSE_DELAY=-1;DB_CLOSE_ON_EXIT=FALSE";
        Flyway.configure()
                .dataSource(url, "sa", "")
                .locations("classpath:db/migration")
                .target(MigrationVersion.fromVersion("97"))
                .load()
                .migrate();

        JdbcTemplate referenceJdbc = new JdbcTemplate(
                new DriverManagerDataSource(url, "sa", ""));
        UUID runId = UUID.randomUUID();
        referenceJdbc.update("INSERT INTO runs (id, agent_id, status, created_at) "
                        + "VALUES (CAST(? AS UUID), CAST(? AS UUID), 'COMPLETED', CURRENT_TIMESTAMP)",
                runId.toString(), BA_ID);

        Flyway.configure()
                .dataSource(url, "sa", "")
                .locations("classpath:db/migration")
                .target(MigrationVersion.fromVersion("98"))
                .load()
                .migrate();

        List<java.util.Map<String, Object>> rows = referenceJdbc.queryForList(
                "SELECT health_status, retired_at, adk_provider FROM agents "
                        + "WHERE id = CAST(? AS UUID)", BA_ID);
        assertThat(rows).hasSize(1);
        assertThat(rows.get(0).get("HEALTH_STATUS")).isEqualTo("RETIRED");
        assertThat(rows.get(0).get("RETIRED_AT")).isNotNull();
        assertThat(rows.get(0).get("ADK_PROVIDER")).isEqualTo("opencode");
        assertThat(referenceJdbc.queryForObject(
                "SELECT COUNT(*) FROM runs WHERE id = CAST(? AS UUID)", Integer.class,
                runId.toString())).isEqualTo(1);
        assertThat(referenceJdbc.queryForObject(
                "SELECT COUNT(*) FROM agents WHERE id = CAST(? AS UUID)",
                Integer.class, DEV_ID)).as("unreferenced seed still deleted").isZero();
    }
}
