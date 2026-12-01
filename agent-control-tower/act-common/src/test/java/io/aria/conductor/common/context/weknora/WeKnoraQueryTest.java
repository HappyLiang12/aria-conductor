package io.aria.conductor.common.context.weknora;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class WeKnoraQueryTest {

    @Test
    void toStringRedactsTheTokenUrlSecretsAndQueryText() {
        String token = "bearer-secret";
        String queryText = "private query text";
        WeKnoraQuery query = new WeKnoraQuery(
                "https://url-user:url-password@example.com/mcp/endpoint-123"
                        + "?api_key=url-query-secret#url-fragment-secret",
                token, queryText, 7, 5_000);

        String rendered = query.toString();

        assertThat(rendered).doesNotContain(
                token, queryText, "url-user", "url-password", "api_key",
                "url-query-secret", "url-fragment-secret");
        assertThat(rendered).contains(
                "WeKnoraQuery[", "url=<redacted>", "token=<redacted>", "text=<redacted>",
                "limit=7", "timeoutMillis=5000");
    }

    @Test
    void toStringDoesNotExposeSecretsFromAnInvalidUrl() {
        String secret = "malformed-url-secret";
        WeKnoraQuery query = new WeKnoraQuery(
                "not a valid url " + secret, "bearer-secret", "private query text", 2, 1_000);

        assertThat(query.toString()).doesNotContain(secret, "bearer-secret", "private query text");
    }
}
