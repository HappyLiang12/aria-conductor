package io.aria.conductor.app;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Verifies the V86 data repair end to end: every PENDING {@code REVIEW_REQUEST}
 * (the legacy post-run sign-off that no longer blocks anything) becomes
 * {@code EXPIRED} with an auditable reason, while every other row survives
 * untouched — a pending {@code APPROVAL}/{@code QUESTION}, an ACP permission ask
 * that owns its own lifecycle, and a {@code REVIEW_REQUEST} an operator already
 * approved or denied.
 *
 * <p>Because the repair only means anything against rows written before it, the
 * fixture follows the staged-migrate pattern of
 * {@link ExecutionBindingMigrationIntegrationTest}: a private in-memory database
 * is migrated to V85 on its own Flyway instance, the rows are seeded, and then
 * Flyway applies V86 for real (the script under test, not a copy).
 */
class LegacyReviewRequestExpiryMigrationIntegrationTest {

    private static final Instant DECIDED_AT = Instant.parse("2026-11-01T09:00:00Z");
    private static final String EXPIRY_REASON_PREFIX = "Legacy post-run review request expired";

    private String migrateTo(String version) {
        String url = "jdbc:h2:mem:expire_reviews_" + UUID.randomUUID()
                + ";MODE=MySQL;DB_CLOSE_DELAY=-1;DB_CLOSE_ON_EXIT=FALSE";
        Flyway.configure()
                .dataSource(url, "sa", "")
                .locations("classpath:db/migration")
                .target(org.flywaydb.core.api.MigrationVersion.fromVersion(version))
                .load()
                .migrate();
        return url;
    }

    private JdbcTemplate jdbc(String url) {
        return new JdbcTemplate(new DriverManagerDataSource(url, "sa", ""));
    }

    private UUID seedRun(JdbcTemplate jdbc) {
        UUID agentId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        jdbc.update("INSERT INTO agents (id, name, agent_type, tool_ids, skill_ids, created_at) "
                + "VALUES (?, ?, 'NATIVE', '', '', CURRENT_TIMESTAMP)", agentId, "v86-agent-" + agentId);
        jdbc.update("INSERT INTO runs (id, agent_id, status, created_at) "
                + "VALUES (?, ?, 'COMPLETED', CURRENT_TIMESTAMP)", runId, agentId);
        return runId;
    }

    private UUID seedAsk(JdbcTemplate jdbc, UUID runId, String status, String askType, String source,
                         String reason, Instant decidedAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO approvals (id, run_id, status, requested_at, decided_at, approval_type, "
                        + "ask_type, source, reason) VALUES (?, ?, ?, CURRENT_TIMESTAMP, ?, 'TOOL_CALL', ?, ?, ?)",
                id, runId, status,
                decidedAt == null ? null : Timestamp.from(decidedAt), askType, source, reason);
        return id;
    }

    private int count(JdbcTemplate jdbc, String where, Object... args) {
        Integer n = jdbc.queryForObject("SELECT COUNT(*) FROM approvals WHERE " + where, Integer.class, args);
        return n == null ? -1 : n;
    }

    @Test
    void v86ExpiresPendingReviewRequestsAndLeavesEveryOtherRowUntouched() {
        // Stage 1: the schema production had before this PR2 migration, with rows.
        String url = migrateTo("85");
        JdbcTemplate jdbc = jdbc(url);
        UUID runId = seedRun(jdbc);

        UUID pendingReviewA = seedAsk(jdbc, runId, "PENDING", "REVIEW_REQUEST", "LEGACY_GATE", null, null);
        UUID pendingReviewB = seedAsk(jdbc, runId, "PENDING", "REVIEW_REQUEST", "LEGACY_GATE", null, null);
        UUID pendingApproval = seedAsk(jdbc, runId, "PENDING", "APPROVAL", "LEGACY_GATE", null, null);
        UUID pendingQuestion = seedAsk(jdbc, runId, "PENDING", "QUESTION", "LEGACY_GATE", null, null);
        UUID pendingAcp = seedAsk(jdbc, runId, "PENDING", "APPROVAL", "ACP_PERMISSION", null, null);
        UUID approvedReview = seedAsk(jdbc, runId, "APPROVED", "REVIEW_REQUEST", "LEGACY_GATE",
                "reviewed by operator", DECIDED_AT);
        UUID deniedReview = seedAsk(jdbc, runId, "DENIED", "REVIEW_REQUEST", "LEGACY_GATE",
                "rework requested", DECIDED_AT);
        int totalBefore = count(jdbc, "1 = 1");

        assertThat(count(jdbc, "status = 'PENDING' AND ask_type = 'REVIEW_REQUEST'"))
                .as("pre-state: the legacy asks this repair targets").isEqualTo(2);
        assertThat(totalBefore).isEqualTo(7);

        // Stage 2: the migration under test.
        Flyway.configure()
                .dataSource(url, "sa", "")
                .locations("classpath:db/migration")
                .target(org.flywaydb.core.api.MigrationVersion.fromVersion("86"))
                .load()
                .migrate();

        // No pending legacy sign-off survives, and none was approved.
        assertThat(count(jdbc, "status = 'PENDING' AND ask_type = 'REVIEW_REQUEST'")).isZero();
        assertThat(count(jdbc, "status = 'EXPIRED' AND ask_type = 'REVIEW_REQUEST'")).isEqualTo(2);
        List<Map<String, Object>> expired = jdbc.queryForList(
                "SELECT reason, decided_at FROM approvals WHERE status = 'EXPIRED' "
                        + "AND ask_type = 'REVIEW_REQUEST'");
        assertThat(expired).hasSize(2).allSatisfy(row -> {
            assertThat((String) row.get("reason"))
                    .as("the expiry is auditable, not silent").startsWith(EXPIRY_REASON_PREFIX);
            assertThat(row.get("decided_at")).as("an expiry is a decision and carries its time").isNotNull();
        });

        // A pending permission/question is still a live decision; an ACP ask keeps
        // its own lifecycle.
        assertThat(jdbc.queryForObject("SELECT status FROM approvals WHERE id = ?", String.class, pendingApproval))
                .isEqualTo("PENDING");
        assertThat(jdbc.queryForObject("SELECT status FROM approvals WHERE id = ?", String.class, pendingQuestion))
                .isEqualTo("PENDING");
        assertThat(jdbc.queryForObject("SELECT status FROM approvals WHERE id = ?", String.class, pendingAcp))
                .isEqualTo("PENDING");

        // A decided review is history: the repair never rewrites it.
        assertThat(jdbc.queryForObject("SELECT status FROM approvals WHERE id = ?", String.class, approvedReview))
                .isEqualTo("APPROVED");
        assertThat(jdbc.queryForObject("SELECT reason FROM approvals WHERE id = ?", String.class, approvedReview))
                .isEqualTo("reviewed by operator");
        assertThat(jdbc.queryForObject("SELECT status FROM approvals WHERE id = ?", String.class, deniedReview))
                .isEqualTo("DENIED");
        assertThat(jdbc.queryForObject("SELECT decided_at FROM approvals WHERE id = ?", Timestamp.class, approvedReview))
                .isEqualTo(Timestamp.from(DECIDED_AT));

        // Nothing was deleted, and the expired rows are exactly the seeded asks.
        assertThat(count(jdbc, "1 = 1")).isEqualTo(totalBefore);
        assertThat(jdbc.queryForList("SELECT id FROM approvals WHERE status = 'EXPIRED' "
                + "AND ask_type = 'REVIEW_REQUEST'", UUID.class))
                .containsExactlyInAnyOrder(pendingReviewA, pendingReviewB);
    }
}
