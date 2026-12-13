package io.aria.conductor.execution.runtime.core;

import io.aria.conductor.common.AriaConstants;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.execution.adk.TaskExecutionException;
import io.aria.conductor.execution.adk.opencode.OpenCodeHttpClient;
import io.aria.conductor.execution.mcp.RunMcpWiring;
import io.aria.conductor.execution.runtime.ControlStrategy;
import io.aria.conductor.execution.runtime.CoreAdapter;
import io.aria.conductor.execution.runtime.CoreCapabilities;
import io.aria.conductor.execution.runtime.CoreConfigurationService;
import io.aria.conductor.execution.runtime.CoreSession;
import io.aria.conductor.execution.runtime.ExecutionSpec;
import io.aria.conductor.execution.runtime.HostFileAccessProperties;
import io.aria.conductor.execution.runtime.LaunchProfile;
import io.aria.conductor.execution.runtime.LaunchRefusal;
import io.aria.conductor.execution.runtime.PreparedEnvironment;
import io.aria.conductor.execution.runtime.sandbox.SandboxBind;
import io.aria.conductor.execution.runtime.sandbox.SandboxLifecycle;
import io.aria.conductor.execution.runtime.RuntimeHandle;
import io.aria.conductor.execution.runtime.SecretBundle;
import lombok.extern.slf4j.Slf4j;

import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;

/**
 * OpenCode core adapter (task 11): the reviewed OpenCode profile behind the
 * shared {@link CoreAdapter} port.
 *
 * <p>For this core the runtime at the run's endpoint is the OpenCode server
 * itself ({@code opencode serve --port <p> --hostname <h>}, the recorded
 * invocation), started with run-owned {@code XDG_CONFIG_HOME}/
 * {@code XDG_DATA_HOME}/{@code XDG_CACHE_HOME} roots so the operator's personal
 * provider store, plugins and configuration are never inherited.
 *
 * <p><strong>Governed profile.</strong> The run-owned configuration directory
 * receives a deny-by-default permission policy ({@link #governedConfigurationJson()}).
 * The legacy provider's default ({@code "permission": {"*": "allow"}}) is
 * exactly what must not survive into this profile: an unknown operation is
 * denied rather than auto-approved, only the classified read-only tools and the
 * governed web research tools are automatic, and every side-effecting tool --
 * file edits, shell execution, sub-agents, questions and directories outside
 * the workspace -- is refused in the core itself. Three governed policies open
 * exactly what their boundary justifies. A SANDBOX worker run
 * ({@link #SANDBOX_WORKER_CONFIGURATION_TEMPLATE}) receives its write and shell
 * tools because the run-owned container is the real boundary, and
 * {@code external_directory}, {@code task} and {@code question} stay denied. A
 * HOST run under the default {@code aria.host.files=GATED}
 * ({@link #HOST_GATED_CONFIGURATION_TEMPLATE}) keeps the read-only core but
 * offers edit/write/patch/bash and outside directories as operator asks;
 * {@code READ_ONLY} denies those asks unattended, and the opt-in
 * {@code FULL} ({@link #HOST_FULL_ACCESS_CONFIGURATION_TEMPLATE}) auto-approves
 * them because the operator accepted a full-filesystem grant. Aria stays
 * read-only in a SANDBOX placement, and a worker run still receives no platform
 * MCP ({@code RunMcpWiring} stays Aria-only). A run-bound approve-once decision
 * is delivered by the run policy and the permission coordinator (task 12) and is
 * never implemented by relaxing this file back into allow-all.
 *
 * <p>Capabilities come from the committed capability matrix
 * ({@code e2e/agent-core/fixtures/capability-matrix.json}): both recorded
 * OpenCode rows are BLOCKED -- no model run and no verified process-control
 * workflow was observed for this core -- so every value stays
 * false/{@link ControlStrategy#UNVERIFIED} instead of being assumed from the
 * fact that the peer implements an abort route. The verified pause strategy of
 * this program is backend process suspension, which the run snapshot takes from
 * the backend, not from a capability this core never demonstrated.
 *
 * <p>Session methods allocate nothing: {@link #open} creates one native session
 * on the endpoint the launch produced, and never a container or a user
 * workspace.
 */
@Slf4j
public final class OpenCodeCoreAdapter implements CoreAdapter {

    public static final String CORE_ID = "opencode";

    /** Directories of the run-owned generated configuration, under the environment's root. */
    static final String CONFIG_HOME_DIRECTORY = "config";
    static final String DATA_HOME_DIRECTORY = "data";
    static final String CACHE_HOME_DIRECTORY = "cache";

    /**
     * The governed permission policy plus the operator's model provider: the
     * filesystem stays read-only unless the placement renders
     * {@link #SANDBOX_WORKER_CONFIGURATION_TEMPLATE}, the default GATED posture
     * renders {@link #HOST_GATED_CONFIGURATION_TEMPLATE} (write tools ask), or the
     * operator opted into {@link #HOST_FULL_ACCESS_CONFIGURATION_TEMPLATE}, the two web research
     * tools are allowed, and the run serves with the provider the operator
     * activated (never opencode's own default, whose free tier refuses this
     * consumer). Deny by default, explicit read-only allowances, explicit
     * refusals for every remaining side-effecting surface. Tool names follow the
     * reviewed core's tool ids; an unknown tool is covered by the wildcard
     * refusal and can therefore never be auto-approved.
     *
     * <p>{@code webfetch} and {@code websearch} are allowed (operator decision
     * 2026-10-03): sandboxed research runs must be able to verify current facts,
     * and the sandbox already carries the LLM streaming egress, so the web tools
     * widen no egress surface that was not already materialized.
     *
     * <p>{@code aria-conductor*} is the run's sanctioned Conductor surface: the
     * wired platform-MCP tools (run dispatch, reports, kanban, knowledge, ...)
     * behind the run-scoped bearer. opencode hides permission-denied tools from
     * the model, so without this allowance the wired platform tools would be
     * invisible to the assistant (observed: an Aria sandbox run answered "the
     * Conductor tools are not available in this session" while the endpoint was
     * connected).
     *
     * <p>This blanket allowance stays (operator decision 2026-10-03): the wired
     * platform tools are already run-scoped and governed by the platform MCP
     * policy, not by the HOST file-access permission ask; routing them through
     * the native ask would hide the Conductor surface from the assistant. It only
     * matters for a platform-MCP-wired run; unwired runs have no such tools.
     *
     * <p>The first {@code %s} slot carries the platform-MCP block of a wired run;
     * the remaining slots carry the governed provider key of the resolved provider
     * (see {@link #GOVERNED_PROVIDER_KEY_PREFIX}), the model, that same key again,
     * the base URL and the model again.
     */
    private static final String GOVERNED_CONFIGURATION_TEMPLATE = """
            {
              "$schema": "https://opencode.ai/config.json",
              "permission": {
                "*": "deny",
                "read": "allow",
                "list": "allow",
                "glob": "allow",
                "grep": "allow",
                "webfetch": "allow",
                "websearch": "allow",
                "edit": "deny",
                "write": "deny",
                "patch": "deny",
                "bash": "deny",
                "task": "deny",
                "question": "deny",
                "external_directory": "deny",
                "aria-conductor*": "allow"
              }%s,
              "model": "%s/%s",
              "provider": {
                "%s": {
                  "npm": "@ai-sdk/openai-compatible",
                  "options": {
                    "apiKey": "{env:LLM_API_KEY}",
                    "baseURL": "%s"
                  },
                  "models": {
                    "%s": {
                      "attachment": true,
                      "modalities": { "input": ["text", "image"], "output": ["text"] }
                    }
                  }
                }
              }
            }
            """;

    /**
     * The governed policy of a SANDBOX worker run (a non-Aria agent): the same
     * document as {@link #GOVERNED_CONFIGURATION_TEMPLATE} except that the run's
     * own workspace tools are allowed.
     *
     * <p>The four tools that do the work -- {@code edit}, {@code write},
     * {@code patch} and {@code bash} -- must be usable, or a worker can only read
     * (observed: a live SDD DEV run refused to fabricate an implementation because
     * its session exposed no Bash/Write/Edit tool). The real boundary is the
     * run-owned container, not the workspace. {@code bash} is a shell inside that
     * container and {@code external_directory} does not path-scope it, so this
     * document is a guardrail rather than an enforcement boundary: it is uploaded
     * writable (mode 644, owned by the unprivileged {@code aria} user) into
     * {@code /home/aria/run/<runId>/config}, so the worker's shell can read the
     * injected environment -- which is what carries the launch credentials -- and
     * can rewrite the config file itself; the config file itself carries only its
     * {@code {env:...}} placeholders. The shipped default still refuses the keys it
     * lists ({@code external_directory}, {@code task}, {@code question} and the
     * {@code *} wildcard), but a worker that rewrites the file can remove those
     * refusals. What the launch keeps out of a worker's reach is the platform MCP
     * block: the launch hands a worker none at all.
     *
     * <p>Aria never renders this document, and a HOST run never renders it: only
     * a SANDBOX non-Aria worker is bounded by a run-owned container. A HOST run
     * is governed by the operator's file-access policy instead
     * ({@link #HOST_FULL_ACCESS_CONFIGURATION_TEMPLATE} when it is {@code FULL},
     * the shipped read-only document otherwise).
     */
    private static final String SANDBOX_WORKER_CONFIGURATION_TEMPLATE = """
            {
              "$schema": "https://opencode.ai/config.json",
              "permission": {
                "*": "deny",
                "read": "allow",
                "list": "allow",
                "glob": "allow",
                "grep": "allow",
                "webfetch": "allow",
                "websearch": "allow",
                "edit": "allow",
                "write": "allow",
                "patch": "allow",
                "bash": "allow",
                "task": "deny",
                "question": "deny",
                "external_directory": "deny",
                "aria-conductor*": "allow"
              }%s,
              "model": "%s/%s",
              "provider": {
                "%s": {
                  "npm": "@ai-sdk/openai-compatible",
                  "options": {
                    "apiKey": "{env:LLM_API_KEY}",
                    "baseURL": "%s"
                  },
                  "models": {
                    "%s": {
                      "attachment": true,
                      "modalities": { "input": ["text", "image"], "output": ["text"] }
                    }
                  }
                }
              }
            }
            """;

    /**
     * The governed policy of a HOST run when the operator opted into
     * {@code aria.host.files=FULL}: {@link #SANDBOX_WORKER_CONFIGURATION_TEMPLATE}'s
     * workspace tools plus {@code external_directory}, because a HOST run has no
     * run-owned container to keep the core inside its workspace. The core runs as
     * the backend user, so this is a full-filesystem grant: the operator's
     * opt-in is the boundary, and every other refusal the shipped document
     * carries ({@code *}, {@code task}, {@code question}) stays refused.
     */
    private static final String HOST_FULL_ACCESS_CONFIGURATION_TEMPLATE = """
            {
              "$schema": "https://opencode.ai/config.json",
              "permission": {
                "*": "deny",
                "read": "allow",
                "list": "allow",
                "glob": "allow",
                "grep": "allow",
                "webfetch": "allow",
                "websearch": "allow",
                "edit": "allow",
                "write": "allow",
                "patch": "allow",
                "bash": "allow",
                "task": "deny",
                "question": "deny",
                "external_directory": "allow",
                "aria-conductor*": "allow"
              }%s,
              "model": "%s/%s",
              "provider": {
                "%s": {
                  "npm": "@ai-sdk/openai-compatible",
                  "options": {
                    "apiKey": "{env:LLM_API_KEY}",
                    "baseURL": "%s"
                  },
                  "models": {
                    "%s": {
                      "attachment": true,
                      "modalities": { "input": ["text", "image"], "output": ["text"] }
                    }
                  }
                }
              }
            }
            """;

    /**
     * The governed policy of a HOST run under {@code aria.host.files=GATED}: the
     * workspace write tools are offered as operator asks rather than hidden or
     * granted. opencode raises its native permission request for each edit,
     * write, patch, shell command and directory boundary outside the workspace;
     * the run-owned permission coordinator surfaces it and the run waits for the
     * operator. No container bounds the core, so nothing is allowed silently.
     */
    private static final String HOST_GATED_CONFIGURATION_TEMPLATE = """
            {
              "$schema": "https://opencode.ai/config.json",
              "permission": {
                "*": "deny",
                "read": "allow",
                "list": "allow",
                "glob": "allow",
                "grep": "allow",
                "webfetch": "allow",
                "websearch": "allow",
                "edit": "ask",
                "write": "ask",
                "patch": "ask",
                "bash": "ask",
                "task": "deny",
                "question": "deny",
                "external_directory": "ask",
                "aria-conductor*": "allow"
              }%s,
              "model": "%s/%s",
              "provider": {
                "%s": {
                  "npm": "@ai-sdk/openai-compatible",
                  "options": {
                    "apiKey": "{env:LLM_API_KEY}",
                    "baseURL": "%s"
                  },
                  "models": {
                    "%s": {
                      "attachment": true,
                      "modalities": { "input": ["text", "image"], "output": ["text"] }
                    }
                  }
                }
              }
            }
            """;

    private static final CoreCapabilities UNVERIFIED =
            new CoreCapabilities(ControlStrategy.UNVERIFIED, false, false, false);

    /**
     * The prefix of the provider document key of every governed launch: a governed
     * configuration never uses a provider id that opencode bundles as its key.
     *
     * <p>opencode serves a provider whose document key equals one of its own
     * bundled provider ids from <em>its</em> model catalog and ignores the
     * {@code "models"} entry this document declares, so the run's first prompt
     * dies. Observed against the pinned opencode 1.18.15, launched the way
     * {@code OwnedProcessController} + this adapter launch it, against a local
     * OpenAI-compatible stub (no real credential involved): the document keyed
     * {@code deepseek} with the model {@code deepseek-v4-flash} failed with
     * {@code ProviderModelNotFoundError: Model not found: deepseek/deepseek-v4-flash.}
     * {@code Did you mean: deepseek-flash, deepseek-v4-pro?} -- the HTTP caller only
     * sees {@code 500 {"name":"UnknownError","ref":"err_..."}} -- while the same
     * document under the non-colliding key {@code aria-deepseek} completed that turn
     * with {@code providerID=aria-deepseek}. The collision is not exotic input: the
     * key comes from the operator's provider <em>name</em>, and a stock install
     * auto-creates and activates {@code DeepSeek}, {@code OpenAI} and
     * {@code Anthropic} (see {@code AriaDefaultAgentInitializer#inferProviderName}),
     * all of which sanitize to bundled ids.
     *
     * <p>Always-prefix rather than collide-against-a-list: this block always declares
     * {@code "npm": "@ai-sdk/openai-compatible"} with the operator's own
     * {@code baseURL} and {@code {env:LLM_API_KEY}}, so the bundled definition is
     * never what the run should serve with, and a hand-maintained list of bundled
     * ids drifts with every opencode release.
     */
    private static final String GOVERNED_PROVIDER_KEY_PREFIX = "aria-";

    /** Budget for polling the launched server's health before a session opens. */
    static final Duration SERVE_READY_BUDGET = Duration.ofSeconds(90);
    /** Poll interval of the serve readiness wait. */
    static final Duration SERVE_READY_POLL = Duration.ofMillis(500);

    private final OpenCodeProfile profile;
    private final RunMcpWiring runMcp;
    private final ModelProviderResolver modelProviders;
    private final Duration serveReadyBudget;
    private final Duration serveReadyPoll;
    /** The operator's HOST file-access policy; only a HOST placement consults it. */
    private final HostFileAccessProperties hostFiles;

    public OpenCodeCoreAdapter(OpenCodeProfile profile, RunMcpWiring runMcp) {
        this(profile, runMcp, ModelProviderResolver.fallback(), SERVE_READY_BUDGET, SERVE_READY_POLL,
                new HostFileAccessProperties());
    }

    /** A launch under the operator's HOST file-access policy (aria.host.files). */
    public OpenCodeCoreAdapter(OpenCodeProfile profile, RunMcpWiring runMcp,
            HostFileAccessProperties hostFiles) {
        this(profile, runMcp, ModelProviderResolver.fallback(), SERVE_READY_BUDGET, SERVE_READY_POLL,
                hostFiles);
    }

    /** A launch against an explicit provider resolution (production reads the operator's row). */
    public OpenCodeCoreAdapter(OpenCodeProfile profile, RunMcpWiring runMcp,
            ModelProviderResolver modelProviders) {
        this(profile, runMcp, modelProviders, SERVE_READY_BUDGET, SERVE_READY_POLL,
                new HostFileAccessProperties());
    }

    /** Production wiring: the resolved provider and the operator's HOST file-access policy. */
    public OpenCodeCoreAdapter(OpenCodeProfile profile, RunMcpWiring runMcp,
            ModelProviderResolver modelProviders, HostFileAccessProperties hostFiles) {
        this(profile, runMcp, modelProviders, SERVE_READY_BUDGET, SERVE_READY_POLL, hostFiles);
    }

    OpenCodeCoreAdapter(OpenCodeProfile profile, RunMcpWiring runMcp,
            Duration serveReadyBudget, Duration serveReadyPoll) {
        this(profile, runMcp, ModelProviderResolver.fallback(), serveReadyBudget, serveReadyPoll,
                new HostFileAccessProperties());
    }

    OpenCodeCoreAdapter(OpenCodeProfile profile, RunMcpWiring runMcp, ModelProviderResolver modelProviders,
            Duration serveReadyBudget, Duration serveReadyPoll) {
        this(profile, runMcp, modelProviders, serveReadyBudget, serveReadyPoll,
                new HostFileAccessProperties());
    }

    OpenCodeCoreAdapter(OpenCodeProfile profile, RunMcpWiring runMcp, ModelProviderResolver modelProviders,
            Duration serveReadyBudget, Duration serveReadyPoll, HostFileAccessProperties hostFiles) {
        this.profile = Objects.requireNonNull(profile, "profile");
        this.runMcp = Objects.requireNonNull(runMcp, "runMcp");
        this.modelProviders = Objects.requireNonNull(modelProviders, "modelProviders");
        this.serveReadyBudget = Objects.requireNonNull(serveReadyBudget, "serveReadyBudget");
        this.serveReadyPoll = Objects.requireNonNull(serveReadyPoll, "serveReadyPoll");
        this.hostFiles = Objects.requireNonNull(hostFiles, "hostFiles");
    }

    /**
     * The model provider a governed launch points opencode at: the operator's
     * active provider, resolved per launch so activating one takes effect on the
     * next run. The run's own model pin stays a session-level record -- the
     * provider block is what actually serves.
     */
    @FunctionalInterface
    public interface ModelProviderResolver {

        ModelProvider resolve();

        /** The documented deepseek fallback used when no provider is configured. */
        static ModelProviderResolver fallback() {
            return ModelProvider::deepseekFallback;
        }
    }

    /**
     * The openai-compatible provider the governed configuration serves with.
     *
     * <p>The provider id, base URL and model are interpolated into the governed
     * JSON document, so each is validated here and a value that could break the
     * document refuses the launch instead of being written.
     *
     * @param providerId the operator's provider id, which the document renders under
     *                   the prefixed key of {@link #GOVERNED_PROVIDER_KEY_PREFIX}
     * @param model      the served model id, never carrying a {@code /} (the
     *                   document's {@code model} member is {@code key/model})
     * @param baseUrl    the openai-compatible endpoint
     * @param apiKey     the provider's stored credential; {@code null} when the row
     *                   carries none, so the launch keeps the reviewed static
     *                   {@code LLM_API_KEY} environment. It is injected into the
     *                   launch environment, never rendered into the governed file.
     */
    public record ModelProvider(String providerId, String model, String baseUrl, String apiKey) {

        public ModelProvider {
            providerId = requireJsonMember(providerId, "providerId");
            if (!providerId.matches("[a-z0-9][a-z0-9-]*")) {
                throw new IllegalArgumentException(
                        "The model provider id must be a lowercase [a-z0-9-] token, got: " + providerId);
            }
            model = requireJsonMember(model, "model");
            if (model.contains("/")) {
                throw new IllegalArgumentException(
                        "The model id must not carry a '/', got: " + model);
            }
            baseUrl = requireJsonMember(baseUrl, "baseUrl");
            if (!baseUrl.startsWith("http://") && !baseUrl.startsWith("https://")) {
                throw new IllegalArgumentException(
                        "The model provider base URL must be http(s), got: " + baseUrl);
            }
            apiKey = apiKey == null || apiKey.isBlank() ? null : apiKey;
        }

        /** A provider without a stored key: the launch keeps the static environment. */
        public ModelProvider(String providerId, String model, String baseUrl) {
            this(providerId, model, baseUrl, null);
        }

        /**
         * The documented fallback: what the platform has always generated when no
         * provider row is active. The served model may not exist on that endpoint;
         * an active operator provider is the supported configuration. Only its
         * governed document key differs from the historic one: it renders as
         * {@code aria-deepseek} for the same reason every other provider does.
         */
        public static ModelProvider deepseekFallback() {
            return new ModelProvider("deepseek", "deepseek-chat", "https://api.deepseek.com/v1");
        }

        private static String requireJsonMember(String value, String name) {
            if (value == null || value.isBlank()) {
                throw new IllegalArgumentException("The model provider requires a " + name);
            }
            for (char c : value.toCharArray()) {
                if (c == '"' || c == '\\' || c < 0x20) {
                    throw new IllegalArgumentException(
                            "The model provider " + name + " must not carry quotes, backslashes or control"
                                    + " characters, got: " + value);
                }
            }
            return value;
        }
    }

    /**
     * The reviewed OpenCode profile: the pinned server invocation and the
     * reviewed base environment. The run-owned XDG roots, the served endpoint
     * and the governed configuration are derived per run; every other value is
     * reviewed input.
     *
     * @param executable      the pinned OpenCode server executable
     * @param entryArguments  arguments the executable needs before {@code serve}
     *                        (empty for the real binary; a launcher script keeps
     *                        its own entry arguments here)
     * @param environment     the reviewed base environment of the server process
     * @param coreVersion     the reviewed pinned core version
     * @param model           the reviewed model pin (the requested model)
     */
    public record OpenCodeProfile(String executable, List<String> entryArguments,
            Map<String, String> environment, String coreVersion, String model) {

        public OpenCodeProfile {
            executable = requireText(executable, "executable");
            entryArguments = List.copyOf(Objects.requireNonNull(entryArguments, "entryArguments"));
            environment = Map.copyOf(Objects.requireNonNull(environment, "environment"));
            coreVersion = requireText(coreVersion, "coreVersion");
            model = requireText(model, "model");
        }

        private static String requireText(String value, String name) {
            if (value == null || value.isBlank()) {
                throw new IllegalArgumentException("The reviewed OpenCode profile requires a " + name);
            }
            return value;
        }
    }

    @Override
    public String coreId() {
        return CORE_ID;
    }

    /**
     * The reviewed model pin of every run of this adapter. It is a session-level
     * record: the governed prompt carries no model member, and the served model is
     * the one the resolved {@link ModelProvider} names.
     */
    public String model() {
        return profile.model();
    }

    /** The reviewed pinned core version this profile was reviewed against. */
    public String coreVersion() {
        return profile.coreVersion();
    }

    @Override
    public CoreCapabilities capabilities(ExecutionMode mode) {
        Objects.requireNonNull(mode, "mode");
        return UNVERIFIED;
    }

    /**
     * Builds the server launch profile of one run: the recorded {@code serve}
     * invocation on the allocated endpoint, run-owned XDG roots, the reviewed
     * base environment and the run's credential environment. The governed
     * configuration is written into the run-owned configuration directory --
     * never into the user workspace and never over an operator's own file.
     */
    @Override
    public LaunchProfile launchProfile(ExecutionSpec spec, PreparedEnvironment environment,
            SecretBundle credentials) {
        Objects.requireNonNull(spec, "spec");
        Objects.requireNonNull(environment, "environment");
        Objects.requireNonNull(credentials, "credentials");
        requireCore(spec);
        requireMatchingEnvironment(spec, environment);
        // The merge below copies this environment into the launch verbatim. A
        // directly constructed profile never passed the merge-time guard in
        // CoreRuntimeConfiguration, so the guard runs here, before the copy: an
        // operator value under HOME/TMP/XDG must be refused, not written over the
        // launcher's own.
        CoreConfigurationService.requireNoLauncherOwnedVariables(profile.environment(),
                "the reviewed OpenCode profile environment (opencode.sandbox-env)");
        URI endpoint = requireEndpoint(environment);

        Path configurationRoot = Path.of(environment.configurationDirectory()).toAbsolutePath().normalize();
        Path configHome = createDirectory(configurationRoot.resolve(CONFIG_HOME_DIRECTORY));
        Path dataHome = createDirectory(configurationRoot.resolve(DATA_HOME_DIRECTORY));
        Path cacheHome = createDirectory(configurationRoot.resolve(CACHE_HOME_DIRECTORY));
        Optional<RunMcpWiring.Endpoint> workerMcp = runMcp.forRun(spec, environment);
        // The ruled worker policy: only a SANDBOX placement is bounded by a container the
        // run owns, so only there does a non-Aria agent receive the write and shell tools.
        // Aria stays read-only in a SANDBOX placement, and a HOST placement only receives
        // the workspace tools when the operator opts into aria.host.files=FULL.
        boolean sandboxPlacement = SandboxBind.isSandboxProxy(environment);
        boolean sandboxWorker = sandboxPlacement && !AriaConstants.ARIA_AGENT_ID.equals(spec.agentId());
        boolean hostFullAccess = !sandboxPlacement && hostFiles.fullAccess();
        boolean hostGated = !sandboxPlacement && hostFiles.gated();
        // Resolved once per launch: the governed document and the launch environment
        // must serve the same provider, and activating a row takes effect next run.
        ModelProvider provider = modelProviders.resolve();
        writeGovernedConfiguration(configurationRoot, provider, workerMcp, sandboxWorker, hostFullAccess,
                hostGated);
        // A sandbox working directory is already absolute IN THE SANDBOX (e.g.
        // /workspace) and must not be host-absolutized: on Windows that turns it into
        // C:workspace, which the launch manifest rightly refuses.
        // A sandbox working directory is a SANDBOX path (e.g. /workspace): it is used
        // verbatim, never converted through the host filesystem (a Windows Path turns it
        // into workspace, which the launch manifest refuses). A host working directory
        // is host-absolutized as before.
        String workingDirectory = SandboxBind.isSandboxProxy(environment)
                ? environment.workingDirectory()
                : Path.of(environment.workingDirectory()).toAbsolutePath().normalize().toString();

        List<String> argv = new ArrayList<>();
        argv.add(profile.executable());
        argv.addAll(profile.entryArguments());
        argv.add("serve");
        argv.add("--port");
        // SANDBOX: the endpoint is the server's proxy URL for the in-sandbox port, so
        // the server listens on the sandbox's own loopback at the inner port the proxy
        // forwards to (the coordinator dials the proxy URL as the session endpoint).
        // HOST: the endpoint IS the server's listen address.
        argv.add(String.valueOf(SandboxBind.isSandboxProxy(environment)
                ? SandboxBind.innerPort(endpoint)
                : endpoint.getPort()));
        argv.add("--hostname");
        argv.add(SandboxBind.isSandboxProxy(environment)
                ? SandboxBind.loopbackHost()
                : endpoint.getHost());

        Map<String, String> serverEnvironment = new LinkedHashMap<>(profile.environment());
        // The values this launch injects as secrets. The log reads them from this
        // very profile, so its masking input cannot drift from the child's env.
        Set<String> secretValues = new LinkedHashSet<>(credentials.environment().values());
        // The profile environment is the operator's opencode.sandbox-env in
        // production (CoreRuntimeConfiguration hands over exactly that map), and a
        // production run carries credentialRef=null: those values are the run's
        // provider credentials, so they are declared secret whatever their names
        // look like -- the value rule masks them, not only the name rule.
        profile.environment().forEach((name, value) -> {
            if (value != null && !value.isBlank()) {
                secretValues.add(value);
            }
        });
        // SANDBOX: the run-owned XDG roots must be SANDBOX paths. The governed
        // configuration is uploaded into the sandbox's run control directory
        // (<controlRoot>/<runId>/config, the same tree the launch manifest lives
        // in), so the roots reference that tree; a host path (e.g. D:\... on
        // Windows) is not an absolute path on Linux — opencode resolves it
        // relative to its cwd and silently loses the governed permission policy.
        // HOST: the roots are the run-owned host directories created above.
        if (SandboxBind.isSandboxProxy(environment)) {
            String controlRoot = SandboxLifecycle.DEFAULT_CONTROL_ROOT + "/" + spec.runId();
            serverEnvironment.put("XDG_CONFIG_HOME", controlRoot + "/" + CONFIG_HOME_DIRECTORY);
            serverEnvironment.put("XDG_DATA_HOME", controlRoot + "/" + DATA_HOME_DIRECTORY);
            serverEnvironment.put("XDG_CACHE_HOME", controlRoot + "/" + CACHE_HOME_DIRECTORY);
        } else {
            serverEnvironment.put("XDG_CONFIG_HOME", configHome.toString());
            serverEnvironment.put("XDG_DATA_HOME", dataHome.toString());
            serverEnvironment.put("XDG_CACHE_HOME", cacheHome.toString());
        }
        if (workerMcp.isPresent()) {
            // The run context the platform MCP endpoint identifies this launch by: the
            // plain X-Aria-Run-Id header written into the governed configuration. No
            // credential is injected (Phase 1: the run id is identity, the unified
            // approval policy is authorization).
        }
        // The credential bundle is the last writer, exactly as the controlled
        // launch configuration does it; the bundle itself is validated there
        // (task 5) before it reaches this adapter.
        serverEnvironment.putAll(credentials.environment());
        // The activated provider's stored key is the run's LLM credential. It wins
        // over the reviewed static environment (activating a provider must take
        // effect on the next run) and is declared secret, so the run log masks it.
        // A blank stored key leaves the static LLM_API_KEY in place.
        if (provider.apiKey() != null) {
            serverEnvironment.put("LLM_API_KEY", provider.apiKey());
            secretValues.add(provider.apiKey());
        }
        return new LaunchProfile(argv, serverEnvironment, workingDirectory.toString(), null,
                secretValues);
    }

    /**
     * Opens the session on the endpoint the launch produced: one native session,
     * created with single-shot semantics so a lost response cannot leave a
     * second native session behind.
     */
    @Override
    public CoreSession open(RuntimeHandle handle, ExecutionSpec spec, SecretBundle credentials) {
        return open(handle, spec, credentials, LaunchRefusal.NONE);
    }

    /**
     * The same open on a placement whose launcher may already have refused: the
     * readiness wait below consults {@code launchRefusal} on the polls it already
     * performs, so a launch the image provably refused before spawning ends the
     * wait with the image's own sentence instead of with this adapter's timeout.
     */
    @Override
    public CoreSession open(RuntimeHandle handle, ExecutionSpec spec, SecretBundle credentials,
            LaunchRefusal launchRefusal) {
        Objects.requireNonNull(handle, "handle");
        Objects.requireNonNull(spec, "spec");
        Objects.requireNonNull(credentials, "credentials");
        Objects.requireNonNull(launchRefusal, "launchRefusal");
        requireCore(spec);
        if (!spec.runId().equals(handle.runId())) {
            throw new IllegalArgumentException("The runtime handle belongs to run " + handle.runId()
                    + ", not the execution spec's run " + spec.runId());
        }
        OpenCodeHttpClient client = new OpenCodeHttpClient(handle.endpoint().toString());
        try {
            // The launch and the session open are separate hops, and the freshly
            // started server needs warm-up before it answers: in SANDBOX mode the
            // execd proxy returns 502 until `serve` listens, and in HOST mode the
            // spawned process takes a moment to bind. openSession never retries a
            // non-2xx (a retried creation could leave a second native session
            // behind), so the open is gated on the health endpoint instead.
            awaitServeReady(client, spec, launchRefusal);
            String sessionId = client.openSession(spec.runId().toString());
            return new OpenCodeCoreSession(spec, client, sessionId, profile.model());
        } catch (RuntimeException e) {
            client.close();
            throw e;
        }
    }

    /**
     * Polls the launched server's {@code GET /global/health} until healthy or the
     * wall-clock budget elapses. Budget is enforced on the wall clock because each
     * probe may itself block for the client's HTTP timeout (mirrors the legacy
     * provider's {@code waitForHealth}). The wait is also bounded by the run's
     * frozen deadline, so a launch that starts near expiry cannot sit out the
     * full budget past the point the run must end.
     *
     * <p>A health probe answers 502 for two very different cores: one that is still
     * starting and one that will never answer because the image refused its launch
     * before spawning it. The launcher already said which of the two it is, so the
     * wait asks {@code launchRefusal} on every poll it makes and stops on a proven
     * refusal with the launcher's own reason. A refusal that is not proven changes
     * nothing: the wait runs its budget and today's timeout stands.
     */
    private void awaitServeReady(OpenCodeHttpClient client, ExecutionSpec spec, LaunchRefusal refusal) {
        long budgetNanos = serveReadyBudget.toNanos();
        if (spec.deadline() != null) {
            long runBudgetNanos = Math.max(0L,
                    Duration.between(Instant.now(), spec.deadline()).toNanos());
            budgetNanos = Math.min(budgetNanos, runBudgetNanos);
        }
        long budgetMillis = budgetNanos / 1_000_000;
        long waitStartedNanos = System.nanoTime();
        long deadlineNanos = waitStartedNanos + budgetNanos;
        while (System.nanoTime() < deadlineNanos) {
            if (client.isHealthy()) {
                return;
            }
            String refused = refusal.reason();
            if (refused != null) {
                throw refusedBeforeSpawning(spec, waitStartedNanos, refused);
            }
            long remainingMillis = (deadlineNanos - System.nanoTime()) / 1_000_000;
            if (remainingMillis <= 0) {
                break;
            }
            try {
                Thread.sleep(Math.min(serveReadyPoll.toMillis(), remainingMillis));
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                break;
            }
        }
        // The budget ran out, or the wait was interrupted. One last look at the verdict:
        // a refusal that landed during the final sleep still explains this run far better
        // than its timeout does, and an unproven verdict costs this path nothing at all.
        String refusedAtDeadline = refusal.reason();
        if (refusedAtDeadline != null) {
            throw refusedBeforeSpawning(spec, waitStartedNanos, refusedAtDeadline);
        }
        throw new TaskExecutionException(TaskExecutionException.Cause.SANDBOX_UNAVAILABLE,
                "opencode serve did not become ready within " + budgetMillis
                        + "ms for run " + spec.runId());
    }

    /**
     * The end of a readiness wait the image had already decided: this core is not slow,
     * it was never started, and the launcher said why in its own sentence. The reason is
     * carried verbatim because the run's persisted error is what an operator acts on —
     * a timeout describes a symptom, the launcher's fault describes a fixable cause.
     *
     * <p>The elapsed time is logged at INFO: without it, nobody reading the log can tell
     * a verdict the transport delivered late from a verdict nobody looked at again.
     */
    private TaskExecutionException refusedBeforeSpawning(ExecutionSpec spec, long waitStartedNanos, String reason) {
        long waitedMillis = Math.max(0L, (System.nanoTime() - waitStartedNanos) / 1_000_000);
        log.info("Readiness wait for run {} ended after {} ms on the launcher's pre-spawn refusal: {}",
                spec.runId(), waitedMillis, reason);
        return new TaskExecutionException(TaskExecutionException.Cause.SANDBOX_UNAVAILABLE,
                "The image launcher refused the launch of run " + spec.runId()
                        + " before it spawned anything, so opencode serve can never become ready: " + reason);
    }

    /** The governed configuration file of one run. */
    public static Path governedConfigurationFile(PreparedEnvironment environment) {
        return Path.of(environment.configurationDirectory()).toAbsolutePath().normalize()
                .resolve(CONFIG_HOME_DIRECTORY)
                .resolve("opencode")
                .resolve("opencode.json");
    }

    /** The governed configuration a launch pointing at {@code provider} writes. */
    public static String governedConfigurationJson(ModelProvider provider) {
        Objects.requireNonNull(provider, "provider");
        return governedConfiguration(provider, "", false, false, false);
    }

    /** The governed configuration of the documented fallback provider. */
    public static String governedConfigurationJson() {
        return governedConfigurationJson(ModelProvider.deepseekFallback());
    }

    private static String governedConfiguration(ModelProvider provider, String mcpBlock, boolean sandboxWorker,
            boolean hostFull, boolean hostGated) {
        String providerKey = governedProviderKey(provider.providerId());
        String template = sandboxWorker
                ? SANDBOX_WORKER_CONFIGURATION_TEMPLATE
                : hostFull ? HOST_FULL_ACCESS_CONFIGURATION_TEMPLATE
                : hostGated ? HOST_GATED_CONFIGURATION_TEMPLATE
                : GOVERNED_CONFIGURATION_TEMPLATE;
        return template.formatted(mcpBlock,
                providerKey, provider.model(),
                providerKey, provider.baseUrl(), provider.model());
    }

    /**
     * The document key of a resolved provider: its id prefixed with
     * {@link #GOVERNED_PROVIDER_KEY_PREFIX}, which is never applied twice. This is
     * the single place the governed document is rendered, so no document can carry a
     * key opencode bundles.
     */
    private static String governedProviderKey(String providerId) {
        return providerId.startsWith(GOVERNED_PROVIDER_KEY_PREFIX)
                ? providerId
                : GOVERNED_PROVIDER_KEY_PREFIX + providerId;
    }

    private void writeGovernedConfiguration(Path configurationRoot, ModelProvider provider,
            Optional<RunMcpWiring.Endpoint> workerMcp, boolean sandboxWorker, boolean hostFullAccess,
            boolean hostGated) {
        Path target = configurationRoot.resolve(CONFIG_HOME_DIRECTORY).resolve("opencode").resolve("opencode.json");
        String document = workerMcp
                .map(endpoint -> governedConfiguration(provider, platformMcpBlock(endpoint), sandboxWorker,
                        hostFullAccess, hostGated))
                .orElseGet(() -> governedConfiguration(provider, "", sandboxWorker, hostFullAccess, hostGated));
        try {
            Files.createDirectories(target.getParent());
            Files.writeString(target, document, StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new IllegalStateException("Unable to write the governed OpenCode configuration " + target
                    + ": " + e.getMessage(), e);
        }
    }

    /**
     * The {@code mcp.aria-conductor} block of a wired run: the same remote
     * endpoint shape the legacy provider generated, always carrying the plain
     * run-context header {@code X-Aria-Run-Id} (no credential).
     */
    private static String platformMcpBlock(RunMcpWiring.Endpoint endpoint) {
        // The opencode 1.18 remote-MCP shape: extra headers are a dedicated
        // headers map (a top-level key is not part of the schema).
        return """
                ,
                  "mcp": {
                    "aria-conductor": {
                      "type": "remote",
                      "url": "%s",
                      "enabled": true,
                      "headers": {
                        "X-Aria-Run-Id": "%s"
                      }
                    }
                  }""".formatted(endpoint.url(), endpoint.runId());
    }

    private static Path createDirectory(Path directory) {
        try {
            return Files.createDirectories(directory);
        } catch (IOException e) {
            throw new IllegalStateException("Unable to prepare the run-owned directory " + directory
                    + ": " + e.getMessage(), e);
        }
    }

    private void requireCore(ExecutionSpec spec) {
        if (!CORE_ID.equals(spec.coreId())) {
            throw new IllegalArgumentException("The OpenCode adapter does not serve core " + spec.coreId());
        }
    }

    private static void requireMatchingEnvironment(ExecutionSpec spec, PreparedEnvironment environment) {
        if (environment.runId() == null || !spec.runId().equals(environment.runId())) {
            throw new IllegalArgumentException("The prepared environment belongs to run " + environment.runId()
                    + ", not the execution spec's run " + spec.runId());
        }
        if (spec.mode() != environment.mode()) {
            throw new IllegalArgumentException("The prepared environment is " + environment.mode()
                    + " but the execution spec asks for " + spec.mode());
        }
    }

    /**
     * The endpoint the launch binds or dials must carry an explicit port. A HOST
     * placement binds to a loopback host; a SANDBOX placement dials the
     * OpenSandbox proxy URL, whose host is whatever the server advertises
     * ({@code host.docker.internal}, a container DNS name, a bridge IP), so only
     * the port is enforced there.
     */
    private static URI requireEndpoint(PreparedEnvironment environment) {
        URI endpoint = Objects.requireNonNull(environment.endpoint(),
                "The OpenCode launch requires the prepared protocol endpoint");
        if (endpoint.getPort() < 1) {
            throw new IllegalStateException("The OpenCode endpoint must carry a valid port, got: " + endpoint);
        }
        if (SandboxBind.isSandboxProxy(environment)) {
            String sandboxHost = endpoint.getHost();
            if (sandboxHost == null || sandboxHost.isBlank()) {
                throw new IllegalStateException("The OpenCode sandbox endpoint must name a host, got: " + endpoint);
            }
            return endpoint;
        }
        String host = endpoint.getHost();
        boolean loopback = "127.0.0.1".equals(host) || "::1".equals(host) || "localhost".equalsIgnoreCase(host);
        if (!loopback) {
            throw new IllegalStateException("The OpenCode endpoint must be a loopback host:port, got: " + endpoint);
        }
        return endpoint;
    }
}
