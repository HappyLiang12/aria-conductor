package io.aria.conductor.common.context.weknora;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Turns one natural question into an ordered, de-duplicated list of at most
 * {@value #MAX_QUERIES} WeKnora search queries.
 *
 * <p>Deterministic by construction: it is a pure function of the question and the
 * configured alias rules, it never calls an LLM, and it iterates no unordered
 * collection. The order is the contract shared by Aria context, {@code query_knowledge}
 * and {@code ask_knowledge}:
 *
 * <ol>
 *   <li>the original question, for semantic recall;</li>
 *   <li>the alias queries of every rule whose trigger occurs in the question, in
 *       configured rule/query order;</li>
 *   <li>a stopword-stripped keyword form of the question;</li>
 *   <li>sentence-level forms when the question has several clauses.</li>
 * </ol>
 *
 * <p>{@link #aliasQueries(String)} is the dictionary-only subset of that plan. An approval
 * payload or an audit row quotes only those entries (R3 Ruling 17); every other entry derives
 * from the question itself and stays inside the JVM.
 *
 * <p>Code-like tokens ({@code promptSeed}, {@code /api/v1/runs}, flags, file names,
 * versions) are never rewritten, case-folded or split, so a version such as
 * {@code 0.9.0} or a file such as {@code application.yml} survives intact.
 *
 * @see WeKnoraAliasRule
 * @see WeKnoraAliasLoader
 */
public final class WeKnoraQueryPlanner {

    /** The hard cap on planned queries; the upstream search budget is sized for it. */
    public static final int MAX_QUERIES = 4;

    /**
     * Function words only: stripping a content word would lose the intent, and stripping
     * a code token would break the retrieval it exists to trigger.
     */
    private static final Set<String> STOPWORDS = Set.of(
            "a", "about", "an", "and", "any", "are", "as", "at", "be", "been", "being",
            "but", "by", "can", "could", "did", "do", "does", "doing", "for", "from",
            "had", "has", "have", "how", "i", "if", "in", "into", "is", "it", "its",
            "me", "might", "must", "my", "of", "on", "or", "our", "per", "please",
            "shall", "should", "so", "than", "that", "the", "their", "them", "then",
            "there", "these", "they", "this", "those", "to", "us", "via", "was", "we",
            "were", "what", "when", "where", "which", "who", "whom", "whose", "why",
            "will", "with", "would", "you", "your");

    /** Sentence boundaries; a period is deliberately absent so versions survive intact. */
    private static final String CLAUSE_SEPARATORS = "?!;\r\n";

    private static final Pattern WHITESPACE = Pattern.compile("\\s+");

    private final List<WeKnoraAliasRule> rules;

    /** The production constructor: the loader's committed rules, or an empty list. */
    public WeKnoraQueryPlanner(List<WeKnoraAliasRule> rules) {
        this.rules = rules == null ? List.of() : List.copyOf(rules);
    }

    /**
     * Plans the searches for one question.
     *
     * @return an immutable list of 0..4 distinct, trimmed, non-blank queries; empty only
     *         for a null or blank question
     */
    public List<String> plan(String question) {
        String original = normalize(question);
        if (!plannable(original)) {
            return List.of();
        }
        Map<String, String> ordered = new LinkedHashMap<>();
        add(ordered, original);
        for (String alias : aliasQueries(question)) {
            add(ordered, alias);
        }
        add(ordered, keywordForm(original));
        for (String clause : sentenceForms(question)) {
            add(ordered, clause);
        }
        return ordered.values().stream().limit(MAX_QUERIES).toList();
    }

    /**
     * The dictionary aliases of one question: every query of every rule whose trigger occurs in
     * the question, in configured rule/query order, de-duplicated and capped at
     * {@value #MAX_QUERIES}.
     *
     * <p>This is the <em>only</em> list an approval payload or an audit row may quote (R3
     * Ruling 17): the entries are operator-authored dictionary text, whereas the question, its
     * whitespace-normalized form, its stopword-stripped form and its sentence forms all derive
     * from untrusted operator input and would leak it into a recorded document.
     *
     * <p>{@link #plan(String)} reuses this method, so the two views can never disagree about
     * which entries came from the dictionary.
     *
     * @return an immutable list of 0..4 distinct, trimmed, non-blank queries; empty only for a
     *         null, blank or unmatched question
     */
    public List<String> aliasQueries(String question) {
        String original = normalize(question);
        if (!plannable(original)) {
            return List.of();
        }
        Map<String, String> ordered = new LinkedHashMap<>();
        String lowered = original.toLowerCase(Locale.ROOT);
        for (WeKnoraAliasRule rule : rules) {
            if (!matches(rule, lowered)) {
                continue;
            }
            for (String query : rule.queries()) {
                add(ordered, normalize(query));
            }
        }
        return ordered.values().stream().limit(MAX_QUERIES).toList();
    }

    /** A question with at least two content characters is plannable; nothing shorter is. */
    private static boolean plannable(String normalized) {
        return !normalized.isEmpty() && key(normalized).length() >= 2;
    }

    private static boolean matches(WeKnoraAliasRule rule, String loweredQuestion) {
        for (String trigger : rule.triggers()) {
            String phrase = normalize(trigger).toLowerCase(Locale.ROOT);
            if (!phrase.isEmpty() && loweredQuestion.contains(phrase)) {
                return true;
            }
        }
        return false;
    }

    /** The question minus function words, in the original casing and token spelling. */
    private static String keywordForm(String question) {
        List<String> kept = new ArrayList<>();
        for (String token : WHITESPACE.split(question)) {
            if (!STOPWORDS.contains(bareWord(token))) {
                kept.add(token);
            }
        }
        return String.join(" ", kept);
    }

    private static List<String> sentenceForms(String question) {
        List<String> clauses = new ArrayList<>();
        for (String clause : question.split("[" + CLAUSE_SEPARATORS + "]")) {
            String trimmed = normalize(clause);
            if (trimmed.length() >= 4 && !keywordForm(trimmed).isEmpty()) {
                clauses.add(trimmed);
            }
        }
        return clauses;
    }

    /** The token with surrounding punctuation removed, for the stopword comparison only. */
    private static String bareWord(String token) {
        int start = 0;
        int end = token.length();
        while (start < end && !Character.isLetterOrDigit(token.charAt(start))) {
            start++;
        }
        while (end > start && !Character.isLetterOrDigit(token.charAt(end - 1))) {
            end--;
        }
        return token.substring(start, end).toLowerCase(Locale.ROOT);
    }

    private static void add(Map<String, String> ordered, String candidate) {
        if (candidate == null) {
            return;
        }
        String text = normalize(candidate);
        if (!text.isEmpty()) {
            ordered.putIfAbsent(key(text), text);
        }
    }

    /** The de-duplication key: case- and trailing-punctuation-insensitive, never sent. */
    private static String key(String text) {
        String lowered = text.toLowerCase(Locale.ROOT);
        int end = lowered.length();
        while (end > 0 && "?!.;,:".indexOf(lowered.charAt(end - 1)) >= 0) {
            end--;
        }
        return lowered.substring(0, end).strip();
    }

    private static String normalize(String text) {
        return text == null ? "" : WHITESPACE.matcher(text.strip()).replaceAll(" ");
    }
}
