package io.aria.conductor.app;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * End-to-end proof of the dynamic workflow engine: create a draft YAML
 * ({@code tool -> gate -> report}), publish it, start a run that parks on the
 * decision gate, decide it, and verify the artifact bus, the {@code workflow_events}
 * audit log, and a fork/replay from both the gate and the report stage.
 */
class DynamicWorkflowIntegrationTest extends BaseH2IntegrationTest {

    @Autowired
    TestRestTemplate restTemplate;

    /**
     * UAT regression: invalid YAML must be a 400 with the parser's reason, not the
     * global advice's 500. This exercises the real application context, so the
     * scoped workflow advice's ordering versus {@code GlobalExceptionHandler} is
     * what the assertion depends on.
     */
    @Test
    void invalidYamlIsRejectedWith400() {
        ResponseEntity<Map> response = restTemplate.postForEntity(
                "/api/v1/workflows/definitions",
                Map.of("slug", "bad-" + UUID.randomUUID().toString().substring(0, 8),
                        "name", "Bad",
                        "category", "CUSTOM",
                        "yaml", """
                                slug: bad
                                name: Bad
                                category: CUSTOM
                                entry: a
                                nodes:
                                  - id: a
                                    kind: TOOL
                                    tool: get_time
                                    script: rm -rf /
                                    next: END
                                """),
                Map.class);

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(response.getBody()).containsEntry("error", "INVALID_WORKFLOW");
        assertThat(String.valueOf(response.getBody().get("message"))).contains("script");
    }

    @Test
    void toolGateReportRunsDecidesAndReplaysFromAStage() {
        String slug = "dynamic-e2e-" + UUID.randomUUID().toString().substring(0, 8);

        Map<String, Object> definition = post("/api/v1/workflows/definitions", Map.of(
                "slug", slug,
                "name", "Dynamic E2E",
                "description", "tool -> gate -> report",
                "category", "CUSTOM",
                "yaml", workflowYaml(slug)));
        String definitionId = String.valueOf(definition.get("id"));
        assertThat(definitionId).isNotBlank();

        ResponseEntity<Map> published = restTemplate.exchange(
                "/api/v1/workflows/definitions/" + definitionId + "/publish",
                HttpMethod.POST, HttpEntity.EMPTY, Map.class);
        assertThat(published.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(published.getBody()).containsEntry("status", "ACTIVE");

        Map<String, Object> run = post("/api/v1/workflows/runs", Map.of(
                "definitionId", definitionId,
                "title", "E2E run",
                "triggeredBy", "USER",
                "inputs", Map.of("customer", "Ada")));
        String runId = String.valueOf(run.get("id"));
        assertThat(run).containsEntry("status", "WAITING_DECISION");

        Map<String, Object> detail = get("/api/v1/workflows/runs/" + runId);
        Map<String, Object> gateNode = nodeRun(detail, "review");
        String approvalId = String.valueOf(gateNode.get("approvalId"));
        assertThat(approvalId).isNotBlank().isNotEqualTo("null");

        Map<String, Object> approval = get("/api/v1/approvals/" + approvalId);
        assertThat(approval).containsEntry("status", "PENDING");
        assertThat(String.valueOf(approval.get("contextMarkdown"))).contains("Ada");
        assertThat(approval.get("artifactIdsJson")).isNotNull();

        Map<String, Object> decided = post("/api/v1/approvals/" + approvalId + "/decide",
                Map.of("approved", true, "reason", "approved in e2e"));
        assertThat(decided).containsEntry("status", "processed");

        Map<String, Object> completed = get("/api/v1/workflows/runs/" + runId);
        @SuppressWarnings("unchecked")
        Map<String, Object> completedRun = (Map<String, Object>) completed.get("run");
        assertThat(completedRun).containsEntry("status", "COMPLETED");

        List<Map<String, Object>> artifacts = (List<Map<String, Object>>) completed.get("artifacts");
        assertThat(artifacts).isNotEmpty();
        Map<String, Object> htmlArtifact = artifacts.stream()
                .filter(artifact -> "HTML".equals(artifact.get("kind")))
                .findFirst().orElseThrow();
        String artifactId = String.valueOf(htmlArtifact.get("id"));

        ResponseEntity<String> fullContent = restTemplate.getForEntity(
                "/api/v1/artifacts/" + artifactId + "/content", String.class);
        assertThat(fullContent.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(fullContent.getHeaders().getFirst("Accept-Ranges")).isEqualTo("bytes");
        assertThat(fullContent.getBody()).contains("Report for Ada");

        ResponseEntity<byte[]> partial = exchangeWithRange(artifactId, "bytes=0-9");
        assertThat(partial.getStatusCode()).isEqualTo(HttpStatus.PARTIAL_CONTENT);
        assertThat(partial.getHeaders().getFirst("Content-Range")).startsWith("bytes 0-9/");
        assertThat(partial.getBody()).hasSize(10);

        ResponseEntity<byte[]> unsatisfiable = exchangeWithRange(artifactId, "bytes=999999-1000000");
        assertThat(unsatisfiable.getStatusCode()).isEqualTo(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
        assertThat(unsatisfiable.getHeaders().getFirst("Content-Range")).startsWith("bytes */");

        List<Map<String, Object>> events = (List<Map<String, Object>>) completed.get("events");
        assertThat(events).extracting(event -> event.get("eventType"))
                .contains("WORKFLOW_STARTED", "NODE_ENTERED", "TOOL_INVOKED", "GATE_OPENED",
                        "GATE_DECIDED", "REPORT_GENERATED", "WORKFLOW_COMPLETED");

        // Replay from the gate forks a new run and parks on a fresh decision.
        Map<String, Object> gateFork = post("/api/v1/workflows/runs/" + runId + "/replay",
                Map.of("fromNodeId", "review"));
        assertThat(gateFork).containsEntry("parentRunId", runId)
                .containsEntry("resumedFromNodeId", "review")
                .containsEntry("status", "WAITING_DECISION");

        // Replay from the report forks a new run that completes deterministically.
        Map<String, Object> reportFork = post("/api/v1/workflows/runs/" + runId + "/replay",
                Map.of("fromNodeId", "report"));
        assertThat(reportFork).containsEntry("parentRunId", runId)
                .containsEntry("resumedFromNodeId", "report")
                .containsEntry("status", "COMPLETED");
        Map<String, Object> reportForkDetail =
                get("/api/v1/workflows/runs/" + reportFork.get("id"));
        // The completed gate is an upstream node of the report stage, so it is frozen
        // into the fork along with the clock node.
        assertThat((List<Map<String, Object>>) reportForkDetail.get("nodeRuns"))
                .extracting(node -> node.get("nodeId"))
                .containsExactly("clock", "review", "report");
        assertThat((List<Map<String, Object>>) reportForkDetail.get("events"))
                .extracting(event -> event.get("eventType"))
                .contains("RUN_FORKED_FROM_STAGE", "WORKFLOW_COMPLETED");

        // The source run is untouched by either fork.
        Map<String, Object> originalAgain = get("/api/v1/workflows/runs/" + runId);
        assertThat((List<Map<String, Object>>) originalAgain.get("nodeRuns"))
                .extracting(node -> node.get("nodeId"))
                .containsExactly("clock", "review", "report");
    }

    private ResponseEntity<byte[]> exchangeWithRange(String artifactId, String range) {
        HttpHeaders headers = new HttpHeaders();
        headers.set(HttpHeaders.RANGE, range);
        return restTemplate.exchange("/api/v1/artifacts/" + artifactId + "/content",
                HttpMethod.GET, new HttpEntity<>(headers), byte[].class);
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

    private static Map<String, Object> nodeRun(Map<String, Object> detail, String nodeId) {
        return ((List<Map<String, Object>>) detail.get("nodeRuns")).stream()
                .filter(node -> nodeId.equals(node.get("nodeId")))
                .findFirst().orElseThrow();
    }

    private static String workflowYaml(String slug) {
        return """
                slug: %s
                name: Dynamic E2E
                category: CUSTOM
                entry: clock
                inputs:
                  - name: customer
                    type: STRING
                    required: true
                nodes:
                  - id: clock
                    kind: TOOL
                    tool: get_time
                    args:
                      customer: "{{inputs.customer}}"
                    next: review
                  - id: review
                    kind: GATE
                    prompt: "Decision for {{inputs.customer}}"
                    gate:
                      mode: APPROVE_REJECT
                    routes:
                      - when: decision == 'APPROVED'
                        goto: report
                      - when: decision == 'REJECTED'
                        goto: END
                  - id: report
                    kind: REPORT
                    report: customer-summary
                    prompt: "<h1>Report for {{inputs.customer}}</h1><p>{{nodes.clock.output.data.now}}</p>"
                    next: END
                """.formatted(slug);
    }
}
