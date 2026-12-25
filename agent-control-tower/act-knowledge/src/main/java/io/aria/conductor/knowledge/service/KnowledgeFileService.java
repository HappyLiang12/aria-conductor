package io.aria.conductor.knowledge.service;

import io.aria.conductor.common.model.KnowledgeType;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Locale;
import java.util.Optional;
import java.util.regex.Pattern;

@Service
public class KnowledgeFileService {

    private static final Logger log = LoggerFactory.getLogger(KnowledgeFileService.class);
    private static final Pattern SAFE_VERSION = Pattern.compile("^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$");
    private static final Pattern WINDOWS_RESERVED_NAME =
            Pattern.compile("^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$", Pattern.CASE_INSENSITIVE);
    private static final int MAX_NAME_LENGTH = 128;
    private static final String ILLEGAL_NAME_CHARS = "/\\:*?\"<>|";

    private final Path basePath;

    public KnowledgeFileService(@Value("${knowledge.storage.base-path:./data/knowledge}") String basePath) {
        this.basePath = Paths.get(basePath).toAbsolutePath().normalize();
        log.info("Knowledge file storage configured at: {}", this.basePath);
    }

    public String storeContent(KnowledgeType type, String name, String version, String content) {
        Path filePath = resolveFilePath(type, name, version);
        try {
            Files.createDirectories(filePath.getParent());
            Files.writeString(filePath, content, StandardCharsets.UTF_8);
            log.debug("Stored knowledge content at: {}", filePath);
            return filePath.toString();
        } catch (IOException e) {
            log.error("Failed to store knowledge content at: {}", filePath, e);
            throw new RuntimeException("Failed to store knowledge content", e);
        }
    }

    public Optional<String> readContent(KnowledgeType type, String name, String version) {
        Path filePath = resolveFilePath(type, name, version);
        if (!Files.exists(filePath)) {
            log.warn("Knowledge content file not found: {}", filePath);
            return Optional.empty();
        }
        try {
            String content = Files.readString(filePath, StandardCharsets.UTF_8);
            return Optional.of(content);
        } catch (IOException e) {
            log.error("Failed to read knowledge content from: {}", filePath, e);
            return Optional.empty();
        }
    }

    public void deleteContent(KnowledgeType type, String name, String version) {
        Path filePath = resolveFilePath(type, name, version);
        try {
            if (Files.exists(filePath)) {
                Files.delete(filePath);
                log.debug("Deleted knowledge content at: {}", filePath);
            }
        } catch (IOException e) {
            log.error("Failed to delete knowledge content at: {}", filePath, e);
        }
    }

    private Path resolveFilePath(KnowledgeType type, String name, String version) {
        if (type == null) {
            throw new IllegalArgumentException("knowledge type is required");
        }
        validateName(name);
        validateVersion(version);
        String extension = getExtension(type);
        Path root = basePath.toAbsolutePath().normalize();
        Path typeRoot = root.resolve(type.name().toLowerCase(Locale.ROOT));
        Path resolved = typeRoot.resolve(name)
                .resolve(version + extension)
                .normalize();
        if (!resolved.startsWith(root)
                || root.relativize(resolved).getNameCount() != 3
                || !resolved.getParent().getParent().equals(typeRoot)) {
            throw new IllegalArgumentException("knowledge path escapes the storage root");
        }
        return resolved;
    }

    private static void validateName(String name) {
        if (name == null || name.isBlank()) {
            throw new IllegalArgumentException("knowledge name is required");
        }
        if (name.length() > MAX_NAME_LENGTH) {
            throw new IllegalArgumentException("knowledge name is too long: " + name);
        }
        if (!name.equals(name.trim())
                || name.contains("..")
                || name.startsWith(".")
                || name.startsWith("-")
                || name.endsWith(".")
                || containsIllegalNameChar(name)
                || isWindowsReservedName(name)) {
            throw new IllegalArgumentException(
                    "knowledge name contains invalid characters: " + name);
        }
        Path segment;
        try {
            segment = Paths.get(name);
        } catch (InvalidPathException e) {
            throw new IllegalArgumentException(
                    "knowledge name contains invalid characters: " + name, e);
        }
        if (segment.isAbsolute()
                || segment.getNameCount() != 1
                || !segment.getFileName().toString().equals(name)) {
            throw new IllegalArgumentException(
                    "knowledge name contains invalid characters: " + name);
        }
    }

    private static boolean containsIllegalNameChar(String name) {
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            if (c == '\u0000' || Character.isISOControl(c) || ILLEGAL_NAME_CHARS.indexOf(c) >= 0) {
                return true;
            }
        }
        return false;
    }

    private static boolean isWindowsReservedName(String name) {
        int dot = name.indexOf('.');
        String stem = dot >= 0 ? name.substring(0, dot) : name;
        return WINDOWS_RESERVED_NAME.matcher(stem.trim()).matches();
    }

    private static void validateVersion(String version) {
        if (version == null || version.isBlank()) {
            throw new IllegalArgumentException("knowledge version is required");
        }
        if (version.contains("..") || !SAFE_VERSION.matcher(version).matches()) {
            throw new IllegalArgumentException(
                    "knowledge version contains invalid characters: " + version);
        }
    }

    private String getExtension(KnowledgeType type) {
        return switch (type) {
            case SKILL -> ".yaml";
            case SCRIPT -> ".py";
            case PROMPT -> ".md";
            case TOOL -> ".yaml";
            case TEMPLATE -> ".md";
            case GUIDELINE -> ".md";
            case WORKFLOW -> ".md";
            case SPEC -> ".md";
        };
    }
}
