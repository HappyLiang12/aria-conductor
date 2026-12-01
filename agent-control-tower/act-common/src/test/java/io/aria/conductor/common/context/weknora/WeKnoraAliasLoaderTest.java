package io.aria.conductor.common.context.weknora;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.LoggerFactory;
import org.springframework.core.io.Resource;
import org.springframework.core.io.ResourceLoader;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

class WeKnoraAliasLoaderTest {

    private static final String SEED = "classpath:weknora-query-aliases.yml";

    private final Logger loaderLogger = (Logger) LoggerFactory.getLogger(WeKnoraAliasLoader.class);
    private final ListAppender<ILoggingEvent> warnings = new ListAppender<>();

    @BeforeEach
    void attachAppender() {
        warnings.start();
        loaderLogger.addAppender(warnings);
    }

    @AfterEach
    void detachAppender() {
        loaderLogger.detachAppender(warnings);
        warnings.stop();
    }

    @Test
    void theSeedClasspathDictionaryLoadsTheThreeReviewedRules() {
        List<WeKnoraAliasRule> rules = new WeKnoraAliasLoader(SEED).rules();

        assertThat(rules).hasSize(3);
        assertThat(rules.get(0).triggers()).contains("full unit test tier", "full unit tests");
        assertThat(rules.get(0).queries()).containsExactly("Maven clean test h2 profile");
        assertThat(rules.get(1).triggers()).containsExactly("install backend dependencies skipping tests");
        assertThat(rules.get(1).queries()).containsExactly("Maven clean install skipTests");
        assertThat(rules.get(2).triggers())
                .containsExactly("run api initial prompt field", "initial prompt field");
        assertThat(rules.get(2).queries()).containsExactly("promptSeed run API");
        assertThat(warnings.list).isEmpty();
    }

    @Test
    void aBareFilesystemPathIsLoadedAsAFile(@TempDir Path dir) throws IOException {
        Path aliases = dir.resolve("aliases.yml");
        Files.writeString(aliases, """
                rules:
                  - triggers:
                      - release checklist
                    queries:
                      - Maven verify release profile
                """);

        List<WeKnoraAliasRule> rules = new WeKnoraAliasLoader(aliases.toString()).rules();

        assertThat(rules).containsExactly(
                new WeKnoraAliasRule(List.of("release checklist"), List.of("Maven verify release profile")));
        assertThat(warnings.list).isEmpty();
    }

    @Test
    void aFileUriIsLoadedAsAFile(@TempDir Path dir) throws IOException {
        Path aliases = dir.resolve("aliases.yml");
        Files.writeString(aliases, """
                rules:
                  - triggers: ["release checklist"]
                    queries: ["Maven verify release profile"]
                """);

        List<WeKnoraAliasRule> rules = new WeKnoraAliasLoader(aliases.toUri().toString()).rules();

        assertThat(rules).hasSize(1);
        assertThat(rules.get(0).queries()).containsExactly("Maven verify release profile");
        assertThat(warnings.list).isEmpty();
    }

    @Test
    void aMissingFileYieldsNoRulesAndExactlyOneContentFreeWarning() {
        WeKnoraAliasLoader loader = new WeKnoraAliasLoader("classpath:no-such-alias-file.yml");

        assertThat(loader.rules()).isEmpty();
        assertThat(loader.rules()).isEmpty();

        assertThat(warnings.list).hasSize(1);
        assertThat(warnings.list.get(0).getFormattedMessage())
                .contains("weknora")
                .doesNotContain("no-such-alias-file.yml");
    }

    @Test
    void anInvalidAliasFileYieldsNoRulesAndOneWarningWithoutTheFileContents(@TempDir Path dir)
            throws IOException {
        String secretMarker = "secret-marker-" + System.nanoTime();
        Path aliases = dir.resolve("aliases.yml");
        Files.writeString(aliases, """
                rules:
                  - triggers: ["%s"
                    queries: ["never bound"]
                """.formatted(secretMarker));

        WeKnoraAliasLoader loader = new WeKnoraAliasLoader(aliases.toString());

        assertThat(loader.rules()).isEmpty();
        assertThat(warnings.list).hasSize(1);
        assertThat(warnings.list.get(0).getFormattedMessage()).doesNotContain(secretMarker);
        assertThat(warnings.list.get(0).getThrowableProxy()).isNull();
    }

    @Test
    void anAliasFileWithoutRulesYieldsNoRulesAndOneWarning(@TempDir Path dir) throws IOException {
        Path aliases = dir.resolve("aliases.yml");
        Files.writeString(aliases, "other: value\n");

        assertThat(new WeKnoraAliasLoader(aliases.toString()).rules()).isEmpty();
        assertThat(warnings.list).hasSize(1);
    }

    /**
     * The dictionary is local operator configuration: an {@code http:}/{@code https:} location
     * must be refused before the resource loader is consulted, so startup never fetches a remote
     * document. The fallback stays the content-free empty-rules warning.
     */
    @Test
    void aRemoteUrlLocationIsRefusedWithoutConsultingTheResourceLoader() {
        String remote = "https://aliases.example.invalid/weknora.yml";
        ResourceLoader refusing = new ResourceLoader() {
            @Override
            public Resource getResource(String location) {
                throw new AssertionError("the alias loader must never resolve " + location);
            }

            @Override
            public ClassLoader getClassLoader() {
                return WeKnoraAliasLoaderTest.class.getClassLoader();
            }
        };
        WeKnoraAliasLoader loader = new WeKnoraAliasLoader(remote, refusing);

        assertThat(loader.rules()).isEmpty();
        assertThat(warnings.list).hasSize(1);
        assertThat(warnings.list.get(0).getFormattedMessage())
                .contains("weknora")
                .doesNotContain("aliases.example.invalid");
    }

    @Test
    void theLoadedSeedRulesDriveThePlanner() {
        WeKnoraQueryPlanner planner = new WeKnoraQueryPlanner(new WeKnoraAliasLoader(SEED).rules());

        assertThat(planner.plan("What Maven command runs the full unit test tier?"))
                .contains("Maven clean test h2 profile");
    }
}
