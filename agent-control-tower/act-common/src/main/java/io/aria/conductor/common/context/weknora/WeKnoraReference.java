package io.aria.conductor.common.context.weknora;

/**
 * One verified citation from a WeKnora quick-answer response.
 *
 * <p>WeKnora returns the document title as {@code knowledge_title}; it is exposed here as
 * {@code title}. Empty strings stand in for absent optional fields, so a citation is
 * always renderable.
 */
public record WeKnoraReference(
        String knowledgeId,
        String title,
        String chunkId,
        double score,
        String excerpt) {

    public WeKnoraReference {
        title = title == null ? "" : title;
        chunkId = chunkId == null ? "" : chunkId;
        excerpt = excerpt == null ? "" : excerpt;
    }

    @Override
    public String toString() {
        // The excerpt is retrieved document content and must not be logged.
        return "WeKnoraReference[knowledgeId=" + knowledgeId + ", title=" + title
                + ", chunkId=" + chunkId + ", score=" + score + ", excerpt=<redacted>]";
    }
}
