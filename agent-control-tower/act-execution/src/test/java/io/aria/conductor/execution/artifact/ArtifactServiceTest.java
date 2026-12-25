package io.aria.conductor.execution.artifact;

import io.aria.conductor.common.model.WorkflowArtifact;
import io.aria.conductor.common.repository.WorkflowArtifactRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class ArtifactServiceTest {

    @TempDir
    Path root;

    private WorkflowArtifactRepository repository;
    private ArtifactService service;

    @BeforeEach
    void setUp() {
        repository = mock(WorkflowArtifactRepository.class);
        when(repository.save(any(WorkflowArtifact.class))).thenAnswer(inv -> inv.getArgument(0));
        service = new ArtifactService(repository, root.toString());
    }

    @Test
    void registersAndLoadsInlineText() {
        WorkflowArtifact artifact = service.registerInline("run-1", "node-1", "note.txt",
                ArtifactKind.TEXT, "text/plain", "hello", null);

        assertThat(artifact.getId()).isNotBlank();
        assertThat(artifact.getKind()).isEqualTo("TEXT");
        assertThat(artifact.getStorageUri()).startsWith("inline:");
        assertThat(artifact.getSizeBytes()).isEqualTo(5L);
        assertThat(artifact.getInlineContent()).isEqualTo("hello");

        stubSaved(artifact);
        ArtifactContent content = service.loadContentRange(artifact.getId(), null);
        assertThat(content.status()).isEqualTo(200);
        assertThat(content.contentType()).isEqualTo("text/plain");
        assertThat(bytes(content)).isEqualTo("hello");
        assertThat(content.acceptRanges()).isEqualTo("bytes");
        assertThat(content.contentRange()).isNull();
    }

    @Test
    void registersALinkWithoutContent() {
        WorkflowArtifact artifact = service.registerLink("run-1", null, "dashboard",
                "https://example.test/dashboard", "text/html", null);

        assertThat(artifact.getKind()).isEqualTo("LINK");
        assertThat(artifact.getStorageUri()).isEqualTo("https://example.test/dashboard");
        assertThat(artifact.getInlineContent()).isNull();
        assertThat(artifact.getSizeBytes()).isNull();
    }

    @Test
    void registersHttpAndHttpsLinksCaseInsensitively() {
        WorkflowArtifact http = service.registerLink("run-1", null, "http",
                "http://example.test/a", "text/plain", null);
        WorkflowArtifact upper = service.registerLink("run-1", null, "https",
                "HTTPS://example.test/b", "text/plain", null);

        assertThat(http.getStorageUri()).isEqualTo("http://example.test/a");
        assertThat(upper.getStorageUri()).isEqualTo("HTTPS://example.test/b");
    }

    @org.junit.jupiter.params.ParameterizedTest(name = "rejects link [{0}]")
    @org.junit.jupiter.params.provider.ValueSource(strings = {
            "javascript:alert(1)",
            "JavaScript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "vbscript:msgbox(1)",
            "file:///etc/passwd",
            "ftp://example.test/file",
            "mailto:ops@example.test",
            "example.test/no-scheme",
            "//example.test/protocol-relative",
            "https://",
            "http://",
            "http:// bad host"
    })
    void rejectsLinksWithNonHttpSchemesOrMissingHosts(String url) {
        assertThatThrownBy(() -> service.registerLink("run-1", null, "bad", url, "text/plain", null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("http");
    }

    @Test
    void rejectsInlineRegistrationForFileBackedKinds() {
        assertThatThrownBy(() -> service.registerInline(null, null, "clip.mp4", ArtifactKind.VIDEO,
                "video/mp4", "not really a video", null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("VIDEO");
    }

    @Test
    void writesFileBackedArtifactsUnderTheConfiguredRoot() throws Exception {
        byte[] payload = "collected evidence".getBytes(StandardCharsets.UTF_8);
        WorkflowArtifact artifact = service.registerFile("run-1", "node-1", "evidence.txt",
                ArtifactKind.FILE, "text/plain", payload, null);

        Path written = root.resolve(artifact.getStorageUri());
        assertThat(Files.exists(written)).isTrue();
        assertThat(written.normalize().startsWith(root.normalize())).isTrue();
        assertThat(artifact.getSizeBytes()).isEqualTo(payload.length);

        stubSaved(artifact);
        ArtifactContent content = service.loadContentRange(artifact.getId(), null);
        assertThat(content.status()).isEqualTo(200);
        assertThat(bytes(content)).isEqualTo("collected evidence");
    }

    @Test
    void servesByteRangesFromFileBackedArtifacts() {
        WorkflowArtifact artifact = service.registerFile("run-1", "node-1", "clip.mp4",
                ArtifactKind.VIDEO, "video/mp4", "0123456789".getBytes(StandardCharsets.UTF_8), null);
        stubSaved(artifact);

        ArtifactContent partial = service.loadContentRange(artifact.getId(), "bytes=2-5");
        assertThat(partial.status()).isEqualTo(206);
        assertThat(bytes(partial)).isEqualTo("2345");
        assertThat(partial.contentRange()).isEqualTo("bytes 2-5/10");
        assertThat(partial.contentType()).isEqualTo("video/mp4");

        ArtifactContent suffix = service.loadContentRange(artifact.getId(), "bytes=-2");
        assertThat(suffix.status()).isEqualTo(206);
        assertThat(bytes(suffix)).isEqualTo("89");
    }

    @Test
    void rejectsAFileNameThatContainsPathSegments() {
        assertThatThrownBy(() -> service.registerFile(null, null, "../../evil.txt",
                ArtifactKind.FILE, "text/plain", new byte[] {1}, null))
                .isInstanceOf(ArtifactAccessException.class)
                .hasMessageContaining("path segments");
    }

    @Test
    void streamsAnUploadedFileToDiskEvenWhenItsKindIsNormallyInline() throws Exception {
        byte[] html = ("<h1>report</h1>" + "x".repeat(70_000)).getBytes(StandardCharsets.UTF_8);
        InputStream stream = new ByteArrayInputStream(html);

        WorkflowArtifact artifact = service.registerFileStream("run-1", "node-1", "report.html",
                ArtifactKind.HTML, "text/html", stream, null);

        Path written = root.resolve(artifact.getStorageUri());
        assertThat(Files.exists(written)).isTrue();
        assertThat(written.normalize().startsWith(root.normalize())).isTrue();
        assertThat(artifact.getKind()).isEqualTo("HTML");
        assertThat(artifact.getSizeBytes()).isEqualTo((long) html.length);

        stubSaved(artifact);
        ArtifactContent content = service.loadContentRange(artifact.getId(), null);
        assertThat(content.status()).isEqualTo(200);
        assertThat(content.contentType()).isEqualTo("text/html");
        assertThat(content.body()).isEqualTo(html);
    }

    @Test
    void registerFileStreamRejectsLinkKindsAndPathSegmentNames() {
        assertThatThrownBy(() -> service.registerFileStream(null, null, "link.txt",
                ArtifactKind.LINK, "text/plain", new ByteArrayInputStream(new byte[] {1}), null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("LINK");
        assertThatThrownBy(() -> service.registerFileStream(null, null, "../evil.txt",
                ArtifactKind.FILE, "text/plain", new ByteArrayInputStream(new byte[] {1}), null))
                .isInstanceOf(ArtifactAccessException.class)
                .hasMessageContaining("path segments");
    }

    @Test
    void storesAndLoadsAnInlineHtmlDocumentLargerThan64KiB() {
        byte[] html = ("<!doctype html>" + "x".repeat(80_000)
                + "<!--TAIL-->").getBytes(StandardCharsets.UTF_8);
        String text = new String(html, StandardCharsets.UTF_8);

        WorkflowArtifact artifact = service.registerInline("run-1", "node-1", "big.html",
                ArtifactKind.HTML, "text/html", text, null);
        assertThat(artifact.getSizeBytes()).isEqualTo((long) html.length);
        assertThat(artifact.getInlineContent()).isEqualTo(text);

        stubSaved(artifact);
        ArtifactContent content = service.loadContentRange(artifact.getId(), null);
        assertThat(content.status()).isEqualTo(200);
        assertThat(content.body()).isEqualTo(html);
        assertThat(new String(content.body(), StandardCharsets.UTF_8)).endsWith("<!--TAIL-->");
    }

    @Test
    void rejectsAStoredUriThatEscapesTheRoot() {
        WorkflowArtifact artifact = storedArtifact("FILE", "../../outside.txt");
        when(repository.findById(artifact.getId())).thenReturn(Optional.of(artifact));

        assertThatThrownBy(() -> service.loadContentRange(artifact.getId(), null))
                .isInstanceOf(ArtifactAccessException.class)
                .hasMessageContaining("artifact root");
    }

    @Test
    void rejectsAnAbsoluteStoredUri() {
        WorkflowArtifact artifact = storedArtifact("FILE", "/etc/hosts");
        when(repository.findById(artifact.getId())).thenReturn(Optional.of(artifact));

        assertThatThrownBy(() -> service.loadContentRange(artifact.getId(), null))
                .isInstanceOf(ArtifactAccessException.class)
                .hasMessageContaining("absolute");
    }

    @Test
    void loadsAFullBodyWhenNoRangeIsRequested() {
        ArtifactContent content = loadText("0123456789", null);

        assertThat(content.status()).isEqualTo(200);
        assertThat(bytes(content)).isEqualTo("0123456789");
        assertThat(content.totalLength()).isEqualTo(10);
        assertThat(content.contentRange()).isNull();
    }

    @Test
    void servesByteRangesWith206() {
        ArtifactContent head = loadText("0123456789", "bytes=0-3");
        assertThat(head.status()).isEqualTo(206);
        assertThat(bytes(head)).isEqualTo("0123");
        assertThat(head.contentRange()).isEqualTo("bytes 0-3/10");

        ArtifactContent open = loadText("0123456789", "bytes=5-");
        assertThat(open.status()).isEqualTo(206);
        assertThat(bytes(open)).isEqualTo("56789");
        assertThat(open.contentRange()).isEqualTo("bytes 5-9/10");

        ArtifactContent suffix = loadText("0123456789", "bytes=-3");
        assertThat(suffix.status()).isEqualTo(206);
        assertThat(bytes(suffix)).isEqualTo("789");
        assertThat(suffix.contentRange()).isEqualTo("bytes 7-9/10");

        ArtifactContent clamped = loadText("0123456789", "bytes=8-99");
        assertThat(clamped.status()).isEqualTo(206);
        assertThat(bytes(clamped)).isEqualTo("89");
        assertThat(clamped.contentRange()).isEqualTo("bytes 8-9/10");
    }

    @Test
    void rejectsUnsatisfiableRangesWith416() {
        ArtifactContent beyond = loadText("0123456789", "bytes=99-100");
        assertThat(beyond.status()).isEqualTo(416);
        assertThat(beyond.contentRange()).isEqualTo("bytes */10");
        assertThat(bytes(beyond)).isEmpty();

        ArtifactContent reversed = loadText("0123456789", "bytes=5-2");
        assertThat(reversed.status()).isEqualTo(416);
        assertThat(reversed.contentRange()).isEqualTo("bytes */10");

        ArtifactContent multi = loadText("0123456789", "bytes=0-1,4-5");
        assertThat(multi.status()).isEqualTo(416);
    }

    @Test
    void ignoresAnUnknownRangeUnit() {
        ArtifactContent content = loadText("0123456789", "items=0-1");

        assertThat(content.status()).isEqualTo(200);
        assertThat(bytes(content)).isEqualTo("0123456789");
    }

    @Test
    void failsLoudlyForAMissingArtifact() {
        when(repository.findById("missing")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service.loadContentRange("missing", null))
                .isInstanceOf(ArtifactNotFoundException.class)
                .hasMessageContaining("missing");
    }

    @Test
    void defaultsTheContentTypeWhenNoneIsDeclared() {
        WorkflowArtifact artifact = service.registerInline(null, null, "blob", ArtifactKind.JSON,
                null, "{}", null);
        stubSaved(artifact);

        assertThat(service.loadContentRange(artifact.getId(), null).contentType())
                .isEqualTo("application/octet-stream");
    }

    private ArtifactContent loadText(String text, String range) {
        WorkflowArtifact artifact = service.registerInline(null, null, "note.txt",
                ArtifactKind.TEXT, "text/plain", text, null);
        stubSaved(artifact);
        return service.loadContentRange(artifact.getId(), range);
    }

    private void stubSaved(WorkflowArtifact artifact) {
        when(repository.findById(artifact.getId())).thenReturn(Optional.of(artifact));
    }

    private WorkflowArtifact storedArtifact(String kind, String storageUri) {
        return WorkflowArtifact.builder()
                .id("artifact-1")
                .kind(kind)
                .storageUri(storageUri)
                .name("probe")
                .mimeType("text/plain")
                .build();
    }

    private static String bytes(ArtifactContent content) {
        return new String(content.body(), StandardCharsets.UTF_8);
    }
}
