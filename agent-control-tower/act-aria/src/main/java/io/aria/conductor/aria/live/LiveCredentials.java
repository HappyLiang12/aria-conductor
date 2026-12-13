package io.aria.conductor.aria.live;

import io.aria.conductor.execution.credential.LiveCredentialStore;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;

/**
 * Resolves the two Qwen credentials for the live bridge (spec L2), in this order:
 *
 * <ol>
 *   <li>the saved pair in {@code core_credentials} ({@link LiveCredentialStore});</li>
 *   <li>the environment ({@code DASHSCOPE_API_KEY} + {@code DASHSCOPE_WORKSPACE});</li>
 *   <li>the legacy {@code ~/.aria-conductor/qwen-live.env} file.</li>
 * </ol>
 *
 * <p>The file is {@code KEY=value} lines with mode 0600. A file any other local user could
 * read is refused outright, and the refusal names the path and the reason only — never a
 * value. The child receives these two keys through its environment and nothing else; they
 * never touch argv, a log line or a frame. On a volume without POSIX attributes (Windows)
 * the mode cannot be read at all, so that check is skipped and the reason is logged.
 *
 * <p>Resolved per {@code hello} rather than cached, so a rotated file or a newly saved pair
 * is picked up by the next socket without a restart.
 */
@Component
public class LiveCredentials {

    static final String API_KEY = "DASHSCOPE_API_KEY";
    static final String WORKSPACE = "DASHSCOPE_WORKSPACE";
    static final String HOME_PREFIX = "~/";

    private static final Logger log = LoggerFactory.getLogger(LiveCredentials.class);

    private final LiveProperties properties;
    private final LiveCredentialStore store;
    private final Function<String, String> environment;

    @Autowired
    public LiveCredentials(LiveProperties properties, ObjectProvider<LiveCredentialStore> store) {
        this(properties, store.getIfAvailable(), System::getenv);
    }

    /** Direct construction (tests, harnesses): no saved pair, the host environment as-is. */
    public LiveCredentials(LiveProperties properties) {
        this(properties, null, System::getenv);
    }

    /** Test seam: an explicit store and environment lookup. */
    LiveCredentials(LiveProperties properties, LiveCredentialStore store, Function<String, String> environment) {
        this.properties = properties;
        this.store = store;
        this.environment = environment;
    }

    /**
     * The pair in force now and where it came from. The database pair wins whole: a
     * half-saved pair is not a source, so the environment and then the file still answer.
     */
    public Resolved resolve() {
        if (store != null) {
            Optional<Map<String, String>> fromDb = store.resolveFromDb();
            if (fromDb.isPresent()) {
                return new Resolved(Source.DB, fromDb.get());
            }
        }
        String apiKey = environment.apply(API_KEY);
        String workspace = environment.apply(WORKSPACE);
        if (!blank(apiKey) && !blank(workspace)) {
            return new Resolved(Source.ENV,
                    Map.of(API_KEY, apiKey.trim(), WORKSPACE, workspace.trim()));
        }
        Optional<Map<String, String>> fromFile =
                load(expand(properties.credentialsFile(), Path.of(System.getProperty("user.home"))));
        return fromFile.map(values -> new Resolved(Source.FILE, values)).orElse(Resolved.NONE);
    }

    /** @return the two keys, or empty when no source has a complete pair */
    public Optional<Map<String, String>> load() {
        Resolved resolved = resolve();
        return resolved.source() == Source.NONE ? Optional.empty() : Optional.of(resolved.values());
    }

    public enum Source {
        DB, ENV, FILE, NONE
    }

    public record Resolved(Source source, Map<String, String> values) {
        static final Resolved NONE = new Resolved(Source.NONE, Map.of());
    }

    private static boolean blank(String value) {
        return value == null || value.isBlank();
    }

    static Optional<Map<String, String>> load(Path file) {
        if (!Files.isRegularFile(file)) {
            log.warn("qwen live credentials unavailable: path={} reason=missing", file);
            return Optional.empty();
        }
        if (!privateToOwner(file)) {
            log.warn("qwen live credentials refused: path={} reason=group_or_other_access", file);
            return Optional.empty();
        }
        Map<String, String> values;
        try {
            values = parse(Files.readAllLines(file));
        } catch (IOException e) {
            log.warn("qwen live credentials unavailable: path={} reason=unreadable", file);
            return Optional.empty();
        }
        String apiKey = values.get(API_KEY);
        String workspace = values.get(WORKSPACE);
        if (apiKey == null || apiKey.isBlank() || workspace == null || workspace.isBlank()) {
            log.warn("qwen live credentials incomplete: path={} reason=key_or_workspace_absent", file);
            return Optional.empty();
        }
        return Optional.of(Map.of(API_KEY, apiKey, WORKSPACE, workspace));
    }

    /** {@code ~/x} means {@code <home>/x}; an absolute or plain relative path is kept. */
    static Path expand(String configured, Path home) {
        if (configured == null || configured.isBlank()) {
            return home.resolve(".aria-conductor/qwen-live.env");
        }
        String trimmed = configured.trim();
        if (trimmed.equals("~")) {
            return home;
        }
        if (trimmed.startsWith(HOME_PREFIX)) {
            return home.resolve(trimmed.substring(HOME_PREFIX.length()));
        }
        return Path.of(trimmed);
    }

    private static boolean privateToOwner(Path file) {
        Set<PosixFilePermission> permissions;
        try {
            permissions = Files.getPosixFilePermissions(file);
        } catch (UnsupportedOperationException e) {
            // A volume without POSIX attributes (Windows) cannot answer the question, and
            // refusing every credential there would only hide the key behind a log line.
            // Say why the check did not run; never say what the file holds.
            log.warn("qwen live credentials mode unverifiable: path={} reason=posix_unsupported", file);
            return true;
        } catch (IOException e) {
            // A mode that cannot be verified is not a mode that was verified.
            return false;
        }
        return permissions.stream().noneMatch(permission ->
                permission.name().startsWith("GROUP_") || permission.name().startsWith("OTHERS_"));
    }

    private static Map<String, String> parse(List<String> lines) {
        Map<String, String> values = new LinkedHashMap<>();
        for (String raw : lines) {
            String line = raw.trim();
            if (line.isEmpty() || line.startsWith("#")) {
                continue;
            }
            int separator = line.indexOf('=');
            if (separator <= 0) {
                continue;
            }
            String key = line.substring(0, separator).trim();
            if (!API_KEY.equals(key) && !WORKSPACE.equals(key)) {
                continue;
            }
            values.put(key, unquote(line.substring(separator + 1).trim()));
        }
        return values;
    }

    private static String unquote(String value) {
        if (value.length() >= 2
                && ((value.startsWith("\"") && value.endsWith("\""))
                || (value.startsWith("'") && value.endsWith("'")))) {
            return value.substring(1, value.length() - 1).trim();
        }
        return value;
    }
}
