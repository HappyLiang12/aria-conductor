package io.aria.conductor.app;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.Test;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Verifies the V84 agent test-data provenance schema end to end:
 * <ul>
 *   <li>every pre-V84 row survives the upgrade and is stamped {@code origin='USER'}
 *       with a NULL expiry (legacy rows are never test data);</li>
 *   <li>the upgrade adds no second identity: the row count and names are unchanged;</li>
 *   <li>a later insert that omits both columns still defaults to USER / NULL;</li>
 *   <li>an explicit {@code E2E} origin plus expiry round-trips through the columns;</li>
 *   <li>the {@code (origin, expires_at)} lookup index exists.</li>
 * </ul>
 */
class AgentOriginMigrationIntegrationTest extends BaseH2IntegrationTest {

    private static final String AGENT_INSERT =
            "INSERT INTO agents (id, name, agent_type, health_status, pickup_enabled, created_at) "
                    + "VALUES (CAST(? AS UUID), ?, 'ADK', 'HEALTHY', TRUE, CURRENT_TIMESTAMP)";

    @Test
    void v84StampsLegacyRowsUserAndPersistsOriginPlusExpiry() throws Exception {
        String url = "jdbc:h2:mem:agent_origin_v84_" + UUID.randomUUID() + ";MODE=MySQL;DB_CLOSE_DELAY=-1";
        Flyway.configure()
                .dataSource(url, "sa", "")
                .locations("classpath:db/migration")
                .target(MigrationVersion.fromVersion("83"))
                .load()
                .migrate();

        UUID legacyAgentId = UUID.randomUUID();
        long agentsBeforeV84;
        try (Connection connection = DriverManager.getConnection(url, "sa", "")) {
            try (PreparedStatement insert = connection.prepareStatement(AGENT_INSERT)) {
                insert.setString(1, legacyAgentId.toString());
                insert.setString(2, "WfLegacyAgent");
                insert.executeUpdate();
            }
            try (PreparedStatement count = connection.prepareStatement("SELECT COUNT(*) FROM agents");
                 ResultSet rs = count.executeQuery()) {
                assertThat(rs.next()).isTrue();
                agentsBeforeV84 = rs.getLong(1);
            }
        }

        // Pinned to V84: this test asserts the exact V84 contract, so later
        // migrations (V85+) must never be able to change its outcome.
        Flyway upToV84 = Flyway.configure()
                .dataSource(url, "sa", "")
                .locations("classpath:db/migration")
                .target(MigrationVersion.fromVersion("84"))
                .load();
        upToV84.migrate();
        assertThat(upToV84.info().current().getVersion().getVersion()).isEqualTo("84");

        // The legacy row is retained (archive, never delete) and stamped USER.
        assertThat(singleValue(url, "SELECT name FROM agents WHERE id = CAST(? AS UUID)",
                legacyAgentId.toString())).isEqualTo("WfLegacyAgent");
        assertThat(singleValue(url, "SELECT origin FROM agents WHERE id = CAST(? AS UUID)",
                legacyAgentId.toString())).isEqualTo("USER");
        assertThat(singleValue(url, "SELECT expires_at FROM agents WHERE id = CAST(? AS UUID)",
                legacyAgentId.toString())).isNull();
        // The upgrade adds no identity: nothing is deleted or duplicated.
        assertThat(singleValue(url, "SELECT COUNT(*) FROM agents", null))
                .isEqualTo(agentsBeforeV84);

        // An insert that omits both columns still defaults to USER / NULL.
        UUID defaultedAgentId = UUID.randomUUID();
        try (Connection connection = DriverManager.getConnection(url, "sa", "")) {
            try (PreparedStatement insert = connection.prepareStatement(AGENT_INSERT)) {
                insert.setString(1, defaultedAgentId.toString());
                insert.setString(2, "defaulted-agent");
                insert.executeUpdate();
            }
        }
        assertThat(singleValue(url, "SELECT origin FROM agents WHERE id = CAST(? AS UUID)",
                defaultedAgentId.toString())).isEqualTo("USER");
        assertThat(singleValue(url, "SELECT expires_at FROM agents WHERE id = CAST(? AS UUID)",
                defaultedAgentId.toString())).isNull();

        // An explicit E2E origin plus expiry round-trips through both columns.
        UUID e2eAgentId = UUID.randomUUID();
        try (Connection connection = DriverManager.getConnection(url, "sa", "")) {
            try (PreparedStatement insert = connection.prepareStatement(AGENT_INSERT)) {
                insert.setString(1, e2eAgentId.toString());
                insert.setString(2, "e2e-agent-1");
                insert.executeUpdate();
            }
            try (PreparedStatement update = connection.prepareStatement(
                    "UPDATE agents SET origin = 'E2E', expires_at = TIMESTAMP '2030-01-02 03:04:05' "
                            + "WHERE id = CAST(? AS UUID)")) {
                update.setString(1, e2eAgentId.toString());
                assertThat(update.executeUpdate()).isEqualTo(1);
            }
        }
        assertThat(singleValue(url, "SELECT origin FROM agents WHERE id = CAST(? AS UUID)",
                e2eAgentId.toString())).isEqualTo("E2E");
        assertThat(singleValue(url, "SELECT expires_at FROM agents WHERE id = CAST(? AS UUID)",
                e2eAgentId.toString())).isNotNull();

        // The housekeeping scan index exists on (origin, expires_at).
        assertThat(singleValue(url, "SELECT COUNT(*) FROM information_schema.indexes "
                        + "WHERE table_name = 'AGENTS' AND index_name = 'IDX_AGENTS_ORIGIN_EXPIRES'", null))
                .isEqualTo(1L);
    }

    private static Object singleValue(String url, String sql, String uuidOrNull) throws SQLException {
        try (Connection connection = DriverManager.getConnection(url, "sa", "");
             PreparedStatement statement = connection.prepareStatement(sql)) {
            if (uuidOrNull != null) {
                statement.setString(1, uuidOrNull);
            }
            try (ResultSet rs = statement.executeQuery()) {
                assertThat(rs.next()).as("expected one row from: %s", sql).isTrue();
                return rs.getObject(1);
            }
        }
    }
}
