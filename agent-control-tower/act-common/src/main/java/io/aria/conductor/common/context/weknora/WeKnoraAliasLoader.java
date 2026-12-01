package io.aria.conductor.common.context.weknora;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.properties.bind.BindResult;
import org.springframework.boot.context.properties.bind.Bindable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.ConfigurationPropertySources;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.core.env.PropertySource;
import org.springframework.core.io.DefaultResourceLoader;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.core.io.ResourceLoader;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Loads the operator-configurable WeKnora alias dictionary from a classpath or
 * filesystem resource and exposes it as {@link WeKnoraAliasRule}s.
 *
 * <p>The location is a Spring resource location ({@code classpath:...}, {@code file:...})
 * or a bare filesystem path, so both the packaged seed
 * ({@value #DEFAULT_LOCATION}) and a mounted operator file work.
 *
 * <p>Fails safe, never at startup: a missing, unreadable, malformed or rule-less file
 * yields an empty rule list and exactly one warning. The warning names the property to
 * fix and never echoes the location, the file contents or a parser message, because a
 * YAML parse error quotes the offending source text.
 */
public final class WeKnoraAliasLoader {

    /** The packaged seed dictionary shipped in act-common. */
    public static final String DEFAULT_LOCATION = "classpath:weknora-query-aliases.yml";

    private static final Logger LOG = LoggerFactory.getLogger(WeKnoraAliasLoader.class);
    private static final String SOURCE_NAME = "weknora-query-aliases";
    private static final String CONFIG_POINTER = "aria.knowledge.weknora.query-aliases";
    /** A Windows drive-letter path is a local bare path, not an unsupported URL scheme. */
    private static final Pattern WINDOWS_ABSOLUTE = Pattern.compile("^[A-Za-z]:[\\\\/].*");

    private final String location;
    private final ResourceLoader resources;
    private volatile List<WeKnoraAliasRule> rules;

    public WeKnoraAliasLoader() {
        this(DEFAULT_LOCATION);
    }

    public WeKnoraAliasLoader(String location) {
        this(location, new DefaultResourceLoader());
    }

    public WeKnoraAliasLoader(String location, ResourceLoader resources) {
        this.location = location == null ? "" : location.strip();
        this.resources = resources == null ? new DefaultResourceLoader() : resources;
    }

    /**
     * The configured rules, or an empty list when the alias file cannot be used. Loaded
     * once and cached: the dictionary is startup configuration, so every planner built
     * from this loader sees the same rules and the fallback warning is logged once.
     */
    public List<WeKnoraAliasRule> rules() {
        List<WeKnoraAliasRule> loaded = rules;
        if (loaded == null) {
            synchronized (this) {
                loaded = rules;
                if (loaded == null) {
                    loaded = load();
                    rules = loaded;
                }
            }
        }
        return loaded;
    }

    private List<WeKnoraAliasRule> load() {
        if (location.isEmpty()) {
            return unavailable("missing-location");
        }
        Resource resource;
        try {
            resource = resolve(location);
        } catch (RuntimeException e) {
            return unavailable("unresolvable-location");
        }
        if (!resource.exists()) {
            return unavailable("missing");
        }
        List<WeKnoraAliasRule> bound;
        try {
            List<PropertySource<?>> sources = new YamlPropertySourceLoader().load(SOURCE_NAME, resource);
            if (sources.isEmpty()) {
                return unavailable("invalid");
            }
            Binder binder = new Binder(ConfigurationPropertySources.from(sources));
            BindResult<List<WeKnoraAliasRule>> result =
                    binder.bind("rules", Bindable.listOf(WeKnoraAliasRule.class));
            bound = result.orElse(List.of());
        } catch (IOException | RuntimeException e) {
            // Never log the exception: a YAML parser message quotes the source text.
            return unavailable("invalid");
        }
        return sanitize(bound);
    }

    private List<WeKnoraAliasRule> sanitize(List<WeKnoraAliasRule> bound) {
        List<WeKnoraAliasRule> valid = new ArrayList<>();
        int ignored = 0;
        for (WeKnoraAliasRule rule : bound) {
            List<String> triggers = clean(rule == null ? null : rule.triggers());
            List<String> queries = clean(rule == null ? null : rule.queries());
            if (triggers.isEmpty() || queries.isEmpty()) {
                ignored++;
                continue;
            }
            valid.add(new WeKnoraAliasRule(triggers, queries));
        }
        if (valid.isEmpty()) {
            return unavailable(ignored > 0 ? "invalid" : "empty");
        }
        if (ignored > 0) {
            LOG.warn("weknora query alias config ignored {} incomplete rule(s) of {}; verify {}",
                    ignored, valid.size() + ignored, CONFIG_POINTER);
        }
        return List.copyOf(valid);
    }

    /** Trims and drops blank entries; a null list is empty, never an error. */
    private static List<String> clean(List<String> values) {
        if (values == null) {
            return List.of();
        }
        List<String> cleaned = new ArrayList<>(values.size());
        for (String value : values) {
            if (value != null && !value.isBlank()) {
                cleaned.add(value.strip());
            }
        }
        return cleaned;
    }

    /**
     * A bare path is tried as a file first, then handed to the resource loader as-is.
     *
     * <p>Only local sources are accepted: {@code classpath:}, {@code file:} and a bare
     * filesystem path (a Windows drive-letter path counts as bare). Any other scheme —
     * {@code http:}, {@code https:}, {@code ftp:}, {@code jar:} — is refused before the
     * resource loader is consulted, so operator configuration can never make startup fetch
     * a remote document.
     */
    private Resource resolve(String location) {
        if (location.startsWith("classpath:") || location.startsWith("file:")) {
            return resources.getResource(location);
        }
        if (location.contains(":") && !WINDOWS_ABSOLUTE.matcher(location).matches()) {
            throw new IllegalArgumentException("The alias dictionary location uses an unsupported scheme");
        }
        try {
            Path path = Path.of(location);
            if (Files.isReadable(path)) {
                return new FileSystemResource(path);
            }
        } catch (InvalidPathException e) {
            // Not a filesystem path: let the resource loader resolve it.
        }
        return resources.getResource(location);
    }

    private List<WeKnoraAliasRule> unavailable(String reason) {
        LOG.warn("weknora query alias config unavailable ({}); verify {}, using the built-in "
                + "planner fallbacks only", reason, CONFIG_POINTER);
        return List.of();
    }
}
