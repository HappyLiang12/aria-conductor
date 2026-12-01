package io.aria.conductor.common.context.weknora;

/** A ranked knowledge chunk returned by WeKnora's structured MCP result. */
public record WeKnoraHit(
        String knowledgeId,
        String knowledgeBaseId,
        String title,
        String content,
        double score,
        int chunkIndex,
        String chunkType) {
}
