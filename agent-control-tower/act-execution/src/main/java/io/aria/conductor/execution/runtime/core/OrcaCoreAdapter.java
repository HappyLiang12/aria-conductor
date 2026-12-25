package io.aria.conductor.execution.runtime.core;

import io.aria.conductor.agent.repository.LlmProviderRepository;
import io.aria.conductor.agent.repository.RunRepository;
import io.aria.conductor.common.AriaConstants;
import io.aria.conductor.common.model.LlmProvider;
import io.aria.conductor.common.model.WorkflowNodeRun;
import io.aria.conductor.common.repository.WorkflowNodeRunRepository;
import io.aria.conductor.common.runtime.CoreIds;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.execution.credential.CoreCredentialService;
import io.aria.conductor.execution.git.GitTokenSource;
import io.aria.conductor.execution.llm.LlmProperties;
import io.aria.conductor.execution.mcp.registry.RemoteMcpForwardingResolver;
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

import java.net.URI;
import java.time.Clock;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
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
    private final WorkflowNodeRunRepository workflowNodeRuns;
    private final RemoteMcpForwardingResolver remoteMcpResolver;
    private final CoreCredentialService coreCredentials;
    private final Clock clock;
    private final RunRepository runRepository;
    private final AtomicReference<HealthCache> healthCache = new AtomicReference<>();

    public OrcaCoreAdapter(OrcaHttpClient client, OrcaProperties properties,
            LlmProviderRepository llmProviders, LlmProperties llmProperties,
            GitTokenSource gitTokenSource, ToolCallRepository toolCallRepository) {
        this(client, properties, llmProviders, llmProperties, gitTokenSource, toolCallRepository,
                null, Clock.systemUTC(), null);
    }

    public OrcaCoreAdapter(OrcaHttpClient client, OrcaProperties properties,
            LlmProviderRepository llmProviders, LlmProperties llmProperties,
            GitTokenSource gitTokenSource, ToolCallRepository toolCallRepository, Clock clock) {
        this(client, properties, llmProviders, llmProperties, gitTokenSource, toolCallRepository,
                null, clock, null);
    }

    public OrcaCoreAdapter(OrcaHttpClient client, OrcaProperties properties,
            LlmProviderRepository llmProviders, LlmProperties llmProperties,
            GitTokenSource gitTokenSource, ToolCallRepository toolCallRepository,
            WorkflowNodeRunRepository workflowNodeRuns) {
        this(client, properties, llmProviders, llmProperties, gitTokenSource, toolCallRepository,
                workflowNodeRuns, Clock.systemUTC(), null);
    }

    public OrcaCoreAdapter(OrcaHttpClient client, OrcaProperties properties,
            LlmProviderRepository llmProviders, LlmProperties llmProperties,
            GitTokenSource gitTokenSource, ToolCallRepository toolCallRepository,
            WorkflowNodeRunRepository workflowNodeRuns, Clock clock) {
        this(client, properties, llmProviders, llmProperties, gitTokenSource, toolCallRepository,
                workflowNodeRuns, clock, null);
    }

    public OrcaCoreAdapter(OrcaHttpClient client, OrcaProperties properties,
            LlmProviderRepository llmProviders, LlmProperties llmProperties,
            GitTokenSource gitTokenSource, ToolCallRepository toolCallRepository,
            WorkflowNodeRunRepository workflowNodeRuns, Clock clock,
            RemoteMcpForwardingResolver remoteMcpResolver) {
        this(client, properties, llmProviders, llmProperties, gitTokenSource, toolCallRepository,
                workflowNodeRuns, clock, remoteMcpResolver, null);
    }

    public OrcaCoreAdapter(OrcaHttpClient client, OrcaProperties properties,
            LlmProviderRepository llmProviders, LlmProperties llmProperties,
            GitTokenSource gitTokenSource, ToolCallRepository toolCallRepository,
            WorkflowNodeRunRepository workflowNodeRuns, Clock clock,
            RemoteMcpForwardingResolver remoteMcpResolver, RunRepository runRepository) {
        this(client, properties, llmProviders, llmProperties, gitTokenSource, toolCallRepository,
                workflowNodeRuns, clock, remoteMcpResolver, runRepository, null);
    }

    public OrcaCoreAdapter(OrcaHttpClient client, OrcaProperties properties,
            LlmProviderRepository llmProviders, LlmProperties llmProperties,
            GitTokenSource gitTokenSource, ToolCallRepository toolCallRepository,
            WorkflowNodeRunRepository workflowNodeRuns, Clock clock,
            RemoteMcpForwardingResolver remoteMcpResolver, RunRepository runRepository,
            CoreCredentialService coreCredentials) {
        this.client = Objects.requireNonNull(client, "client");
        this.properties = properties == null ? new OrcaProperties() : properties;
        this.llmProviders = llmProviders;
        this.llmProperties = llmProperties == null ? new LlmProperties() : llmProperties;
        this.gitTokenSource = gitTokenSource;
        this.toolCallRepository = toolCallRepository;
        this.workflowNodeRuns = workflowNodeRuns;
        this.remoteMcpResolver = remoteMcpResolver;
        this.coreCredentials = coreCredentials;
        this.clock = clock == null ? Clock.systemUTC() : clock;
        this.runRepository = runRepository;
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
        Map<String, String> env = new LinkedHashMap<>(OrcaHttpClient.gitEnv(resolveGitToken()));
        String qoderToken = resolveQoderToken(spec, credentials);
        if (qoderToken != null) {
            env.put(CoreCredentialService.QODER_ENVIRONMENT_VARIABLE, qoderToken);
        }
        String persistentFolder = persistentFolderFor(spec);
        String baseBranch = spec.settings() == null ? null
                : blankToNull(spec.settings().workspaceBaseRef());
        String sessionId = "orca-" + handle.runId();
        WorkflowContext workflow = resolveWorkflowContext(handle.runId());
        List<OrcaHttpClient.RemoteMcpServerConfig> remoteMcpServers = remoteMcpResolver == null
                ? List.of() : remoteMcpResolver.resolveForRun(handle.runId(), spec.agentId());
        return new OrcaCoreSession(sessionId, handle.runId(), client, properties, llm, env,
                persistentFolder, null, baseBranch, toolCallRepository,
                resolveApiUrl(), workflow.workflowRunId(), workflow.nodeRunId(),
                remoteMcpServers, spec.orcaAgentId(), spec.orcaModelId(),
                spec.orcaEffort(), spec.worktreeSelector(), runRepository);
    }

    private WorkflowContext resolveWorkflowContext(UUID runId) {
        if (workflowNodeRuns == null || runId == null) {
            return WorkflowContext.NONE;
        }
        try {
            WorkflowNodeRun nodeRun = workflowNodeRuns.findFirstByAgentRunId(runId.toString())
                    .orElse(null);
            if (nodeRun == null) {
                return WorkflowContext.NONE;
            }
            return new WorkflowContext(blankToNull(nodeRun.getWorkflowRunId()),
                    blankToNull(nodeRun.getId()));
        } catch (RuntimeException e) {
            log.debug("Could not resolve the workflow context for run {}: {}", runId, e.getMessage());
            return WorkflowContext.NONE;
        }
    }

    /**
     * The Aria backend base URL for tools inside the runtime. Configured
     * {@code aria.orca.api-url} wins; otherwise the origin of {@code aria.orca.mcp-url}
     * is used. A blank/unparseable configuration resolves to null instead of guessing
     * a host.
     */
    private String resolveApiUrl() {
        String configured = blankToNull(properties.getApiUrl());
        if (configured != null) {
            return stripTrailingSlashes(configured);
        }
        String mcpUrl = blankToNull(properties.getMcpUrl());
        if (mcpUrl == null) {
            return null;
        }
        try {
            URI uri = URI.create(mcpUrl);
            String scheme = uri.getScheme();
            String authority = uri.getRawAuthority();
            if (scheme != null && !scheme.isBlank() && authority != null && !authority.isBlank()) {
                return stripTrailingSlashes(scheme + "://" + authority);
            }
        } catch (IllegalArgumentException e) {
            log.debug("Could not derive an API URL from mcpUrl: {}", e.getMessage());
        }
        return null;
    }

    private static String stripTrailingSlashes(String value) {
        String result = value;
        while (result.endsWith("/")) {
            result = result.substring(0, result.length() - 1);
        }
        return result;
    }

    private record WorkflowContext(String workflowRunId, String nodeRunId) {
        static final WorkflowContext NONE = new WorkflowContext(null, null);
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

    /**
     * Resolves the optional Qoder personal access token for a launch: the frozen credential
     * bundle wins, then the stored platform credential when the lookup service is wired.
     * Unconfigured launches stay interactive-login capable instead of failing open().
     */
    private String resolveQoderToken(ExecutionSpec spec, SecretBundle credentials) {
        boolean qoderAgent = "qoder".equalsIgnoreCase(blankToNull(spec.orcaAgentId()));
        Map<String, String> credentialEnv = credentials == null ? Map.of() : credentials.environment();
        boolean credentialHasPat = credentialEnv
                .containsKey(CoreCredentialService.QODER_ENVIRONMENT_VARIABLE);
        if (!qoderAgent && !credentialHasPat) {
            return null;
        }
        String fromBundle = blankToNull(
                credentialEnv.get(CoreCredentialService.QODER_ENVIRONMENT_VARIABLE));
        if (fromBundle != null) {
            return fromBundle;
        }
        if (coreCredentials == null) {
            return null;
        }
        try {
            return coreCredentials.tryResolveValue(CoreCredentialService.QODER_CORE_ID)
                    .map(OrcaCoreAdapter::blankToNull)
                    .orElse(null);
        } catch (RuntimeException e) {
            log.debug("Could not resolve the stored Qoder credential for an Orca launch: {}",
                    e.getMessage());
            return null;
        }
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }

    private record HealthCache(boolean healthy, long checkedAtMillis) {
    }
}
