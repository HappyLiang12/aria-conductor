package io.aria.conductor.app;

import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationInfo;
import org.flywaydb.core.api.MigrationState;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Import;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Guards the Flyway migration chain against drift: every migration must be applied and
 * successful on a fresh H2 (MODE=MySQL) database, validation must pass (no checksum
 * mismatches against the classpath scripts), and the core tables the application relies
 * on must actually exist.
 */
@Import(NoopLlmTestConfig.class)
class MigrationIntegrationTest extends BaseH2IntegrationTest {

    private static final List<String> KEY_TABLES = List.of(
            "agents", "runs", "approvals", "knowledge_items", "kanban_items", "tool_definitions",
            "core_credentials", "acp_permission_request");

    @Autowired
    Flyway flyway;

    @Autowired
    JdbcTemplate jdbcTemplate;

    @Test
    void allMigrations_areAppliedAndSuccessful_withNonePending() {
        MigrationInfo[] applied = flyway.info().applied();
        assertThat(applied).as("at least the baseline schema migration must be applied").isNotEmpty();
        for (MigrationInfo info : applied) {
            assertThat(info.getState())
                    .as("migration %s (%s) must be SUCCESS", info.getVersion(), info.getDescription())
                    .isEqualTo(MigrationState.SUCCESS);
        }
        assertThat(flyway.info().pending())
                .as("no migration may be left pending after startup")
                .isEmpty();
    }

    @Test
    void validation_passes_withoutChecksumMismatches() {
        var result = flyway.validateWithResult();
        assertThat(result.validationSuccessful)
                .as("flyway validate must succeed: %s", result.getAllErrorMessages())
                .isTrue();
        assertThat(result.invalidMigrations).isEmpty();
    }

    @Test
    void keyTables_existAndAreQueryable() {
        for (String table : KEY_TABLES) {
            Integer count = jdbcTemplate.queryForObject(
                    "SELECT COUNT(*) FROM " + table, Integer.class);
            assertThat(count).as("table %s must exist and be queryable", table).isNotNull();
        }
    }

    /**
     * V69 retires the legacy execution surface. The migration is replayed against
     * seeded rows inside a rolled-back transaction so the postconditions are proven,
     * not inferred from an empty fresh database. Critically, live operator state
     * (REVIEW_REQUEST, CLARIFICATION and ACP asks) must survive the upgrade.
     */
    @Test
    @Transactional
    void v69_retiresTheLegacySurface_andKeepsLiveAsks() throws IOException {
        UUID agentId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        String toolId = UUID.randomUUID().toString();
        String skillId = UUID.randomUUID().toString();
        UUID toolKnowledgeId = UUID.randomUUID();

        jdbcTemplate.update("INSERT INTO agents (id, name, agent_type, tool_ids, skill_ids, created_at) "
                + "VALUES (?, ?, 'NATIVE', ?, ?, CURRENT_TIMESTAMP)",
                agentId, "v69-agent-" + agentId, toolId, skillId);
        jdbcTemplate.update("INSERT INTO runs (id, agent_id, status, created_at) "
                + "VALUES (?, ?, 'PENDING', CURRENT_TIMESTAMP)", runId, agentId);
        jdbcTemplate.update("INSERT INTO knowledge_items (id, name, type, status, sensitivity, created_at) "
                        + "VALUES (?, ?, 'TOOL', 'APPROVED', 'INTERNAL', CURRENT_TIMESTAMP)",
                toolKnowledgeId, "v69-knowledge-" + toolKnowledgeId);
        jdbcTemplate.update("INSERT INTO tool_definitions (id, name, description, category, parameters, enabled) "
                + "VALUES (?, ?, 'legacy tool', 'ops', '{}', TRUE)", toolId, "v69-tool-" + toolId);
        jdbcTemplate.update("INSERT INTO skill_definitions (id, name, description, created_at) "
                + "VALUES (?, ?, 'legacy skill', CURRENT_TIMESTAMP)", skillId, "v69-skill-" + skillId);
        UUID legacyAsk = insertAsk(runId, "APPROVAL", "LEGACY_GATE");
        UUID reviewAsk = insertAsk(runId, "REVIEW_REQUEST", "LEGACY_GATE");
        UUID clarificationAsk = insertAsk(runId, "QUESTION", "CLARIFICATION");
        UUID acpAsk = insertAsk(runId, "APPROVAL", "ACP_PERMISSION");

        jdbcTemplate.update("INSERT INTO system_config (config_key, config_value) VALUES ('harness.selfVerify', '1')");
        jdbcTemplate.update("INSERT INTO system_config (config_key, config_value) "
                + "VALUES ('circuit.breaker.max.tokens.per.run', '300000')");
        jdbcTemplate.update("INSERT INTO system_config (config_key, config_value) "
                + "VALUES ('adk.health.check.interval.ms', '30000')");
        jdbcTemplate.update("INSERT INTO system_config (config_key, config_value) "
                + "VALUES ('v69.survivor.config', 'keep')");

        for (String statement : v69Statements()) {
            jdbcTemplate.execute(statement);
        }

        assertThat(count("SELECT COUNT(*) FROM agents WHERE agent_type = 'NATIVE'")).isZero();
        assertThat(count("SELECT COUNT(*) FROM agents WHERE id = ? AND agent_type = 'ADK' "
                + "AND tool_ids IS NULL AND skill_ids IS NULL", agentId)).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM tool_definitions WHERE enabled = TRUE")).isZero();
        assertThat(count("SELECT COUNT(*) FROM knowledge_items WHERE id = ? AND status = 'RETIRED' "
                + "AND retired_at IS NOT NULL", toolKnowledgeId)).isEqualTo(1);

        assertThat(approvalStatus(legacyAsk)).isEqualTo("EXPIRED");
        assertThat(approvalStatus(reviewAsk)).as("a live review ask must survive the upgrade").isEqualTo("PENDING");
        assertThat(approvalStatus(clarificationAsk)).as("a live clarification ask must survive").isEqualTo("PENDING");
        assertThat(approvalStatus(acpAsk)).as("native ACP asks own their lifecycle").isEqualTo("PENDING");

        assertThat(count("SELECT COUNT(*) FROM system_config WHERE config_key LIKE 'harness.%' "
                + "OR config_key LIKE 'circuit.breaker.%' OR config_key LIKE 'adk.%'")).isZero();
        assertThat(count("SELECT COUNT(*) FROM system_config WHERE config_key = 'v69.survivor.config'"))
                .as("unrelated configuration must be preserved").isEqualTo(1);
    }

    /**
     * V89 drops the legacy SDD workflow/DoD storage and the seeded development-workflow
     * template. Standalone kanban and the remaining knowledge rows must survive, so the
     * drop is asserted alongside the tables that are still there.
     */
    @Test
    void v89_dropsLegacyWorkflowAndDodStorage_andKeepsKanbanAndKnowledge() {
        for (String table : List.of("workflow_chains", "dod_records", "dod_stage_reviews", "evidence_items")) {
            Integer tables = jdbcTemplate.queryForObject(
                    "SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE UPPER(TABLE_NAME) = ?",
                    Integer.class, table.toUpperCase());
            assertThat(tables).as("table %s must be dropped by V89", table).isZero();
        }
        assertThat(jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM knowledge_items "
                        + "WHERE id = CAST('d0000001-0000-0000-0000-000000000001' AS UUID)",
                Integer.class))
                .as("the legacy development-workflow template seed must be gone")
                .isZero();
        assertThat(jdbcTemplate.queryForObject("SELECT COUNT(*) FROM kanban_items", Integer.class))
                .as("standalone kanban storage must survive")
                .isNotNull();
    }

    /**
     * V90 adds the dynamic workflow engine storage: seven tables plus the approval
     * payload columns the decision gate reads back. The unique (slug, version) key and
     * the run -> definition foreign key are part of the contract, not just the tables.
     */
    @Test
    void v90_dynamicWorkflowEngine_createsSevenTables_andApprovalPayloadColumns() {
        for (String table : List.of("workflow_definitions", "workflow_runs", "workflow_node_runs",
                "workflow_artifacts", "workflow_events", "decision_lessons", "remote_mcp_servers")) {
            Integer count = jdbcTemplate.queryForObject("SELECT COUNT(*) FROM " + table, Integer.class);
            assertThat(count).as("table %s must exist and be queryable", table).isNotNull();
        }
        for (String column : List.of("ARTIFACT_IDS_JSON", "CONTEXT_MARKDOWN")) {
            Integer count = jdbcTemplate.queryForObject(
                    "SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS "
                            + "WHERE UPPER(TABLE_NAME) = 'APPROVALS' AND UPPER(COLUMN_NAME) = ?",
                    Integer.class, column);
            assertThat(count).as("approvals.%s must be added by V90", column).isEqualTo(1);
        }

        String definitionId = UUID.randomUUID().toString();
        jdbcTemplate.update("INSERT INTO workflow_definitions (id, slug, version, status, name, category, "
                        + "definition_yaml, created_by, created_at, updated_at) "
                        + "VALUES (?, ?, 1, 'DRAFT', 'Probe', 'CUSTOM', 'slug: probe', 'USER', "
                        + "CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
                definitionId, "probe-" + definitionId);
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> jdbcTemplate.update(
                        "INSERT INTO workflow_definitions (id, slug, version, status, name, category, "
                                + "definition_yaml, created_by, created_at, updated_at) "
                                + "VALUES (?, ?, 1, 'DRAFT', 'Duplicate', 'CUSTOM', 'slug: probe', 'USER', "
                                + "CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
                        UUID.randomUUID().toString(), "probe-" + definitionId))
                .as("(slug, version) must be unique")
                .isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);

        // V95 drops fk_wf_runs_def so a safe definition delete keeps historical runs:
        // runs carry their own slug/version snapshot, and the active-run guard lives in
        // the service rather than in a schema constraint.
        String orphanDefinitionId = UUID.randomUUID().toString();
        String orphanRunId = UUID.randomUUID().toString();
        jdbcTemplate.update("INSERT INTO workflow_runs (id, definition_id, definition_slug, definition_version, "
                        + "title, status, triggered_by, created_at, updated_at) "
                        + "VALUES (?, ?, 'probe', 1, 'Orphan', 'PENDING', 'USER', "
                        + "CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
                orphanRunId, orphanDefinitionId);
        assertThat(jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM workflow_runs WHERE id = ?", Integer.class, orphanRunId))
                .as("a historical run survives without its definition row (V95)")
                .isEqualTo(1);
    }

    /**
     * V91 widens {@code workflow_artifacts.inline_content} from TEXT to MEDIUMTEXT so
     * large inline HTML reports survive persistence; the widening is nullable and
     * re-appliable like V75.
     */
    @Test
    void v91_widensWorkflowArtifactInlineContentToMediumtext() {
        List<java.util.Map<String, Object>> columns = jdbcTemplate.queryForList(
                "SELECT data_type, is_nullable, character_maximum_length FROM information_schema.columns"
                        + " WHERE table_name = 'WORKFLOW_ARTIFACTS' AND column_name = 'INLINE_CONTENT'");
        assertThat(columns).as("workflow_artifacts.inline_content exists").hasSize(1);
        assertThat(columns.get(0).get("IS_NULLABLE"))
                .as("the widening keeps the nullable contract")
                .isEqualTo("YES");
        assertThat(((Number) columns.get(0).get("CHARACTER_MAXIMUM_LENGTH")).longValue())
                .as("inline_content is at least MEDIUMTEXT wide")
                .isGreaterThanOrEqualTo(16_777_215L);

        // Re-applying the same MODIFY COLUMN is a no-op on H2 MODE=MySQL, just as on MariaDB.
        jdbcTemplate.execute("ALTER TABLE workflow_artifacts MODIFY COLUMN inline_content MEDIUMTEXT");
        jdbcTemplate.execute("ALTER TABLE workflow_artifacts MODIFY COLUMN inline_content MEDIUMTEXT");

        String largeHtml = "<!doctype html>" + "z".repeat(80_000) + "<p>TAIL</p>";
        String artifactId = UUID.randomUUID().toString();
        jdbcTemplate.update("INSERT INTO workflow_artifacts (id, workflow_run_id, node_run_id, name, "
                        + "kind, mime_type, storage_uri, inline_content, size_bytes, created_at) "
                        + "VALUES (?, 'wf-v91', NULL, 'large.html', 'HTML', 'text/html', ?, ?, ?, "
                        + "CURRENT_TIMESTAMP)",
                artifactId, "inline:" + artifactId, largeHtml, (long) largeHtml.length());
        String loaded = jdbcTemplate.queryForObject(
                "SELECT inline_content FROM workflow_artifacts WHERE id = ?", String.class, artifactId);
        assertThat(loaded).isEqualTo(largeHtml);
    }

    private UUID insertAsk(UUID runId, String askType, String source) {
        UUID id = UUID.randomUUID();
        jdbcTemplate.update("INSERT INTO approvals (id, run_id, status, requested_at, "
                + "approval_type, ask_type, source) VALUES (?, ?, 'PENDING', CURRENT_TIMESTAMP, "
                + "'TOOL_CALL', ?, ?)", id, runId, askType, source);
        return id;
    }

    private String approvalStatus(UUID id) {
        return jdbcTemplate.queryForObject("SELECT status FROM approvals WHERE id = ?", String.class, id);
    }

    private int count(String sql, Object... args) {
        Integer value = jdbcTemplate.queryForObject(sql, Integer.class, args);
        return value == null ? 0 : value;
    }

    private List<String> v69Statements() throws IOException {
        String sql = new ClassPathResource("db/migration/V69__retire_legacy_execution_surface.sql")
                .getContentAsString(StandardCharsets.UTF_8);
        String withoutComments = Arrays.stream(sql.split("\n"))
                .filter(line -> !line.trim().startsWith("--"))
                .collect(Collectors.joining("\n"));
        return Arrays.stream(withoutComments.split(";"))
                .map(String::trim)
                .filter(statement -> !statement.isBlank())
                // V83 drops these tables, so the final schema cannot replay V69's deletes;
                // v83_dropsRetiredLegacyTables asserts the drop itself.
                .filter(statement -> !DROPPED_BY_V83.stream().anyMatch(statement::contains))
                .toList();
    }

    private static final List<String> DROPPED_BY_V83 =
            List.of("agent_tools", "skill_tools", "role_tool_templates", "action_shadow_copies");

    /**
     * V60: approvals gain a provenance column. Legacy rows (created before the migration) must
     * read back as LEGACY_GATE, so the column is NOT NULL with a database-level default — the
     * entity-side default alone cannot cover rows written by raw SQL or older code.
     */
    @Test
    void approvalsSourceColumn_existsWithLegacyGateDefault() {
        String columnDefault = jdbcTemplate.queryForObject(
                "SELECT COLUMN_DEFAULT FROM INFORMATION_SCHEMA.COLUMNS " +
                        "WHERE UPPER(TABLE_NAME) = 'APPROVALS' AND UPPER(COLUMN_NAME) = 'SOURCE'",
                String.class);
        assertThat(columnDefault)
                .as("approvals.source must default to LEGACY_GATE for pre-existing rows")
                .contains("LEGACY_GATE");

        String isNullable = jdbcTemplate.queryForObject(
                "SELECT IS_NULLABLE FROM INFORMATION_SCHEMA.COLUMNS " +
                        "WHERE UPPER(TABLE_NAME) = 'APPROVALS' AND UPPER(COLUMN_NAME) = 'SOURCE'",
                String.class);
        assertThat(isNullable).as("approvals.source must be NOT NULL").isEqualTo("NO");
    }

    /**
     * V83 drops the storage V69 emptied plus the action-pipeline shadow copies, and
     * removes the token-ceiling seed the removed clamp read. Asserted against the
     * schema itself: a fresh database never creates rows here, so only the table
     * list proves the drop.
     */
    @Test
    void v83_dropsRetiredLegacyTables_andTheTokenCeilingSeed() {
        for (String table : DROPPED_BY_V83) {
            Integer tables = jdbcTemplate.queryForObject(
                    "SELECT COUNT(*) FROM INFORMATION_SCHEMA.TABLES WHERE UPPER(TABLE_NAME) = ?",
                    Integer.class, table.toUpperCase());
            assertThat(tables).as("table %s must be dropped by V83", table).isZero();
        }
        assertThat(count("SELECT COUNT(*) FROM system_config WHERE config_key = 'llm.max.tokens.ceiling'"))
                .as("the unused per-request token ceiling seed must be gone")
                .isZero();
    }
}
