package io.aria.conductor.dashboard.workflow;

import io.aria.conductor.common.model.WorkflowArtifact;
import io.aria.conductor.common.repository.WorkflowArtifactRepository;
import io.aria.conductor.execution.artifact.ArtifactContent;
import io.aria.conductor.execution.artifact.ArtifactKind;
import io.aria.conductor.execution.artifact.ArtifactNotFoundException;
import io.aria.conductor.execution.artifact.ArtifactService;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Base64;
import java.util.Locale;

/**
 * First-class artifact bus: register inline/link/file artifacts and stream their bytes
 * back. {@code GET /{id}/content} honours a single HTTP {@code Range} request
 * (206 + Content-Range, 416 on an unsatisfiable range, 200 otherwise).
 */
@RestController
@RequestMapping("/api/v1/artifacts")
public class ArtifactController {

    private final ArtifactService artifactService;
    private final WorkflowArtifactRepository repository;

    public ArtifactController(ArtifactService artifactService,
                              WorkflowArtifactRepository repository) {
        this.artifactService = artifactService;
        this.repository = repository;
    }

    @PostMapping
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

    @GetMapping("/{id}")
    public ResponseEntity<WorkflowArtifact> get(@PathVariable String id) {
        return repository.findById(id)
                .map(ResponseEntity::ok)
                .orElseThrow(() -> new ArtifactNotFoundException(id));
    }

    @GetMapping("/{id}/content")
    public ResponseEntity<byte[]> content(@PathVariable String id,
                                          @RequestHeader(value = "Range", required = false)
                                          String rangeHeader) {
        ArtifactContent content = artifactService.loadContentRange(id, rangeHeader);
        ResponseEntity.BodyBuilder builder = ResponseEntity.status(content.status())
                .header("Accept-Ranges", content.acceptRanges() == null
                        ? ArtifactContent.BYTES_UNIT : content.acceptRanges())
                .header("Content-Type", content.contentType())
                .header("Content-Length", String.valueOf(content.body().length));
        if (content.contentRange() != null) {
            builder.header("Content-Range", content.contentRange());
        }
        return builder.body(content.body());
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
}
