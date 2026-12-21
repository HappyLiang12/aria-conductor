package io.aria.conductor.app;

import io.aria.conductor.common.model.WorkflowArtifact;
import io.aria.conductor.common.repository.WorkflowArtifactRepository;
import io.aria.conductor.execution.artifact.ArtifactKind;
import io.aria.conductor.execution.artifact.ArtifactService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;

import java.nio.charset.StandardCharsets;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * End-to-end proof of direct multipart artifact upload and MEDIUMTEXT inline
 * storage: a large HTML report (>64 KiB) uploads straight to disk under the
 * artifact root, downloads back byte-for-byte, and an inline HTML artifact larger
 * than the old TEXT boundary round-trips through the database.
 */
class ArtifactMultipartIntegrationTest extends BaseH2IntegrationTest {

    @Autowired
    TestRestTemplate restTemplate;

    @Autowired
    ArtifactService artifactService;

    @Autowired
    WorkflowArtifactRepository artifacts;

    @Test
    void multipartUploadStoresLargeHtmlAndServesItBack() {
        byte[] html = ("<!doctype html><html><body>" + "x".repeat(80_000)
                + "<p>TAIL</p></body></html>").getBytes(StandardCharsets.UTF_8);
        MultiValueMap<String, Object> body = new LinkedMultiValueMap<>();
        body.add("file", new ByteArrayResource(html) {
            @Override
            public String getFilename() {
                return "report.html";
            }
        });
        body.add("nodeRunId", "node-1");
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.MULTIPART_FORM_DATA);

        ResponseEntity<Map> response = restTemplate.postForEntity(
                "/api/v1/workflows/runs/wf-run-1/artifacts",
                new HttpEntity<>(body, headers), Map.class);

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        Map<?, ?> uploaded = response.getBody();
        assertThat(uploaded).isNotNull();
        assertThat((String) uploaded.get("artifactId")).isNotBlank();
        assertThat(uploaded.get("name")).isEqualTo("report.html");
        assertThat(((Number) uploaded.get("sizeBytes")).longValue()).isEqualTo((long) html.length);
        assertThat(uploaded.get("mimeType")).isEqualTo("text/html");
        assertThat(uploaded.get("kind")).isEqualTo("HTML");
        assertThat(uploaded.get("downloadUrl"))
                .isEqualTo("/api/v1/artifacts/" + uploaded.get("artifactId") + "/content");

        ResponseEntity<byte[]> download = restTemplate.getForEntity(
                String.valueOf(uploaded.get("downloadUrl")), byte[].class);
        assertThat(download.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(download.getHeaders().getContentType()).isNotNull();
        assertThat(download.getHeaders().getContentType().toString()).startsWith("text/html");
        assertThat(download.getBody()).isEqualTo(html);
    }

    @Test
    void multipartUploadDetectsBinaryKindAndAcceptsExplicitFields() {
        byte[] png = new byte[] {(byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A};
        MultiValueMap<String, Object> body = new LinkedMultiValueMap<>();
        body.add("file", new ByteArrayResource(png) {
            @Override
            public String getFilename() {
                return "shot.png";
            }
        });
        body.add("name", "home-screen.png");
        body.add("mimeType", "image/png");
        HttpHeaders headers = new HttpHeaders();
        headers.setContentType(MediaType.MULTIPART_FORM_DATA);

        ResponseEntity<Map> response = restTemplate.postForEntity(
                "/api/v1/workflows/runs/wf-run-2/artifacts",
                new HttpEntity<>(body, headers), Map.class);

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        Map<?, ?> uploaded = response.getBody();
        assertThat(uploaded).isNotNull();
        assertThat(uploaded.get("name")).isEqualTo("home-screen.png");
        assertThat(uploaded.get("kind")).isEqualTo("IMAGE");
        assertThat(uploaded.get("mimeType")).isEqualTo("image/png");
        assertThat(((Number) uploaded.get("sizeBytes")).longValue()).isEqualTo((long) png.length);
    }

    @Test
    void inlineHtmlLargerThan64KiBRoundTripsThroughTheRepositoryAndContentEndpoint() {
        String html = "<!doctype html><h1>Big Report</h1>" + "y".repeat(80_000)
                + "<p>TAIL-REPORT</p>";

        WorkflowArtifact artifact = artifactService.registerInline("wf-run-inline", "node-2",
                "big-report.html", ArtifactKind.HTML, "text/html", html, null);

        WorkflowArtifact stored = artifacts.findById(artifact.getId()).orElseThrow();
        assertThat(stored.getInlineContent()).hasSize(html.length())
                .endsWith("<p>TAIL-REPORT</p>");
        assertThat(stored.getSizeBytes()).isEqualTo((long) html.getBytes(StandardCharsets.UTF_8).length);

        ResponseEntity<String> content = restTemplate.getForEntity(
                "/api/v1/artifacts/" + artifact.getId() + "/content", String.class);
        assertThat(content.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(content.getBody()).isEqualTo(html);
    }
}
