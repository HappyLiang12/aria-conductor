package io.aria.conductor.mcp;

import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.autoconfigure.jdbc.DataSourceAutoConfiguration;
import org.springframework.boot.autoconfigure.orm.jpa.HibernateJpaAutoConfiguration;
import org.springframework.context.annotation.Bean;

import java.util.List;

/**
 * Test-only bootstrap: scans ONLY io.aria.conductor.mcp so the integration test
 * boots the MCP server auto-configuration without the application's full context.
 * Datasource auto-configuration is excluded because act-common pulls
 * spring-boot-starter-data-jpa onto this module's classpath; production wiring
 * (real datasource, JPA, Flyway) lives in act-app.
 */
@SpringBootApplication(exclude = {
        DataSourceAutoConfiguration.class,
        HibernateJpaAutoConfiguration.class
})
public class McpTestBootstrap {

    /**
     * The run-stream pieces the ar_render tool depends on. The slim scan does not
     * reach act-execution, so every MCP integration context would otherwise fail to
     * create the tool; production wiring supplies the real beans.
     */
    @Bean
    io.aria.conductor.execution.engine.RunStreamRegistry runStreamRegistry() {
        return new io.aria.conductor.execution.engine.RunStreamRegistry();
    }

    @Bean
    io.aria.conductor.execution.engine.ArRenderSignals arRenderSignals(
            io.aria.conductor.execution.engine.RunStreamRegistry runStreamRegistry) {
        return new io.aria.conductor.execution.engine.ArRenderSignals(runStreamRegistry);
    }

    /**
     * The qmd client the vault-aware memory/knowledge tools take. It lives in act-common, which
     * this slim scan does not reach, so the tool beans ({@code QmdToolSearch}) would otherwise
     * have no candidate and every MCP integration context would fail to create. The real client
     * is inert unless {@code aria.memory.qmd.enabled} / {@code aria.knowledge.qmd.enabled} is
     * true; these tests set neither, so no request leaves the JVM.
     */
    @Bean
    io.aria.conductor.common.context.qmd.QmdClient qmdClient() {
        return new io.aria.conductor.common.context.qmd.QmdClient();
    }

    /**
     * The verified-search client has the same slim-scan gap as qmd. Production scans act-common and
     * supplies the real component; this test context must provide it explicitly. WeKnora is disabled
     * by default in these tests, so the bean performs no network call.
     */
    @Bean
    io.aria.conductor.common.context.weknora.WeKnoraClient weKnoraClient() {
        return new io.aria.conductor.common.context.weknora.WeKnoraClient();
    }

    /**
     * The shared retriever the knowledge tool bean takes. Built disabled with blank endpoint and
     * token, an empty planner and the default alias dictionary, so every search answers a clean
     * empty result and no test opens a network call.
     */
    @Bean
    io.aria.conductor.common.context.weknora.WeKnoraRetriever weKnoraRetriever(
            io.aria.conductor.common.context.weknora.WeKnoraClient weKnoraClient,
            io.aria.conductor.common.context.weknora.WeKnoraQueryPlanner weKnoraQueryPlanner,
            io.aria.conductor.common.context.weknora.WeKnoraRetrievalProperties weKnoraProperties) {
        return new io.aria.conductor.common.context.weknora.WeKnoraRetriever(
                weKnoraClient, weKnoraQueryPlanner, weKnoraProperties);
    }

    /** The deterministic planner the retriever and the ask tool take; empty rules in tests. */
    @Bean
    io.aria.conductor.common.context.weknora.WeKnoraQueryPlanner weKnoraQueryPlanner() {
        return new io.aria.conductor.common.context.weknora.WeKnoraQueryPlanner(List.of());
    }

    /**
     * Disabled WeKnora configuration with blank ask pins: the ask tool refuses every call before
     * the gate in this context, and the default {@code Ask} block keeps approval mandatory.
     */
    @Bean
    io.aria.conductor.common.context.weknora.WeKnoraRetrievalProperties weKnoraProperties() {
        return new io.aria.conductor.common.context.weknora.WeKnoraRetrievalProperties(
                false, "", "", 5_000, 4,
                io.aria.conductor.common.context.weknora.WeKnoraRetrievalProperties
                        .DEFAULT_QUERY_ALIASES,
                io.aria.conductor.common.context.weknora.WeKnoraRetrievalProperties.Ask.defaults());
    }

    /**
     * The per-call approval gate the ask tool waits on. It lives in act-execution, which this slim
     * scan does not reach, and its real wiring needs the permission coordinator and grant ledger;
     * a stand-in keeps the context creatable. The ask tool refuses on configuration in this
     * context, so the stand-in is never asked for a decision.
     */
    @Bean
    io.aria.conductor.execution.approval.McpApprovalGate mcpApprovalGate() {
        return org.mockito.Mockito.mock(io.aria.conductor.execution.approval.McpApprovalGate.class);
    }
}
