package io.aria.conductor.mcp.tools;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.regex.Pattern;

/**
 * The one redaction renderer of the ask surface (R3 Task 5).
 *
 * <p>A question is untrusted operator data and a WeKnora session id is an upstream handle:
 * neither may reach a log line, an audit record or an approval payload. Both surfaces render
 * them through this helper — {@link ToolAuditAspect} for the invocation log and
 * {@code AskKnowledgeTools} for the approval payload and the audit details — so the two
 * cannot drift into different, or differently leaky, shapes.
 *
 * <p>Rendering is deterministic and stable: SHA-256 hex over the UTF-8 bytes, and the
 * character length. Neither can be reversed to the text, and the length is the one property
 * an operator legitimately needs when reviewing a card. The approval card also shows
 * {@link #maskedPreview(String)}, a bounded shape of the question with every alphanumeric run
 * replaced, so the operator recognises the card without a single token of it being readable.
 */
final class ToolRedaction {

    /** The preview cap: enough of the card's shape to recognise it, nothing unbounded. */
    static final int PREVIEW_MAX_CHARS = 120;

    /** One fixed placeholder per alphanumeric run; its length says nothing about the run. */
    private static final String TOKEN_PLACEHOLDER = "***";

    private static final String TRUNCATION_MARKER = "…";

    /** Letters and digits of any script; {@code \p{L}} covers CJK, {@code \p{N}} digits. */
    private static final Pattern ALPHANUMERIC_RUN = Pattern.compile("[\\p{L}\\p{N}]+");

    private ToolRedaction() {
    }

    /** The lowercase hex SHA-256 of the text; an absent text hashes as the empty string. */
    static String sha256(String text) {
        byte[] bytes = (text == null ? "" : text).getBytes(StandardCharsets.UTF_8);
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
            StringBuilder hex = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                hex.append(Character.forDigit((b >> 4) & 0xF, 16))
                        .append(Character.forDigit(b & 0xF, 16));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }

    /** {@code [question sha256=<hex>, len=<chars>]} — never the question. */
    static String describeQuestion(String question) {
        String text = question == null ? "" : question;
        return "[question sha256=" + sha256(text) + ", len=" + text.length() + "]";
    }

    /** {@code [session sha256=<hex>]} for a supplied session; {@code [session none]} for none. */
    static String describeSession(String sessionId) {
        if (sessionId == null || sessionId.isBlank()) {
            return "[session none]";
        }
        return "[session sha256=" + sha256(sessionId) + "]";
    }

    /**
     * The bounded masked preview of a question for the operator's approval card.
     *
     * <p>Every maximal run of letters or digits — in any script, so a CJK question is masked
     * too — becomes one fixed placeholder. A token, a key, a host name or a corpus term has no
     * surviving character, while punctuation, spacing and the overall shape stay legible, which
     * is the one thing the operator needs to recognise a card. The preview is bounded by
     * {@value #PREVIEW_MAX_CHARS} characters and marked with {@code …} when it was cut.
     *
     * <p>The run length is not revealed either: one placeholder per run, not one per character.
     *
     * @return the masked preview; empty for a null or blank question
     */
    static String maskedPreview(String question) {
        String text = question == null ? "" : question.strip();
        if (text.isEmpty()) {
            return "";
        }
        String masked = ALPHANUMERIC_RUN.matcher(text).replaceAll(TOKEN_PLACEHOLDER);
        return masked.length() <= PREVIEW_MAX_CHARS
                ? masked
                : masked.substring(0, PREVIEW_MAX_CHARS) + TRUNCATION_MARKER;
    }
}
