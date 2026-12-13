package io.aria.conductor.aria.live;

import io.aria.conductor.common.model.CoreCredential;
import io.aria.conductor.execution.credential.LiveCredentialStore;
import io.aria.conductor.execution.repository.CoreCredentialRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

import java.net.URI;
import java.nio.file.FileSystem;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/**
 * Spec L2: the Qwen credentials come from a 0600 env file, only two keys are read, and a
 * file any other local user could read is refused (the refusal says which path and why,
 * never a value).
 */
class LiveCredentialsTest {

    @TempDir
    Path dir;

    @Test
    @EnabledOnOs({OS.LINUX, OS.MAC})
    void aPrivateFileYieldsBothKeys() throws Exception {
        Path file = credentials("""
                # qwen live credentials
                DASHSCOPE_API_KEY=sk-live-0123456789
                DASHSCOPE_WORKSPACE=ws-singapore-1
                """);

        Optional<Map<String, String>> loaded = LiveCredentials.load(file);

        assertThat(loaded).isPresent();
        assertThat(loaded.get())
                .containsEntry("DASHSCOPE_API_KEY", "sk-live-0123456789")
                .containsEntry("DASHSCOPE_WORKSPACE", "ws-singapore-1")
                .hasSize(2);
    }

    @Test
    @EnabledOnOs({OS.LINUX, OS.MAC})
    void quotedValuesAreUnquotedAndOtherKeysAreIgnored() throws Exception {
        Path file = credentials("""
                DASHSCOPE_API_KEY="sk-live-quoted"
                DASHSCOPE_WORKSPACE='ws-quoted'
                UNRELATED=1
                """);

        Map<String, String> loaded = LiveCredentials.load(file).orElseThrow();

        assertThat(loaded).containsEntry("DASHSCOPE_API_KEY", "sk-live-quoted")
                .containsEntry("DASHSCOPE_WORKSPACE", "ws-quoted")
                .hasSize(2);
    }

    @Test
    @EnabledOnOs({OS.LINUX, OS.MAC})
    void aFileAnyOtherUserCouldReadIsRefused() throws Exception {
        Path file = credentials("DASHSCOPE_API_KEY=sk-live-group-readable\nDASHSCOPE_WORKSPACE=ws\n");
        Files.setPosixFilePermissions(file, PosixFilePermissions.fromString("rw-r--r--"));

        assertThat(LiveCredentials.load(file)).isEmpty();

        Files.setPosixFilePermissions(file, PosixFilePermissions.fromString("rw-rw----"));
        assertThat(LiveCredentials.load(file)).isEmpty();
    }

    @Test
    void aFileSystemWithoutPosixAttributesSkipsTheModeCheck() throws Exception {
        Path zip = dir.resolve("credentials.zip");
        try (FileSystem fs = FileSystems.newFileSystem(URI.create("jar:" + zip.toUri()),
                Map.of("create", "true"))) {
            Path file = fs.getPath("qwen-live.env");
            Files.writeString(file, "DASHSCOPE_API_KEY=sk-live-no-posix\nDASHSCOPE_WORKSPACE=ws\n");

            // The premise: this file system has no POSIX view at all, which is the Windows
            // case. The loader skips the check rather than refusing every credential there.
            assertThatThrownBy(() -> Files.getPosixFilePermissions(file))
                    .isInstanceOf(UnsupportedOperationException.class);

            assertThat(LiveCredentials.load(file)).isPresent();
        }
    }

    @Test
    void aMissingFileIsUnavailable() {
        assertThat(LiveCredentials.load(dir.resolve("absent.env"))).isEmpty();
    }

    @Test
    void aMissingKeyIsUnavailable() throws Exception {
        Path file = credentials("DASHSCOPE_API_KEY=sk-live-only\n");

        assertThat(LiveCredentials.load(file)).isEmpty();
    }

    @Test
    void blankValuesAreTreatedAsMissing() throws Exception {
        Path file = credentials("DASHSCOPE_API_KEY=\nDASHSCOPE_WORKSPACE=ws\n");

        assertThat(LiveCredentials.load(file)).isEmpty();
    }

    @Test
    void theConfiguredPathIsExpandedFromTheHomeDirectory() {
        Path home = Path.of(System.getProperty("user.home"));
        LiveProperties properties = new LiveProperties(true, null,
                "~/.aria-conductor/qwen-live.env", "", 0, 0, false, null, null, 0, 0, 0, 0, null);

        assertThat(LiveCredentials.expand(properties.credentialsFile(), home))
                .isEqualTo(home.resolve(".aria-conductor/qwen-live.env"));
        assertThat(LiveCredentials.expand("/absolute/live.env", home))
                .isEqualTo(Path.of("/absolute/live.env"));
    }

    @Test
    void theSavedPairWinsOverTheEnvironmentAndTheFile() throws Exception {
        Path file = credentials("DASHSCOPE_API_KEY=sk-from-file\nDASHSCOPE_WORKSPACE=ws-file\n");
        LiveCredentialStore store = mock(LiveCredentialStore.class);
        when(store.resolveFromDb()).thenReturn(Optional.of(Map.of(
                "DASHSCOPE_API_KEY", "sk-from-db", "DASHSCOPE_WORKSPACE", "ws-db")));
        LiveCredentials credentials = new LiveCredentials(
                properties(file), store, name -> "env-value");

        LiveCredentials.Resolved resolved = credentials.resolve();

        assertThat(resolved.source()).isEqualTo(LiveCredentials.Source.DB);
        assertThat(resolved.values()).containsEntry("DASHSCOPE_API_KEY", "sk-from-db")
                .containsEntry("DASHSCOPE_WORKSPACE", "ws-db");
        assertThat(credentials.load()).contains(resolved.values());
    }

    @Test
    void anIncompleteSavedPairFallsBackToTheEnvironment() throws Exception {
        Path file = credentials("DASHSCOPE_API_KEY=sk-from-file\nDASHSCOPE_WORKSPACE=ws-file\n");
        CoreCredentialRepository repository = mock(CoreCredentialRepository.class);
        when(repository.findById(LiveCredentialStore.API_KEY_CORE_ID)).thenReturn(Optional.of(
                CoreCredential.builder().coreId(LiveCredentialStore.API_KEY_CORE_ID)
                        .environmentVariable("DASHSCOPE_API_KEY").value("sk-from-db").build()));
        when(repository.findById(LiveCredentialStore.WORKSPACE_CORE_ID)).thenReturn(Optional.empty());
        LiveCredentialStore store = new LiveCredentialStore(repository);
        Map<String, String> environment = Map.of(
                "DASHSCOPE_API_KEY", "sk-from-env", "DASHSCOPE_WORKSPACE", "ws-env");
        LiveCredentials credentials = new LiveCredentials(properties(file), store, environment::get);

        LiveCredentials.Resolved resolved = credentials.resolve();

        assertThat(resolved.source()).isEqualTo(LiveCredentials.Source.ENV);
        assertThat(resolved.values()).containsEntry("DASHSCOPE_API_KEY", "sk-from-env")
                .containsEntry("DASHSCOPE_WORKSPACE", "ws-env");
    }

    @Test
    void theEnvironmentWinsOverTheLegacyFile() throws Exception {
        Path file = credentials("DASHSCOPE_API_KEY=sk-from-file\nDASHSCOPE_WORKSPACE=ws-file\n");
        Map<String, String> environment = Map.of(
                "DASHSCOPE_API_KEY", "sk-from-env", "DASHSCOPE_WORKSPACE", "ws-env");
        LiveCredentials credentials = new LiveCredentials(properties(file), null, environment::get);

        LiveCredentials.Resolved resolved = credentials.resolve();

        assertThat(resolved.source()).isEqualTo(LiveCredentials.Source.ENV);
        assertThat(resolved.values()).containsEntry("DASHSCOPE_API_KEY", "sk-from-env");
    }

    @Test
    void aHalfSetEnvironmentFallsBackToTheFile() throws Exception {
        Path file = credentials("DASHSCOPE_API_KEY=sk-from-file\nDASHSCOPE_WORKSPACE=ws-file\n");
        Map<String, String> environment = Map.of("DASHSCOPE_API_KEY", "sk-from-env");
        LiveCredentials credentials = new LiveCredentials(properties(file), null, environment::get);

        LiveCredentials.Resolved resolved = credentials.resolve();

        assertThat(resolved.source()).isEqualTo(LiveCredentials.Source.FILE);
        assertThat(resolved.values()).containsEntry("DASHSCOPE_API_KEY", "sk-from-file")
                .containsEntry("DASHSCOPE_WORKSPACE", "ws-file");
    }

    @Test
    void noSourceAtAllResolvesToNone() {
        LiveProperties properties = new LiveProperties(true, null,
                dir.resolve("absent.env").toString(), "", 0, 0, false, null, null, 0, 0, 0, 0, null);
        LiveCredentialStore store = mock(LiveCredentialStore.class);
        when(store.resolveFromDb()).thenReturn(Optional.empty());
        LiveCredentials credentials = new LiveCredentials(properties, store, name -> null);

        assertThat(credentials.resolve().source()).isEqualTo(LiveCredentials.Source.NONE);
        assertThat(credentials.resolve().values()).isEmpty();
        assertThat(credentials.load()).isEmpty();
    }

    private static LiveProperties properties(Path file) {
        return new LiveProperties(true, null, file.toString(), "", 0, 0, false, null, null, 0, 0, 0, 0, null);
    }

    private Path credentials(String body) throws Exception {
        Path file = Files.createTempFile(dir, "qwen-live", ".env");
        Files.writeString(file, body);
        try {
            Files.setPosixFilePermissions(file, PosixFilePermissions.fromString("rw-------"));
        } catch (UnsupportedOperationException e) {
            // A Windows volume has no POSIX mode: the loader skips the check there too.
        }
        return file;
    }
}
