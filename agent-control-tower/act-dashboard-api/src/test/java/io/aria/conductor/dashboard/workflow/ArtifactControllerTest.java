package io.aria.conductor.dashboard.workflow;

import io.aria.conductor.common.model.WorkflowArtifact;
import io.aria.conductor.common.repository.WorkflowArtifactRepository;
import io.aria.conductor.execution.artifact.ArtifactContent;
import io.aria.conductor.execution.artifact.ArtifactKind;
import io.aria.conductor.execution.artifact.ArtifactNotFoundException;
import io.aria.conductor.execution.artifact.ArtifactService;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class ArtifactControllerTest {

    private final ArtifactService service = mock(ArtifactService.class);
    private final WorkflowArtifactRepository repository = mock(WorkflowArtifactRepository.class);
    private final ArtifactController controller = new ArtifactController(service, repository);

    @Test
    void registersInlineLinkAndFileArtifacts() {
        WorkflowArtifact inline = artifact("a-1");
        WorkflowArtifact link = artifact("a-2");
        WorkflowArtifact file = artifact("a-3");
        when(service.registerInline(eq("run"), eq("node"), eq("r.html"), eq(ArtifactKind.HTML),
                eq("text/html"), eq("<h1>x</h1>"), any())).thenReturn(inline);
        when(service.registerLink(eq("run"), eq("node"), eq("link"), eq("https://x"),
                eq("text/plain"), any())).thenReturn(link);
        when(service.registerFile(eq("run"), eq("node"), eq("f.bin"), eq(ArtifactKind.FILE),
                eq("application/octet-stream"), any(byte[].class), any())).thenReturn(file);

        assertThat(controller.register(new ArtifactController.RegisterArtifactRequest(
                "run", "node", "r.html", "HTML", "text/html", "<h1>x</h1>", null, null, null))
                .getBody()).isSameAs(inline);
        assertThat(controller.register(new ArtifactController.RegisterArtifactRequest(
                "run", "node", "link", null, "text/plain", null, null, "https://x", null))
                .getBody()).isSameAs(link);
        assertThat(controller.register(new ArtifactController.RegisterArtifactRequest(
                "run", "node", "f.bin", "FILE", "application/octet-stream", null,
                "AAEC", null, null)).getBody()).isSameAs(file);
    }

    @Test
    void rejectsInvalidRegistrationInput() {
        assertThatThrownBy(() -> controller.register(new ArtifactController.RegisterArtifactRequest(
                "run", "node", null, "TEXT", null, "x", null, null, null)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> controller.register(new ArtifactController.RegisterArtifactRequest(
                "run", "node", "n", "NOPE", null, "x", null, null, null)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("kind");
    }

    @Test
    void uploadStreamsMultipartFileAndReturnsCreatedSummary() throws Exception {
        byte[] bytes = ("<h1>report</h1>" + "x".repeat(70_000)).getBytes(StandardCharsets.UTF_8);
        MockMultipartFile file = new MockMultipartFile("file", "report.html", "text/html", bytes);
        WorkflowArtifact artifact = WorkflowArtifact.builder()
                .id("art-1").workflowRunId("run-9").nodeRunId("node-9")
                .name("report.html").kind("HTML").mimeType("text/html")
                .sizeBytes((long) bytes.length).build();
        when(service.registerFileStream(eq("run-9"), eq("node-9"), eq("report.html"),
                eq(ArtifactKind.HTML), eq("text/html"), any(InputStream.class), isNull()))
                .thenReturn(artifact);

        var response = controller.upload("run-9", file, "node-9", null, null);

        assertThat(response.getStatusCode().value()).isEqualTo(201);
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().artifactId()).isEqualTo("art-1");
        assertThat(response.getBody().name()).isEqualTo("report.html");
        assertThat(response.getBody().sizeBytes()).isEqualTo((long) bytes.length);
        assertThat(response.getBody().mimeType()).isEqualTo("text/html");
        assertThat(response.getBody().kind()).isEqualTo("HTML");
        assertThat(response.getBody().downloadUrl())
                .isEqualTo("/api/v1/artifacts/art-1/content");
        verify(service).registerFileStream(eq("run-9"), eq("node-9"), eq("report.html"),
                eq(ArtifactKind.HTML), eq("text/html"), any(InputStream.class), isNull());
    }

    @Test
    void uploadSanitizesTheOriginalFilenameAndGuessesMimeTypeFromIt() throws Exception {
        byte[] bytes = new byte[] {1, 2, 3};
        MockMultipartFile file = new MockMultipartFile("file", "C:\\fakepath\\shot.PNG",
                "application/octet-stream", bytes);
        when(service.registerFileStream(eq("run-1"), isNull(), eq("shot.PNG"),
                eq(ArtifactKind.IMAGE), eq("image/png"), any(InputStream.class), isNull()))
                .thenReturn(WorkflowArtifact.builder()
                        .id("art-2").name("shot.PNG").kind("IMAGE").mimeType("image/png")
                        .sizeBytes(3L).build());

        var response = controller.upload("run-1", file, null, null, null);

        assertThat(response.getStatusCode().value()).isEqualTo(201);
        assertThat(response.getBody().mimeType()).isEqualTo("image/png");
        assertThat(response.getBody().kind()).isEqualTo("IMAGE");
        verify(service).registerFileStream(eq("run-1"), isNull(), eq("shot.PNG"),
                eq(ArtifactKind.IMAGE), eq("image/png"), any(InputStream.class), isNull());
    }

    @Test
    void uploadRequiresAFile() {
        assertThatThrownBy(() -> controller.upload("run-1", null, null, null, null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("file");
    }

    @Test
    void getReturnsArtifactOrThrowsNotFound() {
        WorkflowArtifact artifact = artifact("a-1");
        when(repository.findById("a-1")).thenReturn(Optional.of(artifact));
        assertThat(controller.get("a-1").getBody()).isSameAs(artifact);

        when(repository.findById("missing")).thenReturn(Optional.empty());
        assertThatThrownBy(() -> controller.get("missing"))
                .isInstanceOf(ArtifactNotFoundException.class);
    }

    @Test
    void contentReturnsFullPartialAndUnsatisfiableResponses() {
        byte[] fullBody = "hello".getBytes();
        when(service.loadContentRange("a-1", null))
                .thenReturn(new ArtifactContent(200, fullBody, "text/plain", 5L, null, "bytes"));
        var full = controller.content("a-1", null);
        assertThat(full.getStatusCode().value()).isEqualTo(200);
        assertThat(full.getBody()).isEqualTo(fullBody);
        assertThat(full.getHeaders().getFirst("Accept-Ranges")).isEqualTo("bytes");
        assertThat(full.getHeaders().getFirst("Content-Length")).isEqualTo("5");

        byte[] slice = "ell".getBytes();
        when(service.loadContentRange("a-1", "bytes=1-3"))
                .thenReturn(new ArtifactContent(206, slice, "text/plain", 5L,
                        "bytes 1-3/5", "bytes"));
        var partial = controller.content("a-1", "bytes=1-3");
        assertThat(partial.getStatusCode().value()).isEqualTo(206);
        assertThat(partial.getHeaders().getFirst("Content-Range")).isEqualTo("bytes 1-3/5");

        when(service.loadContentRange("a-1", "bytes=9-10"))
                .thenReturn(new ArtifactContent(416, new byte[0], "application/octet-stream",
                        5L, "bytes */5", "bytes"));
        var unsatisfiable = controller.content("a-1", "bytes=9-10");
        assertThat(unsatisfiable.getStatusCode().value()).isEqualTo(416);
        assertThat(unsatisfiable.getHeaders().getFirst("Content-Range")).isEqualTo("bytes */5");
    }

    @Test
    void contentAlwaysAddsNosniffAndSandboxCspHeaders() {
        byte[] body = "<h1>x</h1>".getBytes(StandardCharsets.UTF_8);
        when(service.loadContentRange("a-1", null))
                .thenReturn(new ArtifactContent(200, body, "text/html", body.length, null, "bytes"));

        var response = controller.content("a-1", null);

        assertThat(response.getHeaders().getFirst("X-Content-Type-Options")).isEqualTo("nosniff");
        assertThat(response.getHeaders().getFirst("Content-Security-Policy"))
                .isEqualTo("sandbox; default-src 'none'");
    }

    @Test
    void activeMimeTypesForceAttachmentWithSanitizedFilename() {
        String[] activeTypes = {
                "text/html", "TEXT/HTML; charset=UTF-8", "image/svg+xml",
                "application/xhtml+xml", "application/javascript", "text/javascript"
        };
        for (String mime : activeTypes) {
            when(service.loadContentRange("a-1", null))
                    .thenReturn(new ArtifactContent(200, new byte[]{1}, mime, 1L, null, "bytes"));
            when(repository.findById("a-1")).thenReturn(Optional.of(WorkflowArtifact.builder()
                    .id("a-1").name("report\"evil\r\n.html").kind("HTML").mimeType(mime).build()));

            var response = controller.content("a-1", null);

            String disposition = response.getHeaders().getFirst("Content-Disposition");
            assertThat(disposition).as("mime=%s", mime)
                    .startsWith("attachment; filename=\"")
                    .doesNotContain("\r")
                    .doesNotContain("\n")
                    .contains("report_evil__.html");
            assertThat(response.getHeaders().getFirst("Content-Security-Policy"))
                    .isEqualTo("sandbox; default-src 'none'");
        }
    }

    @Test
    void activeMimeTypeFallsBackToArtifactIdWhenArtifactIsMissing() {
        when(service.loadContentRange("a-1", null))
                .thenReturn(new ArtifactContent(200, new byte[]{1}, "text/html", 1L, null, "bytes"));
        when(repository.findById("a-1")).thenReturn(Optional.empty());

        var response = controller.content("a-1", null);

        assertThat(response.getHeaders().getFirst("Content-Disposition"))
                .startsWith("attachment; filename=\"").contains("a-1");
    }

    private static WorkflowArtifact artifact(String id) {
        return WorkflowArtifact.builder()
                .id(id).workflowRunId("run").nodeRunId("node").name("n")
                .kind("HTML").mimeType("text/html").storageUri("inline:" + id)
                .inlineContent("<h1>x</h1>").build();
    }
}
