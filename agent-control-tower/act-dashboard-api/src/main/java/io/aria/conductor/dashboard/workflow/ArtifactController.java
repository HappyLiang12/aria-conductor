package io.aria.conductor.dashboard.workflow;

import io.aria.conductor.common.model.WorkflowArtifact;
import io.aria.conductor.common.repository.WorkflowArtifactRepository;
import io.aria.conductor.execution.artifact.ArtifactAccessException;
import io.aria.conductor.execution.artifact.ArtifactContent;
import io.aria.conductor.execution.artifact.ArtifactKind;
import io.aria.conductor.execution.artifact.ArtifactNotFoundException;
import io.aria.conductor.execution.artifact.ArtifactService;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.io.InputStream;
import java.util.Base64;
import java.util.Locale;
import java.util.Map;

/**
 * First-class artifact bus: register inline/link/file artifacts, accept direct
 * multipart uploads under a workflow run, and stream their bytes back.
 * {@code GET /{id}/content} honours a single HTTP {@code Range} request
 * (206 + Content-Range, 416 on an unsatisfiable range, 200 otherwise).
 */
@RestController
public class ArtifactController {

    private static final String DEFAULT_CONTENT_TYPE = "application/octet-stream";
    private static final int MAX_NAME_LENGTH = 255;

    private static final Map<String, String> MIME_BY_EXTENSION = Map.ofEntries(
            Map.entry("html", "text/html"),
            Map.entry("htm", "text/html"),
            Map.entry("json", "application/json"),
            Map.entry("txt", "text/plain"),
            Map.entry("log", "text/plain"),
            Map.entry("md", "text/markdown"),
            Map.entry("csv", "text/csv"),
            Map.entry("xml", "application/xml"),
            Map.entry("yaml", "text/yaml"),
            Map.entry("yml", "text/yaml"),
            Map.entry("patch", "text/plain"),
            Map.entry("diff", "text/plain"),
            Map.entry("png", "image/png"),
            Map.entry("jpg", "image/jpeg"),
            Map.entry("jpeg", "image/jpeg"),
            Map.entry("gif", "image/gif"),
            Map.entry("webp", "image/webp"),
            Map.entry("svg", "image/svg+xml"),
            Map.entry("mp4", "video/mp4"),
            Map.entry("webm", "video/webm"),
            Map.entry("mov", "video/quicktime"),
            Map.entry("pdf", "application/pdf"),
            Map.entry("zip", "application/zip"));

    private final ArtifactService artifactService;
    private final WorkflowArtifactRepository repository;

    public ArtifactController(ArtifactService artifactService,
                              WorkflowArtifactRepository repository) {
        this.artifactService = artifactService;
        this.repository = repository;
    }

    @PostMapping("/api/v1/artifacts")
    public ResponseEntity<WorkflowArtifact> register(@RequestBody RegisterArtifactRequest request) {
        ArtifactKind kind = parseKind(request.kind());
        WorkflowArtifact artifact;
        if (request.url() != null && !request.url().isBlank()) {
            artifact = artifactService.registerLink(request.workflowRunId(), request.nodeRunId(),
                    requireName(request.name()), request.url(), request.mimeType(),
                    request.metadataJson());
        } else if (kind.fileBacked()) {
            byte[] bytes = request.contentBase64() == null || request.contentBase64().isBlank()
                    ? new byte[0] : Base64.getDecoder().decode(request.contentBase64());
            artifact = artifactService.registerFile(request.workflowRunId(), request.nodeRunId(),
                    requireName(request.name()), kind, request.mimeType(), bytes,
                    request.metadataJson());
        } else {
            artifact = artifactService.registerInline(request.workflowRunId(), request.nodeRunId(),
                    requireName(request.name()), kind, request.mimeType(), request.content(),
                    request.metadataJson());
        }
        return ResponseEntity.status(HttpStatus.CREATED).body(artifact);
    }

    /**
     * Direct multipart upload to a workflow run's artifact bus. The file streams
     * straight to disk under {@code aria.artifacts.dir}; {@code name} defaults to
     * the sanitized original filename and {@code mimeType} to the declared content
     * type or the extension-derived type.
     */
    @PostMapping(value = "/api/v1/workflows/runs/{runId}/artifacts",
            consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<ArtifactUploadResponse> upload(
            @PathVariable String runId,
            @RequestParam(value = "file", required = false) MultipartFile file,
            @RequestParam(value = "nodeRunId", required = false) String nodeRunId,
            @RequestParam(value = "name", required = false) String name,
            @RequestParam(value = "mimeType", required = false) String mimeType) {
        if (runId == null || runId.isBlank()) {
            throw new IllegalArgumentException("runId is required");
        }
        if (file == null) {
            throw new IllegalArgumentException("file is required");
        }
        String resolvedName = resolveName(name, file.getOriginalFilename());
        String resolvedMime = resolveMimeType(mimeType, file.getContentType(), resolvedName);
        ArtifactKind kind = kindForType(resolvedMime);
        String normalizedNode = nodeRunId == null || nodeRunId.isBlank() ? null : nodeRunId.trim();
        WorkflowArtifact artifact;
        try (InputStream content = file.getInputStream()) {
            artifact = artifactService.registerFileStream(runId.trim(), normalizedNode,
                    resolvedName, kind, resolvedMime, content, null);
        } catch (IOException e) {
            throw new ArtifactAccessException("could not read uploaded artifact file", e);
        }
        return ResponseEntity.status(HttpStatus.CREATED).body(new ArtifactUploadResponse(
                artifact.getId(),
                artifact.getName(),
                artifact.getSizeBytes(),
                artifact.getMimeType(),
                artifact.getKind(),
                "/api/v1/artifacts/" + artifact.getId() + "/content"));
    }

    @GetMapping("/api/v1/artifacts/{id}")
    public ResponseEntity<WorkflowArtifact> get(@PathVariable String id) {
        return repository.findById(id)
                .map(ResponseEntity::ok)
                .orElseThrow(() -> new ArtifactNotFoundException(id));
    }

    @GetMapping("/api/v1/artifacts/{id}/content")
    public ResponseEntity<byte[]> content(@PathVariable String id,
                                          @RequestHeader(value = "Range", required = false)
                                          String rangeHeader) {
        ArtifactContent content = artifactService.loadContentRange(id, rangeHeader);
        ResponseEntity.BodyBuilder builder = ResponseEntity.status(content.status())
                .header("Accept-Ranges", content.acceptRanges() == null
                        ? ArtifactContent.BYTES_UNIT : content.acceptRanges())
                .header("Content-Type", content.contentType())
                .header("Content-Length", String.valueOf(content.body().length))
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "sandbox; default-src 'none'");
        if (content.contentRange() != null) {
            builder.header("Content-Range", content.contentRange());
        }
        if (isActiveMime(content.contentType())) {
            String filename = downloadFilename(id);
            builder.header("Content-Disposition",
                    "attachment; filename=\"" + filename + "\"");
        }
        return builder.body(content.body());
    }

    private static boolean isActiveMime(String contentType) {
        if (contentType == null) {
            return false;
        }
        String base = contentType.split(";", 2)[0].trim().toLowerCase(Locale.ROOT);
        return base.equals("text/html")
                || base.equals("image/svg+xml")
                || base.equals("application/xhtml+xml")
                || base.equals("application/javascript")
                || base.equals("text/javascript");
    }

    private String downloadFilename(String artifactId) {
        String candidate = repository.findById(artifactId)
                .map(WorkflowArtifact::getName)
                .filter(name -> name != null && !name.isBlank())
                .orElse(artifactId);
        String cleaned = sanitizeDownloadFilename(candidate);
        return cleaned.isEmpty() ? "artifact.bin" : cleaned;
    }

    private static String sanitizeDownloadFilename(String name) {
        String normalized = name == null ? "" : name.replace('\\', '/');
        int slash = normalized.lastIndexOf('/');
        String base = slash >= 0 ? normalized.substring(slash + 1) : normalized;
        base = base.trim().replaceAll("[^A-Za-z0-9._-]", "_").replaceAll("^\\.+", "");
        if (base.length() > MAX_NAME_LENGTH) {
            base = base.substring(0, MAX_NAME_LENGTH);
        }
        return base;
    }

    private static String resolveName(String requestedName, String originalFilename) {
        if (requestedName != null && !requestedName.isBlank()) {
            String trimmed = requestedName.trim();
            return trimmed.length() > MAX_NAME_LENGTH ? trimmed.substring(0, MAX_NAME_LENGTH) : trimmed;
        }
        String cleaned = sanitizeFilename(originalFilename);
        return cleaned.length() > MAX_NAME_LENGTH ? cleaned.substring(0, MAX_NAME_LENGTH) : cleaned;
    }

    private static String sanitizeFilename(String originalFilename) {
        if (originalFilename == null || originalFilename.isBlank()) {
            return "artifact.bin";
        }
        String cleaned = originalFilename.replace('\\', '/');
        int slash = cleaned.lastIndexOf('/');
        if (slash >= 0) {
            cleaned = cleaned.substring(slash + 1);
        }
        cleaned = cleaned.replace("..", "_").trim();
        if (cleaned.isBlank()) {
            return "artifact.bin";
        }
        return cleaned;
    }

    private static String resolveMimeType(String requestedMime, String declaredMime, String fileName) {
        String requested = normalizeMime(requestedMime);
        String declared = normalizeMime(declaredMime);
        String guessed = guessMimeType(fileName);
        if (requested != null) {
            return requested;
        }
        if (declared != null && !DEFAULT_CONTENT_TYPE.equalsIgnoreCase(declared)) {
            return declared;
        }
        if (guessed != null) {
            return guessed;
        }
        return declared != null ? declared : DEFAULT_CONTENT_TYPE;
    }

    private static String normalizeMime(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String trimmed = value.split(";", 2)[0].trim();
        return trimmed.isEmpty() ? null : trimmed;
    }

    private static String guessMimeType(String fileName) {
        if (fileName == null) {
            return null;
        }
        int dot = fileName.lastIndexOf('.');
        if (dot < 0 || dot == fileName.length() - 1) {
            return null;
        }
        String extension = fileName.substring(dot + 1).toLowerCase(Locale.ROOT);
        return MIME_BY_EXTENSION.get(extension);
    }

    private static ArtifactKind kindForType(String mimeType) {
        String mime = mimeType == null ? "" : mimeType.toLowerCase(Locale.ROOT);
        if (mime.startsWith("image/")) {
            return ArtifactKind.IMAGE;
        }
        if (mime.startsWith("video/")) {
            return ArtifactKind.VIDEO;
        }
        if (mime.equals("text/html") || mime.equals("application/xhtml+xml")) {
            return ArtifactKind.HTML;
        }
        if (mime.equals("application/json") || mime.endsWith("+json")) {
            return ArtifactKind.JSON;
        }
        if (mime.startsWith("text/")) {
            return ArtifactKind.TEXT;
        }
        return ArtifactKind.FILE;
    }

    private static ArtifactKind parseKind(String value) {
        if (value == null || value.isBlank()) {
            return ArtifactKind.TEXT;
        }
        try {
            return ArtifactKind.valueOf(value.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException("unknown artifact kind: " + value);
        }
    }

    private static String requireName(String name) {
        if (name == null || name.isBlank()) {
            throw new IllegalArgumentException("artifact name is required");
        }
        return name;
    }

    public record RegisterArtifactRequest(
            String workflowRunId,
            String nodeRunId,
            String name,
            String kind,
            String mimeType,
            String content,
            String contentBase64,
            String url,
            String metadataJson) {
    }

    public record ArtifactUploadResponse(
            String artifactId,
            String name,
            Long sizeBytes,
            String mimeType,
            String kind,
            String downloadUrl) {
    }
}
