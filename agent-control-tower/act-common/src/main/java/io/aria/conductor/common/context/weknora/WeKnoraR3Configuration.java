package io.aria.conductor.common.context.weknora;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.io.ResourceLoader;

/**
 * Production wiring of the WeKnora R3 retrieval pieces: the operator alias dictionary,
 * the shared deterministic planner and the retriever that fans one question out into
 * several verified searches.
 *
 * <p>Deliberately unconditional. WeKnora is opt-in at call time
 * ({@code aria.knowledge.weknora.enabled} and a configured endpoint), not at startup:
 * Aria must boot with WeKnora disabled, and the context contributor, {@code query_knowledge}
 * and {@code ask_knowledge} must always be constructible. A disabled or unconfigured
 * retriever returns a clean empty/degraded result without a network call, so a missing
 * endpoint degrades at call time instead of preventing Aria from starting.
 *
 * <p>The alias loader fails safe as well: a missing or malformed dictionary yields an
 * empty rule list with one warning, and the planner falls back to the original and
 * stopword-stripped forms. Nothing here reads the token or the endpoint eagerly.
 */
@Configuration(proxyBeanMethods = false)
public class WeKnoraR3Configuration {

    /** The dictionary an operator configured, or the packaged seed it defaults to. */
    @Bean
    public WeKnoraAliasLoader weKnoraAliasLoader(WeKnoraRetrievalProperties properties,
            ResourceLoader resources) {
        return new WeKnoraAliasLoader(properties.queryAliases(), resources);
    }

    /** One planner shared by the Aria context, {@code query_knowledge} and the ask tool. */
    @Bean
    public WeKnoraQueryPlanner weKnoraQueryPlanner(WeKnoraAliasLoader weKnoraAliasLoader) {
        return new WeKnoraQueryPlanner(weKnoraAliasLoader.rules());
    }

    /** One retriever over the single verified endpoint, bounded by the configured deadline. */
    @Bean
    public WeKnoraRetriever weKnoraRetriever(WeKnoraClient weKnoraClient,
            WeKnoraQueryPlanner weKnoraQueryPlanner,
            WeKnoraRetrievalProperties properties) {
        return new WeKnoraRetriever(weKnoraClient, weKnoraQueryPlanner, properties);
    }
}
