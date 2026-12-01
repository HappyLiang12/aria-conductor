package io.aria.conductor.common.context.weknora;

/** One search against a configured, verified-KB-scoped WeKnora MCP endpoint. */
public record WeKnoraQuery(String url, String token, String text, int limit, long timeoutMillis) {

    @Override
    public String toString() {
        // The whole URL may carry credentials in userinfo, path, query, or fragment.
        return "WeKnoraQuery[url=<redacted>, token=<redacted>, text=<redacted>, limit="
                + limit + ", timeoutMillis=" + timeoutMillis + "]";
    }
}
