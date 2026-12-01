package io.aria.conductor.common.context.weknora;

/**
 * One {@code ask} call against a configured, verified-KB-scoped WeKnora MCP endpoint.
 *
 * <p>{@code sessionId} is the id returned by an earlier approved call that continues the
 * same conversation; it is null on the first call. The caller never supplies a knowledge
 * base selector: the endpoint's pinned scope is the only retrieval scope.
 */
public record WeKnoraAskQuery(
        String url,
        String token,
        String question,
        String sessionId,
        long timeoutMillis) {

    @Override
    public String toString() {
        // The URL may carry credentials, and the question, session and token are all
        // operator/upstream data that must never reach a log line.
        return "WeKnoraAskQuery[url=<redacted>, token=<redacted>, question=<redacted>, "
                + "sessionId=<redacted>, timeoutMillis=" + timeoutMillis + "]";
    }
}
