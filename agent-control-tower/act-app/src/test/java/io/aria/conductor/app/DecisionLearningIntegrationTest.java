package io.aria.conductor.app;

import io.aria.conductor.app.starter.StarterWorkflowInitializer;
import io.aria.conductor.common.repository.WorkflowDefinitionRepository;
import io.aria.conductor.execution.workflow.dsl.WorkflowYamlParser;
import io.aria.conductor.execution.workflow.engine.WorkflowDefinitionService;
import io.aria.conductor.mcp.tools.DynamicWorkflowTools;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.context.ApplicationContext;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * W4 end-to-end proof of the compounding loop: a rejected gate with an operator
 * comment immediately becomes a VERIFIED lesson promoted into governed memory
 * (auto-verified, no manual verify step), and {@code list_lessons_learned}
 * returns it. The starter workflow templates are seeded, valid and idempotent.
 */
class DecisionLearningIntegrationTest extends BaseH2IntegrationTest {

    @Autowired
    TestRestTemplate restTemplate;

    @Autowired
    ApplicationContext applicationContext;

    @Autowired
    WorkflowDefinitionRepository definitionRepository;

    @Autowired
    WorkflowDefinitionService definitionService;

    @Autowired
    DynamicWorkflowTools workflowTools;

    @Autowired
    WorkflowYamlParser workflowYamlParser;

    @Test
    void aRejectedGateBecomesAVerifiedLessonInGovernedMemory() {
        String slug = "learning-e2e-" + UUID.randomUUID().toString().substring(0, 8);
        String rule = "Never merge an on-call fix without a passing QA run";
        Map<String, Object> definition = post("/api/v1/workflows/definitions", Map.of(
                "slug", slug,
                "name", "Learning E2E",
                "description", "gate -> end",
                "category", "CUSTOM",
                "yaml", gateWorkflowYaml(slug)));
        String definitionId = String.valueOf(definition.get("id"));

        restTemplate.exchange("/api/v1/workflows/definitions/" + definitionId + "/publish",
                HttpMethod.POST, HttpEntity.EMPTY, Map.class);
        Map<String, Object> run = post("/api/v1/workflows/runs", Map.of(
                "definitionId", definitionId, "title", "Learning run", "triggeredBy", "USER"));
        String runId = String.valueOf(run.get("id"));
        String approvalId = String.valueOf(nodeRun(get("/api/v1/workflows/runs/" + runId), "review")
                .get("approvalId"));

        Map<String, Object> decided = post("/api/v1/approvals/" + approvalId + "/decide",
                Map.of("approved", false, "reason", rule));
        assertThat(decided).containsEntry("status", "processed");

        Map<String, Object> verified = firstLesson("/api/v1/lessons?domain=" + slug
                + "&status=VERIFIED", slug);
        assertThat(verified).containsEntry("ruleSummary", rule)
                .containsEntry("userDecision", "REJECTED")
                .containsEntry("status", "VERIFIED");
        String memoryFactId = String.valueOf(verified.get("memoryFactId"));
        assertThat(memoryFactId).isNotBlank().isNotEqualTo("null");

        String learned = workflowTools.listLessonsLearned(slug, "VERIFIED");
        assertThat(learned).contains("\"ok\":true")
                .contains(rule)
                .contains("memoryFactId")
                .contains(memoryFactId);
    }

    @Test
    void starterWorkflowTemplatesAreDisabledByDefaultAndSeedWhenExplicitlyEnabled() {
        assertThat(applicationContext.getBeansOfType(StarterWorkflowInitializer.class))
                .as("starter seeding is off by default")
                .isEmpty();

        ResponseEntity<List> beforeSeed = restTemplate.getForEntity(
                "/api/v1/workflows/definitions?status=ACTIVE", List.class);
        assertThat(beforeSeed.getStatusCode()).isEqualTo(HttpStatus.OK);
        List<Map<String, Object>> beforeActive = beforeSeed.getBody();
        assertThat(beforeActive).extracting(definition -> definition.get("slug"))
                .doesNotContain("pa-daily-brief", "sdd-homelab-uat", "factory-3d-print");

        StarterWorkflowInitializer starterInitializer =
                new StarterWorkflowInitializer(definitionRepository, definitionService);
        assertThat(starterInitializer.seed()).isEqualTo(3);
        assertThat(starterInitializer.seed()).isZero();

        ResponseEntity<List> response = restTemplate.getForEntity(
                "/api/v1/workflows/definitions?status=ACTIVE", List.class);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        List<Map<String, Object>> active = response.getBody();
        assertThat(active).extracting(definition -> definition.get("slug"))
                .contains("pa-daily-brief", "sdd-homelab-uat", "factory-3d-print");

        for (String slug : List.of("pa-daily-brief", "sdd-homelab-uat", "factory-3d-print")) {
            String yaml = (String) active.stream()
                    .filter(definition -> slug.equals(definition.get("slug")))
                    .findFirst().orElseThrow().get("definitionYaml");
            assertThat(workflowYamlParser.parseAndValidate(yaml).slug()).isEqualTo(slug);
        }
    }

    private Map<String, Object> firstLesson(String path, String domain) {
        ResponseEntity<List> response = restTemplate.getForEntity(path, List.class);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> lessons = response.getBody();
        return lessons.stream()
                .filter(lesson -> domain.equals(lesson.get("domain")))
                .findFirst().orElseThrow();
    }

    private static Map<String, Object> nodeRun(Map<String, Object> detail, String nodeId) {
        return ((List<Map<String, Object>>) detail.get("nodeRuns")).stream()
                .filter(node -> nodeId.equals(node.get("nodeId")))
                .findFirst().orElseThrow();
    }

    private Map<String, Object> post(String path, Object body) {
        ResponseEntity<Map> response = restTemplate.postForEntity(path, body, Map.class);
        assertThat(response.getStatusCode().is2xxSuccessful())
                .as("POST %s -> %s (%s)", path, response.getStatusCode(), response.getBody())
                .isTrue();
        return response.getBody();
    }

    private Map<String, Object> get(String path) {
        ResponseEntity<Map> response = restTemplate.getForEntity(path, Map.class);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        return response.getBody();
    }

    private static String gateWorkflowYaml(String slug) {
        return """
                slug: %s
                name: Learning E2E
                category: CUSTOM
                entry: review
                nodes:
                  - id: review
                    kind: GATE
                    prompt: "Decide whether this change may merge"
                    gate:
                      mode: APPROVE_REJECT
                    routes:
                      - when: decision == 'APPROVED'
                        goto: END
                      - when: decision == 'REJECTED'
                        goto: END
                """.formatted(slug);
    }
}
