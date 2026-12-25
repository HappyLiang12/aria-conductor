package io.aria.conductor.knowledge.service;

import io.aria.conductor.common.model.KnowledgeType;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class KnowledgeFileServiceTest {

    @TempDir
    Path tempDir;

    KnowledgeFileService service;

    @BeforeEach
    void setUp() {
        service = new KnowledgeFileService(tempDir.toString());
    }

    // ---- store / read round trip ----------------------------------------

    @Test
    void storeContent_writesFileUnderBasePathAndReturnsItsPath() {
        String returned = service.storeContent(
                KnowledgeType.PROMPT, "greeting", "v0.1.0", "Hello knowledge");

        Path written = Path.of(returned);
        assertThat(written).exists().isRegularFile();
        assertThat(written.toAbsolutePath().toString())
                .startsWith(tempDir.toAbsolutePath().toString());
        // layout: <base>/<type lowercase>/<name>/<version><ext>
        Path relative = tempDir.relativize(written);
        assertThat(relative.getNameCount()).isEqualTo(3);
        assertThat(relative.getName(0).toString()).isEqualTo("prompt");
        assertThat(relative.getName(1).toString()).isEqualTo("greeting");
        assertThat(relative.getName(2).toString()).isEqualTo("v0.1.0.md");
    }

    @Test
    void readContent_returnsExactlyWhatWasStored_includingUnicode() {
        String content = "# Titel\nUmlaute: äöü — dash, emoji \uD83D\uDE80\nline2";
        service.storeContent(KnowledgeType.GUIDELINE, "style-guide", "v1.0.0", content);

        Optional<String> read = service.readContent(KnowledgeType.GUIDELINE, "style-guide", "v1.0.0");

        assertThat(read).contains(content);
    }

    @Test
    void storeContent_sameCoordinates_overwritesPreviousContent() {
        service.storeContent(KnowledgeType.SCRIPT, "job", "v1.0.0", "print('old')");
        service.storeContent(KnowledgeType.SCRIPT, "job", "v1.0.0", "print('new')");

        assertThat(service.readContent(KnowledgeType.SCRIPT, "job", "v1.0.0"))
                .contains("print('new')");
    }

    @Test
    void storeContent_differentVersions_areIsolatedFiles() {
        service.storeContent(KnowledgeType.PROMPT, "p", "v0.1.0", "one");
        service.storeContent(KnowledgeType.PROMPT, "p", "v0.2.0", "two");

        assertThat(service.readContent(KnowledgeType.PROMPT, "p", "v0.1.0")).contains("one");
        assertThat(service.readContent(KnowledgeType.PROMPT, "p", "v0.2.0")).contains("two");
    }

    // ---- extension decision table -----------------------------------------

    @ParameterizedTest(name = "{0} -> {1}")
    @CsvSource({
            "SKILL,     v1.0.0.yaml",
            "SCRIPT,    v1.0.0.py",
            "PROMPT,    v1.0.0.md",
            "TOOL,      v1.0.0.yaml",
            "TEMPLATE,  v1.0.0.md",
            "GUIDELINE, v1.0.0.md",
            "WORKFLOW,  v1.0.0.md"
    })
    void storeContent_appliesTypeSpecificExtension(KnowledgeType type, String expectedFileName) {
        String returned = service.storeContent(type, "n", "v1.0.0", "c");

        assertThat(Path.of(returned).getFileName().toString()).isEqualTo(expectedFileName);
        assertThat(service.readContent(type, "n", "v1.0.0")).contains("c");
    }

    // ---- error / missing paths ---------------------------------------------

    @Test
    void readContent_missingFile_returnsEmptyOptional() {
        assertThat(service.readContent(KnowledgeType.PROMPT, "never-stored", "v9.9.9"))
                .isEmpty();
    }

    @Test
    void storeContent_basePathBlockedByRegularFile_throwsRuntimeException() throws IOException {
        // A regular file where the base directory should be makes createDirectories fail.
        Path blocking = tempDir.resolve("blocked");
        Files.writeString(blocking, "not a directory", StandardCharsets.UTF_8);
        KnowledgeFileService broken = new KnowledgeFileService(blocking.toString());

        assertThatThrownBy(() -> broken.storeContent(KnowledgeType.PROMPT, "x", "v1.0.0", "c"))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("Failed to store knowledge content")
                .hasCauseInstanceOf(IOException.class);
    }

    // ---- deleteContent -------------------------------------------------------

    @Test
    void deleteContent_removesStoredFile() {
        String returned = service.storeContent(KnowledgeType.TOOL, "t", "v1.0.0", "spec");
        assertThat(Path.of(returned)).exists();

        service.deleteContent(KnowledgeType.TOOL, "t", "v1.0.0");

        assertThat(Path.of(returned)).doesNotExist();
        assertThat(service.readContent(KnowledgeType.TOOL, "t", "v1.0.0")).isEmpty();
    }

    @Test
    void deleteContent_missingFile_doesNotThrow() {
        assertThatCode(() -> service.deleteContent(KnowledgeType.TOOL, "ghost", "v1.0.0"))
                .doesNotThrowAnyException();
    }

    // ---- path traversal / unsafe coordinates --------------------------------

    @ParameterizedTest(name = "accepts name [{0}]")
    @ValueSource(strings = {"summarise-{{topic}}", "QA regression title", "部署規範 v1"})
    void storeContent_acceptsHumanReadableAndTemplateNames(String name) {
        String returned = service.storeContent(KnowledgeType.PROMPT, name, "v1.0.0", "content");

        Path written = Path.of(returned);
        assertThat(written).exists().isRegularFile();
        assertThat(written.toAbsolutePath().toString())
                .startsWith(tempDir.toAbsolutePath().toString());
        Path relative = tempDir.relativize(written);
        assertThat(relative.getNameCount()).isEqualTo(3);
        assertThat(relative.getName(0).toString()).isEqualTo("prompt");
        assertThat(relative.getName(1).toString()).isEqualTo(name);
        assertThat(relative.getName(2).toString()).isEqualTo("v1.0.0.md");
        assertThat(service.readContent(KnowledgeType.PROMPT, name, "v1.0.0")).contains("content");
    }

    @Test
    void storeContent_acceptsBoundaryLengthNameAndVersion() {
        String name = "a".repeat(128);
        String version = "v" + "1".repeat(63);

        String returned = service.storeContent(KnowledgeType.PROMPT, name, version, "c");

        assertThat(Path.of(returned)).exists();
        assertThat(service.readContent(KnowledgeType.PROMPT, name, version)).contains("c");
    }

    @Test
    void storeContent_rejectsVersionLongerThan64Characters() {
        String version = "v" + "1".repeat(64);
        assertThatThrownBy(() -> service.storeContent(KnowledgeType.PROMPT, "ok", version, "c"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @ParameterizedTest(name = "rejects name [{0}]")
    @ValueSource(strings = {
            "../evil", "..", "a/b", "a\\b", "-leading-dash", ".",
            "C:evil", "a:b", "foo*", "foo.", " leading", "trailing ",
            "with\u0000null", "CON", "con.txt", "nul", "PRN", "AUX",
            "COM1", "COM9", "LPT1", "LPT9.md"
    })
    void storeContent_rejectsUnsafeNames(String name) {
        assertThatThrownBy(() -> service.storeContent(KnowledgeType.PROMPT, name, "v1.0.0", "c"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.readContent(KnowledgeType.PROMPT, name, "v1.0.0"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.deleteContent(KnowledgeType.PROMPT, name, "v1.0.0"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @ParameterizedTest(name = "rejects version [{0}]")
    @ValueSource(strings = {
            "../v1", "..", "v1/../../etc", "v1\\evil", "bad version", "v1\u0000"
    })
    void storeContent_rejectsUnsafeVersions(String version) {
        assertThatThrownBy(() -> service.storeContent(KnowledgeType.PROMPT, "ok", version, "c"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.readContent(KnowledgeType.PROMPT, "ok", version))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void storeContent_rejectsOverlongCoordinates() {
        String tooLong = "a".repeat(129);
        assertThatThrownBy(() -> service.storeContent(KnowledgeType.PROMPT, tooLong, "v1.0.0", "c"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.storeContent(KnowledgeType.PROMPT, "ok", tooLong, "c"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void storeContent_rejectsNullAndBlankCoordinates() {
        assertThatThrownBy(() -> service.storeContent(null, "ok", "v1.0.0", "c"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.storeContent(KnowledgeType.PROMPT, null, "v1.0.0", "c"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.storeContent(KnowledgeType.PROMPT, "  ", "v1.0.0", "c"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.storeContent(KnowledgeType.PROMPT, "ok", null, "c"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service.storeContent(KnowledgeType.PROMPT, "ok", "  ", "c"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void pathTraversalAttempt_neverWritesOutsideTheBasePath() {
        Path escaped = tempDir.getParent().resolve("escaped");
        assertThatThrownBy(() -> service.storeContent(
                KnowledgeType.SCRIPT, "../../escaped", "v1.0.0", "pwned"))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(escaped).doesNotExist();
    }
}
