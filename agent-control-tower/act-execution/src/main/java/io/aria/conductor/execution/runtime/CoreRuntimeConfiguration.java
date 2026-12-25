package io.aria.conductor.execution.runtime;

import io.aria.conductor.agent.repository.LlmProviderRepository;
import io.aria.conductor.common.runtime.AgentExecutionPolicy;
import io.aria.conductor.common.runtime.ExecutionMode;
import io.aria.conductor.execution.approval.PermissionCoordinator;
import io.aria.conductor.execution.approval.PermissionReplySink;
import io.aria.conductor.execution.credential.CoreCredentialService;
import io.aria.conductor.execution.git.GitTokenSource;
import io.aria.conductor.execution.llm.LlmProperties;
import io.aria.conductor.execution.repository.RunExecutionBindingRepository;
import io.aria.conductor.execution.repository.RunWorkspaceLeaseRepository;
import io.aria.conductor.execution.repository.SessionTrajectoryRepository;
import io.aria.conductor.execution.repository.ToolCallRepository;
import io.aria.conductor.execution.runtime.core.OrcaCoreAdapter;
import io.aria.conductor.execution.runtime.core.OrcaHttpClient;
import io.aria.conductor.execution.runtime.core.OrcaProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Primary;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Production wiring of the run-owned core runtime (Aria 3.0 Orca single-core).
 * The only supported production core is {@code orca}, admitted for
 * {@code HOST}, {@code SANDBOX} and {@code REMOTE} placements, all executing
 * through the split orca-runtime HTTP control plane.
 */
@Configuration(proxyBeanMethods = false)
@EnableConfigurationProperties(OrcaProperties.class)
public class CoreRuntimeConfiguration {

    private static final Logger log = LoggerFactory.getLogger(CoreRuntimeConfiguration.class);

    @Bean
    public CoreCatalog coreCatalog() {
        Map<String, Set<ExecutionMode>> modes = new LinkedHashMap<>();
        modes.put(OrcaCoreAdapter.CORE_ID, EnumSet.allOf(ExecutionMode.class));
        return new CoreCatalog(modes);
    }

    @Bean
    public AgentExecutionPolicy agentExecutionPolicy(CoreCatalog coreCatalog) {
        return new DefaultAgentExecutionPolicy(coreCatalog);
    }

    @Bean
    public RunRuntimeRegistry runRuntimeRegistry() {
        return new RunRuntimeRegistry();
    }

    /**
     * The workspace service. Its roots are provisioned here so a first boot with an
     * empty data directory succeeds; the configured value goes through
     * {@link WorkspacePaths#configuredRoot} first, so an unexpanded Windows
     * {@code %NAME%} token is expanded or refused instead of becoming a literal
     * directory (F21). The git credential and the optional workflow binding are what a
     * run scratch is checked out with (F15); with no binding bean wired, scratch
     * provisioning is unchanged.
     */
    @Bean
    public RunWorkspaceService runWorkspaceService(RunWorkspaceLeaseRepository leases,
            io.aria.conductor.execution.git.GitTokenSource gitTokenSource,
            org.springframework.beans.factory.ObjectProvider<ScratchWorkspaceProvisioner> scratchProvisioners,
            @Value("${aria.workspaces.runtime-root:./data/workspaces/runs}") String runtimeRoot,
            @Value("${aria.workspaces.result-root:./data/workspaces/results}") String resultRoot) {
        return new RunWorkspaceService(leases,
                provisionedRoot(runtimeRoot, "aria.workspaces.runtime-root"),
                provisionedRoot(resultRoot, "aria.workspaces.result-root"),
                gitTokenSource, scratchProvisioners.getIfAvailable(() -> ScratchWorkspaceProvisioner.NONE));
    }

    /**
     * The service requires existing canonical roots; provisioning them is the
     * wiring's job, so a first boot with an empty data directory succeeds. The
     * configured value goes through {@link WorkspacePaths#configuredRoot} first, so
     * an unexpanded Windows {@code %NAME%} token is expanded or refused instead of
     * becoming a literal directory (F21).
     */
    private static Path provisionedRoot(String configured, String property) {
        Path path = WorkspacePaths.configuredRoot(configured, property);
        try {
            return Files.createDirectories(path);
        } catch (IOException e) {
            throw new UncheckedIOException("Workspace root cannot be provisioned: " + path, e);
        }
    }

    @Bean
    public RunFinalizer runFinalizer(WorkspaceService workspaceService) {
        return new RunFinalizer(workspaceService, Clock.systemUTC());
    }

    /**
     * The run store's runtime-control port (Task 19, fix round 7): the operator
     * pause/resume routes persist PAUSED/RUNNING only after this port verified the
     * transition on the run-owned core session, so a pause the core never
     * confirmed can never be recorded as PAUSED.
     */
    @Bean
    public CoordinatedRunRuntimeControl runRuntimeControlPort(
            org.springframework.beans.factory.ObjectProvider<CoreExecutionService> coordinator) {
        return new CoordinatedRunRuntimeControl(coordinator);
    }

    /**
     * The run store's read-only view of the frozen bindings (Fleet Runtime
     * Governance): the dashboard run responses badge the core/mode each run was
     * dispatched with, read through this port so the run store (act-agent)
     * never depends on the execution module's binding repository.
     */
    @Bean
    public RepositoryRunBindingReader runBindingReaderPort(RunExecutionBindingRepository bindings) {
        return new RepositoryRunBindingReader(bindings);
    }

    @Bean(destroyMethod = "close")
    public OrcaHttpClient orcaHttpClient(OrcaProperties properties) {
        return new OrcaHttpClient(properties.getEndpoint(), properties.getBridgeToken(),
                properties.getRequestTimeout(), properties.getHealthTimeout());
    }

    @Bean
    public ExecutionBackendRegistry executionBackendRegistry(OrcaHttpClient orcaHttpClient,
            OrcaProperties orcaProperties) {
        List<ExecutionBackend> backends = List.of(
                new OrcaExecutionBackend(ExecutionMode.HOST, orcaHttpClient, orcaProperties),
                new OrcaExecutionBackend(ExecutionMode.SANDBOX, orcaHttpClient, orcaProperties),
                new OrcaExecutionBackend(ExecutionMode.REMOTE, orcaHttpClient, orcaProperties));
        return new ExecutionBackendRegistry(backends);
    }

    /**
     * The run coordinator. It is also the production {@link RuntimeActivity}
     * view (see {@link #runtimeActivity}), so by-type lookups of
     * {@code CoreExecutionService} see two candidate beans - this one and its
     * {@code runtimeActivity} alias, whose instance type is this class. The
     * coordinator is marked {@link Primary} so every by-type resolution
     * (including {@code ObjectProvider#getIfAvailable()} at run time, once both
     * singletons exist) deterministically returns the coordinator instead of
     * raising {@code NoUniqueBeanDefinitionException}.
     */
    @Bean
    @Primary
    public CoreExecutionService coreExecutionService(ExecutionBackendRegistry backends,
            WorkspaceService workspaceService, RunFinalizer runFinalizer,
            RunRuntimeRegistry runRuntimeRegistry, PermissionCoordinator permissions,
            CoreCredentialService coreCredentials,
            RunExecutionBindingRepository bindings, RunInputCoordinator runInputCoordinator,
            org.springframework.context.ApplicationEventPublisher eventPublisher,
            TaskDeadlineProperties taskDeadlines,
            io.aria.conductor.agent.repository.AgentRepository agentRepository,
            SessionTrajectoryRepository trajectoryRepository, CoreAdapters coreAdapters,
            io.aria.conductor.agent.repository.RunRepository runs,
            io.aria.conductor.agent.service.RunCancellationWriter runCancellations) {
        return new CoreExecutionService(backends, workspaceService, runFinalizer, runRuntimeRegistry,
                permissions, coreCredentials, bindings, runInputCoordinator,
                eventPublisher, taskDeadlines, agentRepository, trajectoryRepository, coreAdapters,
                committedStatusReader(runs), runCancellations);
    }

    /** The run row's committed status, read straight from the database (never a cached entity). */
    static RunStatusReader committedStatusReader(io.aria.conductor.agent.repository.RunRepository runs) {
        return runId -> runs.findStateById(runId)
                .map(io.aria.conductor.agent.repository.RunRepository.RunStateView::getStatus)
                .orElse(null);
    }

    /**
     * The production quiescence view is the coordinator itself: only observed
     * verified stops and live run-owned runtimes are reported.
     */
    @Bean
    public RuntimeActivity runtimeActivity(CoreExecutionService coreExecutionService) {
        return coreExecutionService;
    }

    /**
     * The permission-reply sink is the coordinator as well: it owns the run-owned
     * core sessions a decided native reply must reach. The permission coordinator
     * resolves this bean lazily, so the coordinator's own dependency on the
     * permission coordinator (to register asks) never becomes a construction
     * cycle.
     */
    @Bean
    public PermissionReplySink permissionReplySink(CoreExecutionService coreExecutionService) {
        return coreExecutionService;
    }

    @Bean
    public CoreAdapters coreAdapters(List<CoreAdapter> adapters) {
        return new CoreAdapters(adapters);
    }

    @Bean
    public OrcaCoreAdapter orcaCoreAdapter(OrcaHttpClient orcaHttpClient,
            OrcaProperties orcaProperties, LlmProviderRepository llmProviders,
            LlmProperties llmProperties, GitTokenSource gitTokenSource,
            ToolCallRepository toolCallRepository,
            io.aria.conductor.common.repository.WorkflowNodeRunRepository workflowNodeRuns,
            io.aria.conductor.execution.mcp.registry.RemoteMcpForwardingResolver remoteMcpResolver,
            io.aria.conductor.agent.repository.RunRepository runs,
            CoreCredentialService coreCredentials) {
        return new OrcaCoreAdapter(orcaHttpClient, orcaProperties, llmProviders,
                llmProperties, gitTokenSource, toolCallRepository, workflowNodeRuns,
                Clock.systemUTC(), remoteMcpResolver, runs, coreCredentials);
    }

    @Bean
    public CoreRunLauncher coreRunLauncher(AgentExecutionPolicy policy, CoreAdapters adapters,
            CoreExecutionService coreExecutionService, RunExecutionBindingRepository bindings,
            TaskDeadlineProperties deadlines) {
        CoreRunLauncher launcher = new CoreRunLauncher(policy, adapters, coreExecutionService,
                bindings, deadlines, Clock.systemUTC());
        log.info("Core run cutover wired: cores={} (Orca single-core)", adapters.coreIds());
        return launcher;
    }
}
