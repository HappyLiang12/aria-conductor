package io.aria.conductor.common.context.weknora;

import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Binding for {@code aria.knowledge.weknora.*}: the verified search endpoint, the
 * operator alias dictionary and the pinned quick-answer agent.
 *
 * <p>A record on purpose: configuration is immutable, and the compact constructor applies
 * the safe defaults an operator does not have to restate — {@code queryAliases} falls back
 * to the packaged seed dictionary and a missing {@code ask} block still requires approval.
 * Task 6 owns the {@code @EnableConfigurationProperties} registration; this type is never
 * a component, so binding it does not drag WeKnora into an Aria startup.
 */
@ConfigurationProperties(prefix = "aria.knowledge.weknora")
public record WeKnoraRetrievalProperties(
        boolean enabled,
        String url,
        String token,
        long timeoutMs,
        int maxResults,
        String queryAliases,
        Ask ask) {

    /** The packaged seed dictionary, used whenever the operator leaves the path blank. */
    public static final String DEFAULT_QUERY_ALIASES = WeKnoraAliasLoader.DEFAULT_LOCATION;

    public WeKnoraRetrievalProperties {
        url = url == null ? "" : url.strip();
        token = token == null ? "" : token;
        queryAliases = queryAliases == null || queryAliases.isBlank()
                ? DEFAULT_QUERY_ALIASES
                : queryAliases.strip();
        ask = ask == null ? Ask.defaults() : ask;
    }

    /** The pinned quick-answer agent. Blank pins disable the ask tool instead of failing. */
    public record Ask(
            String agentId,
            String modelId,
            String verifiedKbId,
            long sessionTtlSeconds,
            int rateLimitPerMinute,
            boolean approvalRequired,
            long approvalTimeoutSeconds) {

        public Ask {
            agentId = agentId == null ? "" : agentId.strip();
            modelId = modelId == null ? "" : modelId.strip();
            verifiedKbId = verifiedKbId == null ? "" : verifiedKbId.strip();
        }

        /**
         * A missing {@code ask} block: no pins, so every ask call refuses; Phase 1 keeps
         * approval mandatory rather than defaulting to auto-approval.
         */
        public static Ask defaults() {
            return new Ask("", "", "", 900, 6, true, 300);
        }
    }

    @Override
    public String toString() {
        // The endpoint may carry credentials in userinfo or the query string, and the token
        // is a bearer secret: neither may reach a log line or an exception message.
        return "WeKnoraRetrievalProperties[enabled=" + enabled
                + ", url=<redacted>, token=<redacted>, timeoutMs=" + timeoutMs
                + ", maxResults=" + maxResults + ", queryAliases=" + queryAliases
                + ", ask=" + ask + "]";
    }
}
