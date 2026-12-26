package io.aria.conductor.execution.artifact;

import io.aria.conductor.common.model.WorkflowArtifact;
import io.aria.conductor.common.repository.WorkflowArtifactRepository;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.Arrays;
import java.util.UUID;

/**
 * First-class artifact bus: workflow nodes publish inline, link, or file-backed
 * artifacts, and HTTP consumers stream them back (including {@code Range} requests
 * for video). File-backed storage is confined to {@code aria.artifacts.dir}; a stored
 * URI that escapes it is refused at read time as well as write time.
 */
@Service
public class ArtifactService {

    private static final String INLINE_URI_PREFIX = "inline:";
    private static final String FILES_DIRECTORY = "files";
    private static final String DEFAULT_CONTENT_TYPE = "application/octet-stream";
    private static final long MAX_SLICE_BYTES = 16L * 1024 * 1024;

    private final WorkflowArtifactRepository repository;
    private final Path rootDirectory;

    public ArtifactService(WorkflowArtifactRepository repository,
                           @Value("${aria.artifacts.dir:./data/artifacts}") String rootDirectory) {
        this.repository = repository;
        this.rootDirectory = Paths.get(rootDirectory).toAbsolutePath().normalize();
    }

    public WorkflowArtifact registerInline(String workflowRunId, String nodeRunId, String name,
                                           ArtifactKind kind, String mimeType, String content,
                                           String metadataJson) {
        requireKind(kind);
        if (!kind.inline()) {
            throw new IllegalArgumentException("artifact kind " + kind
                    + " is not inline; use registerFile or registerLink");
        }
        String id = UUID.randomUUID().toString();
        byte[] bytes = content == null ? new byte[0] : content.getBytes(StandardCharsets.UTF_8);
        return repository.save(WorkflowArtifact.builder()
                .id(id)
                .workflowRunId(workflowRunId)
                .nodeRunId(nodeRunId)
                .name(name)
                .kind(kind.name())
                .mimeType(mimeType)
                .storageUri(INLINE_URI_PREFIX + id)
                .inlineContent(content)
                .sizeBytes((long) bytes.length)
                .metadataJson(metadataJson)
                .build());
    }

    public WorkflowArtifact registerLink(String workflowRunId, String nodeRunId, String name,
                                         String url, String mimeType, String metadataJson) {
        if (url == null || url.isBlank()) {
            throw new IllegalArgumentException("artifact link url is required");
        }
        requireHttpLink(url);
        String id = UUID.randomUUID().toString();
        return repository.save(WorkflowArtifact.builder()
                .id(id)
                .workflowRunId(workflowRunId)
                .nodeRunId(nodeRunId)
                .name(name)
                .kind(ArtifactKind.LINK.name())
                .mimeType(mimeType)
                .storageUri(url)
                .metadataJson(metadataJson)
                .build());
    }

    public WorkflowArtifact registerFile(String workflowRunId, String nodeRunId, String name,
                                         ArtifactKind kind, String mimeType, byte[] content,
                                         String metadataJson) {
        requireKind(kind);
        if (!kind.fileBacked()) {
            throw new IllegalArgumentException("artifact kind " + kind
                    + " is not file-backed; use registerInline or registerLink");
        }
        String fileName = safeFileName(name);
        String id = UUID.randomUUID().toString();
        String relativeUri = FILES_DIRECTORY + "/" + id + "-" + fileName;
        Path destination = resolveUnderRoot(relativeUri);
        byte[] bytes = content == null ? new byte[0] : content;
        try {
            Files.createDirectories(destination.getParent());
            Files.write(destination, bytes);
        } catch (IOException e) {
            deleteQuietly(destination);
            throw new ArtifactAccessException("could not store artifact file " + relativeUri, e);
        }
        try {
            return repository.save(WorkflowArtifact.builder()
                    .id(id)
                    .workflowRunId(workflowRunId)
                    .nodeRunId(nodeRunId)
                    .name(name)
                    .kind(kind.name())
                    .mimeType(mimeType)
                    .storageUri(relativeUri)
                    .sizeBytes((long) bytes.length)
                    .metadataJson(metadataJson)
                    .build());
        } catch (RuntimeException e) {
            deleteQuietly(destination);
            throw e;
        }
    }

    /**
     * Streams an uploaded artifact directly to disk under {@code aria.artifacts.dir},
     * so a large multipart upload never materializes in the heap. Any non-link kind
     * may be stored this way; the bytes are served from the stored file regardless of
     * whether the kind is normally inline (HTML/JSON/TEXT) or file-backed.
     */
    public WorkflowArtifact registerFileStream(String workflowRunId, String nodeRunId, String name,
                                               ArtifactKind kind, String mimeType,
                                               InputStream content, String metadataJson) {
        requireKind(kind);
        if (kind.link()) {
            throw new IllegalArgumentException("artifact kind " + kind
                    + " is a link kind; use registerLink");
        }
        String fileName = safeFileName(name);
        String id = UUID.randomUUID().toString();
        String relativeUri = FILES_DIRECTORY + "/" + id + "-" + fileName;
        Path destination = resolveUnderRoot(relativeUri);
        try {
            Files.createDirectories(destination.getParent());
            if (content == null) {
                Files.write(destination, new byte[0]);
            } else {
                try (InputStream input = content) {
                    Files.copy(input, destination, StandardCopyOption.REPLACE_EXISTING);
                }
            }
        } catch (IOException e) {
            deleteQuietly(destination);
            throw new ArtifactAccessException("could not store artifact file " + relativeUri, e);
        }
        try {
            long size = Files.size(destination);
            return repository.save(WorkflowArtifact.builder()
                    .id(id)
                    .workflowRunId(workflowRunId)
                    .nodeRunId(nodeRunId)
                    .name(name)
                    .kind(kind.name())
                    .mimeType(mimeType)
                    .storageUri(relativeUri)
                    .sizeBytes(size)
                    .metadataJson(metadataJson)
                    .build());
        } catch (IOException e) {
            deleteQuietly(destination);
            throw new ArtifactAccessException("could not measure artifact file " + relativeUri, e);
        } catch (RuntimeException e) {
            deleteQuietly(destination);
            throw e;
        }
    }

    private static void deleteQuietly(Path path) {
        try {
            Files.deleteIfExists(path);
        } catch (IOException ignored) {
            // best-effort cleanup
        }
    }

    public ArtifactContent loadContentRange(String artifactId, String rangeHeader) {
        WorkflowArtifact artifact = repository.findById(artifactId)
                .orElseThrow(() -> new ArtifactNotFoundException(artifactId));
        Payload payload = loadPayload(artifact);
        Slice slice = parseRange(rangeHeader, payload.length());
        if (slice.unsatisfiable()) {
            return ArtifactContent.unsatisfiable(payload.length());
        }
        byte[] body = slice.partial()
                ? readSlice(payload, slice.start(), slice.end())
                : readAll(payload);
        String contentType = artifact.getMimeType() == null || artifact.getMimeType().isBlank()
                ? DEFAULT_CONTENT_TYPE
                : artifact.getMimeType();
        return slice.partial()
                ? ArtifactContent.partial(body, contentType, payload.length(), slice.start(), slice.end())
                : ArtifactContent.full(body, contentType, payload.length());
    }

    private Payload loadPayload(WorkflowArtifact artifact) {
        ArtifactKind kind = kindOf(artifact);
        if (kind.link()) {
            return new Payload(new byte[0], null, 0);
        }
        String storageUri = artifact.getStorageUri();
        if (kind.fileBacked()
                || (storageUri != null && !storageUri.startsWith(INLINE_URI_PREFIX))) {
            Path path = resolveUnderRoot(storageUri);
            if (!Files.isRegularFile(path)) {
                throw new ArtifactAccessException("artifact file is missing: " + storageUri);
            }
            try {
                Path realRoot = rootDirectory.toRealPath();
                Path realFile = path.toRealPath();
                if (!realFile.startsWith(realRoot)) {
                    throw new ArtifactAccessException(
                            "artifact path escapes the configured artifact root: " + storageUri);
                }
                return new Payload(null, realFile, Files.size(realFile));
            } catch (IOException e) {
                throw new ArtifactAccessException("could not read artifact file " + storageUri, e);
            }
        }
        byte[] bytes = artifact.getInlineContent() == null
                ? new byte[0]
                : artifact.getInlineContent().getBytes(StandardCharsets.UTF_8);
        return new Payload(bytes, null, bytes.length);
    }

    private static byte[] readAll(Payload payload) {
        if (payload.path() == null) {
            return payload.bytes();
        }
        try {
            return Files.readAllBytes(payload.path());
        } catch (IOException e) {
            throw new ArtifactAccessException("could not read artifact file " + payload.path(), e);
        }
    }

    private static byte[] readSlice(Payload payload, long start, long end) {
        long requested = end - start + 1;
        if (requested <= 0 || requested > MAX_SLICE_BYTES) {
            throw new ArtifactAccessException(
                    "requested artifact range is too large: " + requested + " bytes");
        }
        int length = (int) requested;
        if (payload.path() == null) {
            return Arrays.copyOfRange(payload.bytes(), (int) start, (int) end + 1);
        }
        byte[] buffer = new byte[length];
        try (FileChannel channel = FileChannel.open(payload.path(), StandardOpenOption.READ)) {
            ByteBuffer target = ByteBuffer.wrap(buffer);
            long position = start;
            while (target.hasRemaining()) {
                int read = channel.read(target, position);
                if (read < 0) {
                    throw new ArtifactAccessException(
                            "artifact file ended before the requested range: " + payload.path());
                }
                position += read;
            }
        } catch (IOException e) {
            throw new ArtifactAccessException("could not read artifact file " + payload.path(), e);
        }
        return buffer;
    }

    private ArtifactKind kindOf(WorkflowArtifact artifact) {
        try {
            return ArtifactKind.valueOf(artifact.getKind());
        } catch (IllegalArgumentException | NullPointerException e) {
            return ArtifactKind.FILE;
        }
    }

    private Path resolveUnderRoot(String storageUri) {
        if (storageUri == null || storageUri.isBlank()) {
            throw new ArtifactAccessException("artifact storage uri is missing");
        }
        Path relative = Paths.get(storageUri);
        if (relative.isAbsolute()) {
            throw new ArtifactAccessException("absolute artifact path is not allowed: " + storageUri);
        }
        Path resolved = rootDirectory.resolve(relative).normalize();
        if (!resolved.startsWith(rootDirectory)) {
            throw new ArtifactAccessException(
                    "artifact path escapes the configured artifact root: " + storageUri);
        }
        return resolved;
    }

    private static void requireHttpLink(String url) {
        URI uri;
        try {
            uri = URI.create(url);
        } catch (IllegalArgumentException e) {
            throw new IllegalArgumentException(
                    "artifact link must be an absolute http(s) URL: " + url, e);
        }
        String scheme = uri.getScheme();
        boolean httpScheme = "http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme);
        String host = uri.getHost();
        if (!httpScheme || host == null || host.isBlank()) {
            throw new IllegalArgumentException(
                    "artifact link must be an absolute http(s) URL: " + url);
        }
    }

    private static String safeFileName(String name) {
        if (name == null || name.isBlank()) {
            return "artifact.bin";
        }
        if (name.contains("/") || name.contains("\\") || name.contains("..")) {
            throw new ArtifactAccessException("artifact file name must not contain path segments: " + name);
        }
        return name;
    }

    private static void requireKind(ArtifactKind kind) {
        if (kind == null) {
            throw new IllegalArgumentException("artifact kind is required");
        }
    }

    private static Slice parseRange(String rangeHeader, long total) {
        if (rangeHeader == null || rangeHeader.isBlank()) {
            return Slice.full();
        }
        String header = rangeHeader.trim();
        if (!header.regionMatches(true, 0, "bytes=", 0, "bytes=".length())) {
            return Slice.full();
        }
        String spec = header.substring("bytes=".length()).trim();
        if (spec.isEmpty() || spec.contains(",") || total == 0) {
            return Slice.unsatisfiableSlice();
        }

        int dash = spec.indexOf('-');
        if (dash < 0) {
            return Slice.unsatisfiableSlice();
        }
        String startText = spec.substring(0, dash).trim();
        String endText = spec.substring(dash + 1).trim();

        long start;
        long end;
        try {
            if (startText.isEmpty()) {
                if (endText.isEmpty()) {
                    return Slice.unsatisfiableSlice();
                }
                long suffix = Long.parseLong(endText);
                if (suffix <= 0) {
                    return Slice.unsatisfiableSlice();
                }
                start = Math.max(0, total - suffix);
                end = total - 1;
            } else {
                start = Long.parseLong(startText);
                end = endText.isEmpty() ? total - 1 : Math.min(Long.parseLong(endText), total - 1);
                if (start >= total || end < start) {
                    return Slice.unsatisfiableSlice();
                }
            }
        } catch (NumberFormatException e) {
            return Slice.unsatisfiableSlice();
        }

        return new Slice(true, start, end, false);
    }

    private record Payload(byte[] bytes, Path path, long length) {
    }

    private record Slice(boolean partial, long start, long end, boolean unsatisfiable) {

        static Slice full() {
            return new Slice(false, 0, 0, false);
        }

        static Slice unsatisfiableSlice() {
            return new Slice(false, 0, 0, true);
        }
    }
}
