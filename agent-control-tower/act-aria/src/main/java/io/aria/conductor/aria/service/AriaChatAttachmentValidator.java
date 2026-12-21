package io.aria.conductor.aria.service;

import io.aria.conductor.aria.dto.AriaChatRequest;
import io.aria.conductor.execution.runtime.CoreAttachment;
import org.springframework.http.HttpStatus;

import java.util.ArrayList;
import java.util.Base64;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * One validation pass over the chat's attachments: allowlist, count, decoded
 * sizes and base64. Images and plain-text documents (Markdown, JSON, YAML, CSV,
 * logs) are run context only; the summary it returns is the only form that may
 * be persisted.
 */
public final class AriaChatAttachmentValidator {

    public static final int MAX_ATTACHMENTS = 5;
    public static final int MAX_IMAGE_BYTES = 4 * 1024 * 1024;
    public static final int MAX_TEXT_BYTES = 1024 * 1024;
    public static final int MAX_TOTAL_BYTES = 10 * 1024 * 1024;
    /**
     * The body's ceiling, checked against {@code Content-Length} before anything is
     * decoded: the decoded limits below are only knowable after the whole base64 has
     * been read, and base64 inflates the bytes by a third beyond the 10 MiB total.
     */
    public static final long MAX_REQUEST_BYTES = 14_000_000;
    private static final Set<String> ALLOWED_IMAGE_MIME = Set.of("image/jpeg", "image/png", "image/webp");
    private static final Set<String> ALLOWED_TEXT_MIME = Set.of(
            "text/plain", "text/markdown", "text/csv", "text/x-log",
            "application/json", "application/yaml", "text/yaml", "application/x-yaml");
    private static final Set<String> TEXT_EXTENSIONS = Set.of(
            ".txt", ".md", ".json", ".yaml", ".yml", ".csv", ".log");

    public record Rejection(HttpStatus status, String message) {}
    public record Validated(List<CoreAttachment> parts, String summary) {}
    public record Result(Rejection rejection, Validated validated) {}

    private AriaChatAttachmentValidator() {
    }

    /**
     * The body-guarded pass: a body larger than {@link #MAX_REQUEST_BYTES} is
     * refused on its declared length, before its attachments are decoded. A
     * negative length means the request carried none (a chunked body); the
     * decoded limits below still apply.
     */
    public static Result validate(List<AriaChatRequest.Attachment> attachments, long contentLength) {
        if (contentLength > MAX_REQUEST_BYTES) {
            return reject(HttpStatus.PAYLOAD_TOO_LARGE,
                    "Attachments must total at most " + MAX_TOTAL_BYTES + " bytes");
        }
        return validate(attachments);
    }

    public static Result validate(List<AriaChatRequest.Attachment> attachments) {
        if (attachments == null || attachments.isEmpty()) {
            return new Result(null, new Validated(List.of(), ""));
        }
        if (attachments.size() > MAX_ATTACHMENTS) {
            return reject(HttpStatus.UNPROCESSABLE_ENTITY,
                    "At most " + MAX_ATTACHMENTS + " attachments per turn");
        }
        List<CoreAttachment> parts = new ArrayList<>();
        List<String> described = new ArrayList<>();
        boolean allImages = true;
        long total = 0;
        for (AriaChatRequest.Attachment attachment : attachments) {
            if (attachment == null) {
                return reject(HttpStatus.UNSUPPORTED_MEDIA_TYPE,
                        "Attachments must be images (JPEG, PNG, WebP) or text files");
            }
            String mime = attachment.getMimeType() == null
                    ? "" : attachment.getMimeType().trim().toLowerCase(Locale.ROOT);
            boolean image = ALLOWED_IMAGE_MIME.contains(mime);
            boolean text = !image && isAllowedText(mime, attachment.getFilename());
            if (!image && !text) {
                return reject(HttpStatus.UNSUPPORTED_MEDIA_TYPE,
                        "Attachments must be images (JPEG, PNG, WebP) or text files (.txt, .md, .json, .yaml, .yml, .csv, .log)");
            }
            if (attachment.getDataBase64() == null) {
                return reject(HttpStatus.BAD_REQUEST, "attachment.dataBase64 is required");
            }
            byte[] bytes;
            try {
                bytes = Base64.getDecoder().decode(attachment.getDataBase64());
            } catch (IllegalArgumentException e) {
                return reject(HttpStatus.BAD_REQUEST, "attachment.dataBase64 is not valid base64");
            }
            if (bytes.length == 0) {
                return reject(HttpStatus.UNPROCESSABLE_ENTITY, "attachment is empty");
            }
            if (image) {
                if (bytes.length > MAX_IMAGE_BYTES) {
                    return reject(HttpStatus.PAYLOAD_TOO_LARGE,
                            "Each image must be at most " + MAX_IMAGE_BYTES + " bytes");
                }
            } else {
                allImages = false;
                if (bytes.length > MAX_TEXT_BYTES) {
                    return reject(HttpStatus.PAYLOAD_TOO_LARGE,
                            "Each text file must be at most " + MAX_TEXT_BYTES + " bytes");
                }
            }
            total += bytes.length;
            if (total > MAX_TOTAL_BYTES) {
                return reject(HttpStatus.PAYLOAD_TOO_LARGE,
                        "Attachments must total at most " + MAX_TOTAL_BYTES + " bytes");
            }
            String name = attachment.getFilename() == null || attachment.getFilename().isBlank()
                    ? (image ? "image" : "file") : attachment.getFilename();
            String storedMime = image ? mime : (mime.isBlank() ? mimeForName(name) : mime);
            parts.add(new CoreAttachment(storedMime, bytes, name));
            described.add(name + " (" + storedMime + ", "
                    + Math.max(1, Math.round(bytes.length / 1024.0)) + " KB)");
        }
        String label = allImages ? "attached images" : "attached files";
        return new Result(null, new Validated(List.copyOf(parts),
                "[" + label + ": " + String.join(", ", described) + "]"));
    }

    private static boolean isAllowedText(String mime, String filename) {
        if (mime.isEmpty() || "application/octet-stream".equals(mime)) {
            return TEXT_EXTENSIONS.contains(extensionOf(filename));
        }
        return ALLOWED_TEXT_MIME.contains(mime);
    }

    private static String mimeForName(String name) {
        return switch (extensionOf(name)) {
            case ".md" -> "text/markdown";
            case ".json" -> "application/json";
            case ".yaml", ".yml" -> "application/yaml";
            case ".csv" -> "text/csv";
            case ".log" -> "text/plain";
            default -> "text/plain";
        };
    }

    private static String extensionOf(String name) {
        if (name == null) {
            return "";
        }
        int dot = name.lastIndexOf('.');
        return dot < 0 ? "" : name.substring(dot).toLowerCase(Locale.ROOT);
    }

    private static Result reject(HttpStatus status, String message) {
        return new Result(new Rejection(status, message), null);
    }
}
