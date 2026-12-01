package io.aria.conductor.common.context.weknora;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Locale;

import static org.assertj.core.api.Assertions.assertThat;

class WeKnoraQueryPlannerTest {

    @Test
    void theFullUnitTestIntentAddsTheFocusedH2Query() {
        WeKnoraQueryPlanner planner = planner(
                new WeKnoraAliasRule(List.of("full unit test tier", "full unit tests"),
                        List.of("Maven clean test h2 profile")));

        List<String> queries = planner.plan("What Maven command runs the full unit test tier?");

        assertThat(queries).contains("Maven clean test h2 profile");
        assertThat(queries).hasSizeLessThanOrEqualTo(4);
    }

    @Test
    void codeTokensAndFlagsArePreservedAndDuplicatesRemoved() {
        WeKnoraQueryPlanner planner = planner(alias("initial prompt", "promptSeed run API"));
        List<String> queries = planner.plan("What is promptSeed for /api/v1/runs?");
        assertThat(queries).anyMatch(q -> q.contains("promptSeed"));
        assertThat(queries).doesNotHaveDuplicates();
    }

    @Test
    void aMissingAliasFileFallsBackToTheOriginalAndStopwordForm() {
        WeKnoraQueryPlanner planner = new WeKnoraQueryPlanner(List.of());
        assertThat(planner.plan("What Maven command runs the full unit test tier?"))
                .isNotEmpty().hasSizeLessThanOrEqualTo(4);
    }

    @Test
    void theOriginalQuestionLeadsAndMatchingAliasQueriesFollowInRuleOrder() {
        WeKnoraQueryPlanner planner = planner(
                new WeKnoraAliasRule(List.of("full unit test tier"), List.of("Maven clean test h2 profile")),
                new WeKnoraAliasRule(List.of("maven command"), List.of("Maven clean install skipTests")));

        List<String> queries = planner.plan("What Maven command runs the full unit test tier?");

        assertThat(queries.get(0)).isEqualTo("What Maven command runs the full unit test tier?");
        assertThat(queries.get(1)).isEqualTo("Maven clean test h2 profile");
        assertThat(queries.get(2)).isEqualTo("Maven clean install skipTests");
        assertThat(queries).hasSizeLessThanOrEqualTo(4);
    }

    @Test
    void anAliasTriggerMatchesCaseInsensitively() {
        WeKnoraQueryPlanner planner = planner(alias("FULL Unit Test Tier", "Maven clean test h2 profile"));

        assertThat(planner.plan("the full unit test tier"))
                .contains("Maven clean test h2 profile");
    }

    @Test
    void aQuestionWithSeveralClausesAddsTheSentenceForms() {
        WeKnoraQueryPlanner planner = new WeKnoraQueryPlanner(List.of());

        List<String> queries = planner
                .plan("What is the full unit test tier? Which Maven flag skips tests?");

        assertThat(queries).contains("Which Maven flag skips tests");
        assertThat(queries).hasSize(4);
    }

    @Test
    void aMultiLineQuestionAddsTheLineForms() {
        WeKnoraQueryPlanner planner = new WeKnoraQueryPlanner(List.of());

        List<String> queries = planner
                .plan("What is the Maven command\nWhich profile is required?");

        assertThat(queries).contains("Which profile is required");
        assertThat(queries).doesNotHaveDuplicates().hasSizeLessThanOrEqualTo(4);
    }

    @Test
    void theStopwordFormKeepsCodeLikeTokens() {
        WeKnoraQueryPlanner planner = new WeKnoraQueryPlanner(List.of());

        List<String> queries = planner.plan("What is the promptSeed field for /api/v1/runs?");

        assertThat(queries).anySatisfy(query -> assertThat(query)
                .doesNotContain("What ")
                .contains("promptSeed", "/api/v1/runs"));
    }

    @Test
    void thePlanIsCappedAtFourQueriesAndIsDeterministic() {
        WeKnoraQueryPlanner planner = planner(
                new WeKnoraAliasRule(List.of("full unit test tier"),
                        List.of("Maven clean test h2 profile", "Spring profile h2", "h2 unit tests")),
                new WeKnoraAliasRule(List.of("maven command"),
                        List.of("Maven clean install skipTests", "Maven skip tests")));
        String question = "What Maven command runs the full unit test tier?";

        List<String> queries = planner.plan(question);

        assertThat(queries).hasSize(4);
        assertThat(queries).doesNotHaveDuplicates();
        assertThat(planner.plan(question)).isEqualTo(queries);
    }

    @Test
    void anAliasQueryEqualToTheOriginalQuestionIsNotDuplicated() {
        WeKnoraQueryPlanner planner = planner(
                new WeKnoraAliasRule(List.of("full unit test tier"),
                        List.of("What Maven command runs the full unit test tier?")));

        List<String> queries = planner.plan("What Maven command runs the full unit test tier?");

        assertThat(queries.get(0)).isEqualTo("What Maven command runs the full unit test tier?");
        assertThat(queries).doesNotHaveDuplicates().hasSizeLessThanOrEqualTo(4);
    }

    /**
     * R3 Task 5 C1, Ruling 17: the approval payload and the audit row may carry dictionary
     * aliases only, never the question, its whitespace-normalized form, its stopword form or a
     * sentence form. {@link WeKnoraQueryPlanner#aliasQueries} is the one source of those
     * aliases and {@link WeKnoraQueryPlanner#plan} reuses it, so the two views cannot disagree
     * about which entries came from the dictionary.
     */
    @Test
    void aliasQueriesAreTheDictionaryHitsOnlyAndPlanReusesThem() {
        WeKnoraQueryPlanner planner = planner(
                new WeKnoraAliasRule(List.of("full unit test tier"),
                        List.of("Maven clean test h2 profile", "Spring profile h2")),
                new WeKnoraAliasRule(List.of("bearer token"), List.of("token rotation policy")));
        String question = "Is the  bearer token rotated after the full unit test tier  runs?";

        List<String> aliases = planner.aliasQueries(question);

        assertThat(aliases).containsExactly("Maven clean test h2 profile", "Spring profile h2",
                "token rotation policy");
        assertThat(aliases)
                .as("no entry is a piece of the question itself")
                .noneMatch(alias -> question.toLowerCase(Locale.ROOT)
                        .contains(alias.toLowerCase(Locale.ROOT)));
        assertThat(planner.plan(question))
                .as("plan leads with the whitespace-normalized question and reuses the alias list")
                .startsWith("Is the bearer token rotated after the full unit test tier runs?")
                .containsAll(aliases)
                .doesNotHaveDuplicates();
    }

    @Test
    void aliasQueriesAreEmptyWhenNothingMatchesOrTheQuestionIsBlank() {
        WeKnoraQueryPlanner planner = planner(alias("full unit test tier", "Maven clean test h2 profile"));

        assertThat(planner.aliasQueries("something else entirely")).isEmpty();
        assertThat(planner.aliasQueries(null)).isEmpty();
        assertThat(planner.aliasQueries("   ")).isEmpty();
    }

    @Test
    void aBlankQuestionPlansNoQueries() {
        WeKnoraQueryPlanner planner = planner(alias("full unit test tier", "Maven clean test h2 profile"));

        assertThat(planner.plan(null)).isEmpty();
        assertThat(planner.plan("")).isEmpty();
        assertThat(planner.plan("   ")).isEmpty();
    }

    private static WeKnoraQueryPlanner planner(WeKnoraAliasRule... rules) {
        return new WeKnoraQueryPlanner(List.of(rules));
    }

    private static WeKnoraAliasRule alias(String trigger, String query) {
        return new WeKnoraAliasRule(List.of(trigger), List.of(query));
    }
}
