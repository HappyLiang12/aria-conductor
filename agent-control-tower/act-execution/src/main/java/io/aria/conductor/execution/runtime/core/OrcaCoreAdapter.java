package io.aria.conductor.execution.runtime.core;

import io.aria.conductor.agent.repository.LlmProviderRepository;
import io.aria.conductor.common.AriaConstants;
import io.aria.conductor.common.model.LlmProvider;
import io.aria.conductor.common.runtime.CoreIds;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.execution.git.GitTokenSource;
import io.aria.conductor.execution.llm.LlmProperties;
import io.aria.conductor.execution.repository.ToolCallRepository;
import io.aria.conductor.execution.runtime.ControlStrategy;
import io.aria.conductor.execution.runtime.CoreAdapter;
import io.aria.conductor.execution.runtime.CoreCapabilities;
import io.aria.conductor.execution.runtime.CoreSession;
import io.aria.conductor.execution.runtime.ExecutionSpec;
import io.aria.conductor.execution.runtime.LaunchProfile;
import io.aria.conductor.execution.runtime.PreparedEnvironment;
import io.aria.conductor.execution.runtime.RuntimeHandle;
import io.aria.conductor.execution.runtime.SecretBundle;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.time.Clock;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicReference;

/**
 * The production Orca core adapter: the split orca-runtime service executes one
 * opencode session per run, while this adapter resolves the active LLM provider
 * and the per-launch GitHub credential and hands them to the runtime over HTTP.
 * Nothing here spawns a local process or reads the backend's disk as a
 * workspace.
 */
public final class OrcaCoreAdapter implements CoreAdapter {

    private static final Logger log = LoggerFactory.getLogger(OrcaCoreAdapter.class);

    public static final String CORE_ID = CoreIds.ORCA;
    public static final String ARIA_PERSISTENT_FOLDER = "aria-main";

    private static final CoreCapabilities CAPABILITIES =
            new CoreCapabilities(ControlStrategy.UNVERIFIED, true, false, true);

    private final OrcaHttpClient client;
    private final OrcaProperties properties;
    private final LlmProviderRepository llmProviders;
    private final LlmProperties llmProperties;
    private final GitTokenSource gitTokenSource;
    private final ToolCallRepository toolCallRepository;
    private final Clock clock;
    private final AtomicReference<HealthCache> healthCache = new AtomicReference<>();

    public OrcaCoreAdapter(OrcaHttpClient client, OrcaProperties properties,
            LlmProviderRepository llmProviders, LlmProperties llmProperties,
            GitTokenSource gitTokenSource, ToolCallRepository toolCallRepository) {
        this(client, properties, llmProviders, llmProperties, gitTokenSource, toolCallRepository,
                Clock.systemUTC());
    }

    public OrcaCoreAdapter(OrcaHttpClient client, OrcaProperties properties,
            LlmProviderRepository llmProviders, LlmProperties llmProperties,
            GitTokenSource gitTokenSource, ToolCallRepository toolCallRepository, Clock clock) {
        this.client = Objects.requireNonNull(client, "client");
        this.properties = properties == null ? new OrcaProperties() : properties;
        this.llmProviders = llmProviders;
        this.llmProperties = llmProperties == null ? new LlmProperties() : llmProperties;
        this.gitTokenSource = gitTokenSource;
        this.toolCallRepository = toolCallRepository;
        this.clock = clock == null ? Clock.systemUTC() : clock;
    }

    @Override
    public String coreId() {
        return CORE_ID;
    }

    @Override
    public CoreCapabilities capabilities(ExecutionMode mode) {
        Objects.requireNonNull(mode, "mode");
        return CAPABILITIES;
    }

    @Override
    public boolean serviceHealthy() {
        long now = clock.millis();
        long ttlMillis = properties.getHealthCacheTtl() == null ? 0 : properties.getHealthCacheTtl().toMillis();
        HealthCache cached = healthCache.get();
        if (cached != null && ttlMillis > 0 && now - cached.checkedAtMillis() < ttlMillis) {
            return cached.healthy();
        }
        boolean healthy;
        try {
            OrcaHttpClient.Health health = client.health();
            healthy = health != null && health.ok();
        } catch (RuntimeException e) {
            log.debug("Orca runtime health probe failed: {}", e.getMessage());
            healthy = false;
        }
        if (ttlMillis > 0) {
            healthCache.set(new HealthCache(healthy, now));
        }
        return healthy;
    }

    @Override
    public LaunchProfile launchProfile(ExecutionSpec spec, PreparedEnvironment environment,
            SecretBundle credentials) {
        Objects.requireNonNull(spec, "spec");
        String workingDirectory = environment == null ? "" : environment.workingDirectory();
        return new LaunchProfile(List.of("orca-runtime"), Map.of(), workingDirectory);
    }

    @Override
    public CoreSession open(RuntimeHandle handle, ExecutionSpec spec, SecretBundle credentials) {
        Objects.requireNonNull(handle, "handle");
        Objects.requireNonNull(spec, "spec");
        OrcaHttpClient.LlmConfig llm = resolveLlm();
        Map<String, String> env = OrcaHttpClient.gitEnv(resolveGitToken());
        String persistentFolder = persistentFolderFor(spec);
        String baseBranch = spec.settings() == null ? null
                : blankToNull(spec.settings().workspaceBaseRef());
        String sessionId = "orca-" + handle.runId();
        return new OrcaCoreSession(sessionId, handle.runId(), client, properties, llm, env,
                persistentFolder, null, baseBranch, toolCallRepository);
    }

    private String persistentFolderFor(ExecutionSpec spec) {
        if (!AriaConstants.ARIA_AGENT_ID.equals(spec.agentId())) {
            return null;
        }
        String configured = blankToNull(properties.getPersistentFolder());
        return configured == null ? ARIA_PERSISTENT_FOLDER : configured;
    }

    private OrcaHttpClient.LlmConfig resolveLlm() {
        String baseUrl = llmProperties.getBaseUrl();
        String apiKey = llmProperties.getApiKey();
        String model = llmProperties.getModel();
        if (llmProviders != null) {
            try {
                LlmProvider active = llmProviders.findByActiveTrue().orElse(null);
                if (active != null) {
                    if (active.getBaseUrl() != null && !active.getBaseUrl().isBlank()) {
                        baseUrl = active.getBaseUrl();
                    }
                    if (active.getApiKey() != null && !active.getApiKey().isBlank()) {
                        apiKey = active.getApiKey();
                    }
                    if (active.getDefaultModel() != null && !active.getDefaultModel().isBlank()) {
                        model = active.getDefaultModel();
                    }
                }
            } catch (RuntimeException e) {
                log.warn("Could not read the active LLM provider; using the configured provider: {}",
                        e.getMessage());
            }
        }
        return new OrcaHttpClient.LlmConfig(baseUrl, apiKey, model);
    }

    private String resolveGitToken() {
        if (gitTokenSource == null) {
            return null;
        }
        try {
            String token = gitTokenSource.token();
            return token == null || token.isBlank() ? null : token.trim();
        } catch (RuntimeException e) {
            log.debug("Could not resolve the git credential for an Orca launch: {}", e.getMessage());
            return null;
        }
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }

    private record HealthCache(boolean healthy, long checkedAtMillis) {
    }
}
