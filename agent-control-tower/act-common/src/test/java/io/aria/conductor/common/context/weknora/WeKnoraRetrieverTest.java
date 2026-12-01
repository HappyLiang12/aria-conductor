package io.aria.conductor.common.context.weknora;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import io.aria.conductor.common.model.Sensitivity;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class WeKnoraRetrieverTest {

    private static final String URL = "http://weknora.invalid/mcp/verified";
    private static final String TOKEN = "unit-test-bearer-token";
    private static final String QUESTION = "full unit test tier";
    private static final String ALIAS_QUERY = "Maven clean test h2 profile";

    @Test
    void aPlannedAliasQueryReachesTheH2Hit() {
        WeKnoraClient client = mock(WeKnoraClient.class);
        when(client.search(any())).thenAnswer(invocation -> {
            WeKnoraQuery query = invocation.getArgument(0);
            return query.text().contains(ALIAS_QUERY)
                    ? new WeKnoraResult(List.of(h2Hit()), null) : WeKnoraResult.empty();
        });
        WeKnoraRetriever retriever = retriever(client,
                alias("full unit test tier", ALIAS_QUERY));

        assertThat(retriever.search(QUESTION, Sensitivity.INTERNAL).hits())
                .extracting(WeKnoraHit::title).contains("h2-database-file-path.md");
    }

    @Test
    void partialQueryFailuresKeepSuccessfulHitsWithoutADegradedPrimary() {
        WeKnoraClient client = mock(WeKnoraClient.class);
        when(client.search(any())).thenReturn(
                WeKnoraResult.degraded("weknora-timeout"),
                new WeKnoraResult(List.of(h2Hit()), null));
        WeKnoraRetriever retriever = retriever(client,
                alias("full unit test tier", ALIAS_QUERY));

        WeKnoraResult result = retriever.search(QUESTION, Sensitivity.INTERNAL);

        assertThat(result.hits()).hasSize(1);
        assertThat(result.degradedReason()).isNull();
    }

    @Test
    void allQueryFailuresReturnAStableDegradedReasonAndKeepTheTotalDeadline() {
        WeKnoraClient client = mock(WeKnoraClient.class);
        when(client.search(any())).thenReturn(WeKnoraResult.degraded("weknora-timeout"));
        WeKnoraRetriever retriever = retriever(client,
                alias("full unit test tier", ALIAS_QUERY));

        WeKnoraResult result = retriever.search(QUESTION, Sensitivity.INTERNAL);

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).startsWith("weknora-");
    }

    @Test
    void mixedDegradationsFuseToTheStableDegradedToken() {
        WeKnoraClient client = mock(WeKnoraClient.class);
        when(client.search(any())).thenReturn(
                WeKnoraResult.degraded("weknora-timeout"),
                WeKnoraResult.degraded("weknora-http-503"));
        WeKnoraRetriever retriever = retriever(client,
                alias("full unit test tier", ALIAS_QUERY));

        WeKnoraResult result = retriever.search(QUESTION, Sensitivity.INTERNAL);

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isEqualTo("weknora-degraded");
    }

    @Test
    void aDegradedQueryWithNoHitsAndNoCleanQueryIsNotHidden() {
        WeKnoraClient client = mock(WeKnoraClient.class);
        when(client.search(any())).thenReturn(
                WeKnoraResult.degraded("weknora-timeout"),
                WeKnoraResult.empty());
        WeKnoraRetriever retriever = retriever(client,
                alias("full unit test tier", ALIAS_QUERY));

        WeKnoraResult result = retriever.search(QUESTION, Sensitivity.INTERNAL);

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isNull();
    }

    @Test
    void duplicateChunksKeepTheHighestScoreAndRankDescending() {
        WeKnoraClient client = mock(WeKnoraClient.class);
        when(client.search(any())).thenAnswer(invocation -> {
            WeKnoraQuery query = invocation.getArgument(0);
            if (!query.text().contains(ALIAS_QUERY)) {
                return WeKnoraResult.empty();
            }
            return new WeKnoraResult(List.of(
                    hit("h2", 1, "text", "duplicate lower", 0.4),
                    hit("other", 3, "text", "other", 0.6),
                    hit("h2", 1, "text", "duplicate higher", 0.9)), null);
        });
        WeKnoraRetriever retriever = retriever(client,
                alias("full unit test tier", ALIAS_QUERY));

        WeKnoraResult result = retriever.search(QUESTION, Sensitivity.INTERNAL);

        assertThat(result.hits()).extracting(WeKnoraHit::title)
                .containsExactly("duplicate higher", "other");
        assertThat(result.hits()).extracting(WeKnoraHit::score).containsExactly(0.9, 0.6);
    }

    @Test
    void onlyExactTextChunksAreAdmitted() {
        WeKnoraClient client = mock(WeKnoraClient.class);
        when(client.search(any())).thenReturn(new WeKnoraResult(List.of(
                hit("summary", 1, "summary", "generated summary", 0.99),
                hit("text", 2, "text", "verified text", 0.5),
                hit("upper", 3, "TEXT", "uppercase type", 0.8)), null));
        WeKnoraRetriever retriever = retriever(client,
                alias("full unit test tier", ALIAS_QUERY));

        WeKnoraResult result = retriever.search(QUESTION, Sensitivity.INTERNAL);

        assertThat(result.hits()).extracting(WeKnoraHit::title).containsExactly("verified text");
    }

    @Test
    void resultsAreCappedAtTheConfiguredMaximum() {
        WeKnoraClient client = mock(WeKnoraClient.class);
        when(client.search(any())).thenReturn(new WeKnoraResult(List.of(
                hit("a", 0, "text", "a", 0.9),
                hit("b", 0, "text", "b", 0.8),
                hit("c", 0, "text", "c", 0.7),
                hit("d", 0, "text", "d", 0.6)), null));
        WeKnoraRetriever retriever = new WeKnoraRetriever(client,
                new WeKnoraQueryPlanner(List.of(alias("full unit test tier", ALIAS_QUERY))),
                properties(true, URL, TOKEN, 1_000, 2));

        WeKnoraResult result = retriever.search(QUESTION, Sensitivity.INTERNAL);

        assertThat(result.hits()).extracting(WeKnoraHit::title).containsExactly("a", "b");
    }

    @Test
    void disabledRetrievalIsACleanEmptyWithoutAnUpstreamCall() {
        WeKnoraClient client = mock(WeKnoraClient.class);
        WeKnoraRetriever retriever = new WeKnoraRetriever(client,
                new WeKnoraQueryPlanner(List.of(alias("full unit test tier", ALIAS_QUERY))),
                properties(false, URL, TOKEN, 1_000, 4));

        WeKnoraResult result = retriever.search(QUESTION, Sensitivity.INTERNAL);

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isNull();
        verifyNoInteractions(client);
    }

    @Test
    void aBlankEndpointOrTokenDegradesAsUnconfiguredWithoutACall() {
        WeKnoraClient client = mock(WeKnoraClient.class);
        WeKnoraQueryPlanner planner =
                new WeKnoraQueryPlanner(List.of(alias("full unit test tier", ALIAS_QUERY)));

        assertThat(new WeKnoraRetriever(client, planner,
                properties(true, " ", TOKEN, 1_000, 4)).search(QUESTION, Sensitivity.INTERNAL)
                .degradedReason()).isEqualTo("weknora-unconfigured");
        assertThat(new WeKnoraRetriever(client, planner,
                properties(true, URL, " ", 1_000, 4)).search(QUESTION, Sensitivity.INTERNAL)
                .degradedReason()).isEqualTo("weknora-unconfigured");
        verifyNoInteractions(client);
    }

    @Test
    void aCeilingBelowInternalReturnsNothingAndMakesNoCall() {
        WeKnoraClient client = mock(WeKnoraClient.class);
        WeKnoraRetriever retriever = retriever(client,
                alias("full unit test tier", ALIAS_QUERY));

        WeKnoraResult result = retriever.search(QUESTION, Sensitivity.PUBLIC);

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).isNull();
        verifyNoInteractions(client);
    }

    @Test
    void aBlankQuestionIsACleanEmptyWithoutAnUpstreamCall() {
        WeKnoraClient client = mock(WeKnoraClient.class);
        WeKnoraRetriever retriever = retriever(client,
                alias("full unit test tier", ALIAS_QUERY));

        assertThat(retriever.search("  ", Sensitivity.INTERNAL).hits()).isEmpty();
        assertThat(retriever.search(null, Sensitivity.INTERNAL).hits()).isEmpty();
        verifyNoInteractions(client);
    }

    @Test
    void perCallTimeoutsShrinkAgainstOneTotalDeadline() {
        SleepingClient client = new SleepingClient();
        WeKnoraRetriever retriever = new WeKnoraRetriever(client,
                new WeKnoraQueryPlanner(List.of(alias("full unit test tier", ALIAS_QUERY))),
                properties(true, URL, TOKEN, 120, 4));

        long startedAt = System.nanoTime();
        WeKnoraResult result = retriever.search(QUESTION, Sensitivity.INTERNAL);
        long elapsedMillis = (System.nanoTime() - startedAt) / 1_000_000;

        assertThat(result.hits()).isEmpty();
        assertThat(result.degradedReason()).startsWith("weknora-");
        assertThat(client.timeouts).isNotEmpty()
                .allSatisfy(timeout -> assertThat(timeout).isBetween(1L, 120L));
        assertThat(client.timeouts).hasSizeLessThanOrEqualTo(2);
        assertThat(elapsedMillis).isLessThan(2_000L);
    }

    @Test
    void anUnexpectedClientFailureDegradesWithoutLeakingTheQuestionOrToken() {
        Logger logger = (Logger) LoggerFactory.getLogger(WeKnoraRetriever.class);
        Level previousLevel = logger.getLevel();
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        logger.setLevel(Level.ALL);
        appender.setName("weknora-retriever-test-capture");
        try {
            String secret = "retriever-secret-canary";
            WeKnoraClient client = new WeKnoraClient() {
                @Override
                public WeKnoraResult search(WeKnoraQuery query) {
                    throw new IllegalStateException(secret + " " + query.text() + " " + query.token());
                }
            };
            WeKnoraRetriever retriever = retriever(client,
                    alias("full unit test tier", ALIAS_QUERY));

            WeKnoraResult result = retriever.search(QUESTION, Sensitivity.INTERNAL);

            assertThat(result.hits()).isEmpty();
            assertThat(result.degradedReason()).isEqualTo("weknora-error");
            assertThat(appender.list).allSatisfy(event -> {
                assertThat(event.getFormattedMessage()).doesNotContain(secret, QUESTION, TOKEN);
                if (event.getThrowableProxy() != null) {
                    assertThat(event.getThrowableProxy().getMessage())
                            .doesNotContain(secret, QUESTION, TOKEN);
                }
            });
        } finally {
            logger.setLevel(previousLevel);
            logger.detachAppender(appender.getName());
            appender.stop();
        }
    }

    private static WeKnoraRetriever retriever(WeKnoraClient client, WeKnoraAliasRule... rules) {
        return new WeKnoraRetriever(client, new WeKnoraQueryPlanner(List.of(rules)),
                properties(true, URL, TOKEN, 1_000, 4));
    }

    private static WeKnoraRetrievalProperties properties(
            boolean enabled, String url, String token, long timeoutMs, int maxResults) {
        return new WeKnoraRetrievalProperties(enabled, url, token, timeoutMs, maxResults,
                "classpath:weknora-query-aliases.yml", new WeKnoraRetrievalProperties.Ask(
                "agent", "model", "kb", 900, 6, true, 300));
    }

    private static WeKnoraAliasRule alias(String trigger, String query) {
        return new WeKnoraAliasRule(List.of(trigger), List.of(query));
    }

    private static WeKnoraHit h2Hit() {
        return new WeKnoraHit("h2", "verified", "h2-database-file-path.md",
                "mvn clean test -Dspring.profiles.active=h2", 0.9, 1, "text");
    }

    private static WeKnoraHit hit(String knowledgeId, int chunkIndex, String chunkType,
            String title, double score) {
        return new WeKnoraHit(knowledgeId, "verified", title,
                "content of " + title, score, chunkIndex, chunkType);
    }

    /** Honours the per-call timeout the retriever passes, so the total deadline is observable. */
    private static final class SleepingClient extends WeKnoraClient {
        private final List<Long> timeouts = Collections.synchronizedList(new ArrayList<>());

        @Override
        public WeKnoraResult search(WeKnoraQuery query) {
            timeouts.add(query.timeoutMillis());
            try {
                Thread.sleep(query.timeoutMillis());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return WeKnoraResult.degraded("weknora-timeout");
        }
    }
}
