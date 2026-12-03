package io.aria.conductor.app;

import io.aria.conductor.ActApplication;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.flyway.FlywayMigrationStrategy;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.core.io.Resource;
import org.springframework.core.io.support.EncodedResource;
import org.springframework.core.io.support.PathMatchingResourcePatternResolver;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.init.ScriptUtils;
import org.springframework.test.context.jdbc.Sql;

import javax.sql.DataSource;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Verifies the V66 data repair end to end: a PENDING {@code LEGACY_GATE} ask
 * whose kanban card already sits in DONE/CANCELLED is settled to DENIED with
 * reason "settled by card state" (the stale-ask class observed live
 * 2026-10-03/04), while an ask on a still-open card and a native
 * {@code ACP_PERMISSION} ask obeying its own lifecycle are untouched.
 *
 * <p>Context and fixture style mirror
 * {@link RunDispatchGroupMigrationIntegrationTest}: the booted application
 * context, raw SQL over the real schema for the pre-state rows. Because the
 * repair only means anything against rows written before it, the context is
 * pinned to V65 ({@code spring.flyway.target}) so V66 stays pending while the
 * rows are seeded; the pending migration is then applied by a second Flyway
 * instance once the pre-state exists -- the staged-migrate pattern of
 * {@link ExecutionBindingMigrationIntegrationTest}.
 *
 * <p>The current {@code Run} and {@code Approval} entities select the
 * error-contract columns that V72 adds and the usage/tool-payload columns that
 * V76 adds after the pinned target, and {@code Approval} also selects the
 * {@code workflow_chain_id} chain scope (with its index) that V85 adds;
 * {@link SchemaCompatConfig} applies those scripts right after the pinned
 * migration so the old-schema context can boot.
 *
 * <p>The class-level {@code @Sql} overrides {@link BaseH2IntegrationTest}'s
 * cleanup: the inherited script also purges {@code context_manifests}, a V81
 * table this V65-pinned schema does not have. The full-schema base class runs
 * that purge from {@code cleanup-context-manifests.sql}; here it is left out
 * rather than weakening the full-schema cleanup.
 */
@SpringBootTest(
        classes = {ActApplication.class, NoopLlmTestConfig.class, ReviewAskRepairMigrationIntegrationTest.SchemaCompatConfig.class},
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:review_ask_repair;MODE=MySQL;DB_CLOSE_DELAY=-1;DB_CLOSE_ON_EXIT=FALSE",
                "spring.flyway.target=65"
        })
@Sql(scripts = "classpath:db/cleanup-all.sql", executionPhase = Sql.ExecutionPhase.BEFORE_TEST_CLASS)
class ReviewAskRepairMigrationIntegrationTest extends BaseH2IntegrationTest {

    @TestConfiguration
    static class SchemaCompatConfig {

        /**
         * Applies the real migrations after the pinned target so the booted context sees
         * the entities' current columns and tables (agents V84, the memory schema, the
         * provider sensitivity ceiling, ...). V66 itself stays pending: it is the data
         * repair this test exercises, and applying it here would erase the pre-state. Every
         * applied script is the repository's own migration, never a copy.
         */
        @Bean
        FlywayMigrationStrategy addPostTargetSchemaAfterThePinnedMigration(DataSource dataSource) {
            return flyway -> {
                flyway.migrate();
                try {
                    Resource[] found = new PathMatchingResourcePatternResolver()
                            .getResources("classpath:db/migration/V*.sql");
                    List<Resource> later = Arrays.stream(found)
                            .filter(resource -> versionOf(resource) > 66)
                            .sorted(Comparator.comparingInt(SchemaCompatConfig::versionOf))
                            .toList();
                    for (Resource script : later) {
                        try (Connection connection = dataSource.getConnection()) {
                            ScriptUtils.executeSqlScript(connection,
                                    new EncodedResource(script, StandardCharsets.UTF_8));
                        }
                    }
                } catch (IOException | SQLException e) {
                    throw new IllegalStateException("Failed to apply the post-target migrations", e);
                }
            };
        }

        static int versionOf(Resource resource) {
            String name = resource.getFilename();
            Matcher matcher = Pattern.compile("^V(\\d+)__").matcher(name == null ? "" : name);
            return matcher.find() ? Integer.parseInt(matcher.group(1)) : 0;
        }
    }

    @Autowired
    JdbcTemplate jdbcTemplate;

    @Autowired
    DataSource dataSource;

    @Test
    void v66SettlesStaleLegacyAsksOnSettledCardsAndNothingElse() {
        // Pre-state, written the raw way the stale rows reached production:
        // one card already in DONE and one still in REVIEW, each carrying a
        // PENDING legacy gate ask, plus a PENDING native ACP ask on the DONE
        // card (its lifecycle belongs to the permission coordinator).
        UUID agentId = UUID.randomUUID();
        jdbcTemplate.update(
                "INSERT INTO agents (id, name, agent_type, health_status, created_at) "
                        + "VALUES (CAST(? AS UUID), ?, 'ADK', 'HEALTHY', CURRENT_TIMESTAMP)",
                agentId.toString(), "review-ask-repair-agent");

        // approvals.run_id carries an FK to runs, so the asks need a real run row.
        UUID runId = UUID.randomUUID();
        jdbcTemplate.update(
                "INSERT INTO runs (id, agent_id, status, created_at) "
                        + "VALUES (CAST(? AS UUID), CAST(? AS UUID), 'COMPLETED', CURRENT_TIMESTAMP)",
                runId.toString(), agentId.toString());

        UUID doneCardId = UUID.randomUUID();
        UUID reviewCardId = UUID.randomUUID();
        jdbcTemplate.update(
                "INSERT INTO kanban_items (id, title, status, created_at) "
                        + "VALUES (?, 'already settled', 'DONE', CURRENT_TIMESTAMP)",
                doneCardId.toString());
        jdbcTemplate.update(
                "INSERT INTO kanban_items (id, title, status, created_at) "
                        + "VALUES (?, 'still waiting', 'REVIEW', CURRENT_TIMESTAMP)",
                reviewCardId.toString());

        UUID doneCardLegacyAskId = UUID.randomUUID();
        UUID reviewCardLegacyAskId = UUID.randomUUID();
        UUID doneCardNativeAskId = UUID.randomUUID();
        jdbcTemplate.update(
                "INSERT INTO approvals (id, run_id, status, source, ask_type, kanban_item_id, context_md, requested_at) "
                        + "VALUES (CAST(? AS UUID), CAST(? AS UUID), 'PENDING', 'LEGACY_GATE', 'REVIEW_REQUEST', ?, ?, CURRENT_TIMESTAMP)",
                doneCardLegacyAskId.toString(), runId.toString(), doneCardId.toString(), "stale legacy ask on the DONE card");
        jdbcTemplate.update(
                "INSERT INTO approvals (id, run_id, status, source, ask_type, kanban_item_id, context_md, requested_at) "
                        + "VALUES (CAST(? AS UUID), CAST(? AS UUID), 'PENDING', 'LEGACY_GATE', 'REVIEW_REQUEST', ?, ?, CURRENT_TIMESTAMP)",
                reviewCardLegacyAskId.toString(), runId.toString(), reviewCardId.toString(), "legacy ask on the REVIEW card");
        jdbcTemplate.update(
                "INSERT INTO approvals (id, run_id, status, source, ask_type, kanban_item_id, context_md, requested_at) "
                        + "VALUES (CAST(? AS UUID), CAST(? AS UUID), 'PENDING', 'ACP_PERMISSION', 'APPROVAL', ?, ?, CURRENT_TIMESTAMP)",
                doneCardNativeAskId.toString(), runId.toString(), doneCardId.toString(), "native ask on the DONE card");

        // Apply the migration(s) the pinned context left pending (V66 today).
        // Pinned to V66: this test asserts the exact V66 contract, so later
        // migrations (V67+) must never be able to change its outcome.
        Flyway toV66 = Flyway.configure()
                .dataSource(dataSource)
                .locations("classpath:db/migration")
                .target(MigrationVersion.fromVersion("66"))
                .load();
        toV66.migrate();

        Map<String, Object> settled = approvalRow(doneCardLegacyAskId);
        assertThat(settled.get("status"))
                .as("the PENDING legacy ask whose card is already DONE is settled")
                .isEqualTo("DENIED");
        assertThat(settled.get("reason")).isEqualTo("settled by card state");
        assertThat(settled.get("decided_at"))
                .as("the settle is recorded as decided")
                .isNotNull();

        Map<String, Object> pendingLegacy = approvalRow(reviewCardLegacyAskId);
        assertThat(pendingLegacy.get("status"))
                .as("a legacy ask on a card still in REVIEW is not stale and stays PENDING")
                .isEqualTo("PENDING");
        assertThat(pendingLegacy.get("reason")).isNull();
        assertThat(pendingLegacy.get("decided_at")).isNull();

        Map<String, Object> nativeAsk = approvalRow(doneCardNativeAskId);
        assertThat(nativeAsk.get("status"))
                .as("native ACP permission asks own their lifecycle and are never card-repaired")
                .isEqualTo("PENDING");
        assertThat(nativeAsk.get("reason")).isNull();
        assertThat(nativeAsk.get("decided_at")).isNull();
    }

    private Map<String, Object> approvalRow(UUID approvalId) {
        return jdbcTemplate.queryForMap(
                "SELECT status, reason, decided_at FROM approvals WHERE id = CAST(? AS UUID)",
                approvalId.toString());
    }
}
