import { useQuery, useQueries } from '@tanstack/react-query';
import { listAgents } from '../api/agents';
import { listAdkProviders, getAdkProviderHealth } from '../api/adk';
import { openConfigure } from '../api/errorPresentation';
import { PageHeader } from '../components/layout/PageHeader';
import { SectionCard } from '../components/layout/SectionCard';
import { StateNotice } from '../components/StateNotice';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '../components/ui/card';

/**
 * The only verdicts a health cell may show. `unverified` is the absence of a
 * verdict (the probe did not answer), never a guess that the core is unwell.
 */
type HealthVerdict = 'healthy' | 'unhealthy' | 'unverified';

const HEALTH_PRESENTATION: Readonly<
  Record<HealthVerdict, { label: string; title: string; tone: 'success' | 'danger' | 'neutral' }>
> = {
  healthy: {
    label: 'Healthy',
    title: 'The health probe answered healthy.',
    tone: 'success',
  },
  unhealthy: {
    label: 'Unhealthy',
    title: 'The health probe answered unhealthy.',
    tone: 'danger',
  },
  unverified: {
    label: 'Unverified',
    title: 'The health probe did not answer, so there is no health verdict.',
    tone: 'neutral',
  },
};

const TONE_CLASS: Readonly<Record<'success' | 'danger' | 'neutral', string>> = {
  success: 'border-success bg-success-surface text-success',
  danger: 'border-destructive bg-destructive-surface text-destructive',
  neutral: 'border-border bg-muted text-muted-foreground',
};

// C badge anatomy (12/18, 4px radius, sentence case). `.type-badge` stays a
// hook only; the paint is these token utilities on the shared Badge.
const TYPE_BADGE =
  'rounded-sm border border-border px-2 py-0.5 text-xs leading-[18px] font-medium tracking-normal normal-case';

const TH_CLASS =
  'border-b border-border bg-muted/40 px-3.5 py-2.5 text-left text-xs leading-[18px] font-medium tracking-normal normal-case text-muted-foreground';
const TD_CLASS = 'border-b border-border px-3.5 py-2.5 text-sm leading-[22px] align-middle';

function HealthBadge({ verdict, title }: { verdict: HealthVerdict; title?: string }) {
  const presented = HEALTH_PRESENTATION[verdict];
  return (
    <Badge
      variant="outline"
      data-tone={presented.tone}
      title={title ?? presented.title}
      className={`status-badge status-badge-md rounded-sm! border px-2! py-0.5! text-xs! leading-[18px]! font-medium! tracking-normal! normal-case! ${TONE_CLASS[presented.tone]}`}
    >
      {presented.label}
    </Badge>
  );
}

/** A probe that has not answered yet is unknown, and unknown is never zero. */
function NotChecked() {
  return (
    <span className="text-muted-foreground" title="Health probe has not answered yet">
      —
    </span>
  );
}

/** Monospace identity (core id) that wraps instead of widening the table. */
function MonoValue({ value, title }: { value: string; title?: string }) {
  return (
    <span
      className="font-mono text-xs whitespace-nowrap text-muted-foreground"
      title={title ?? value}
    >
      {value}
    </span>
  );
}

/**
 * A4 Providers (Task 12): a read-only core/provider inventory plus the backend
 * each agent is frozen to. The page never invents an editor or runtime support;
 * configuration points at its actual location (Configure → Runtime) and a
 * failed or pending health probe is evidence absence, not an `Unhealthy` guess.
 */
export function ProvidersPage() {
  const {
    data: providers,
    isPending: providersLoading,
    error: providersError,
    refetch: refetchProviders,
  } = useQuery({
    queryKey: ['adk-providers'],
    queryFn: listAdkProviders,
  });

  const {
    data: agents,
    isPending: agentsLoading,
    error: agentsError,
    refetch: refetchAgents,
  } = useQuery({
    queryKey: ['agents'],
    queryFn: listAgents,
  });

  const healthResults = useQueries({
    queries: (providers ?? []).map((p) => ({
      queryKey: ['adk-provider-health', p.id],
      queryFn: () => getAdkProviderHealth(p.id),
    })),
  });

  // The registered inventory is the only core catalog: a stored core value that
  // is not registered (e.g. the removed `langchain`) renders as an explicit
  // unsupported state — never silently replaced by another core or a default.
  // While the catalog is unread, registration is unknown, not false.
  const inventory: 'loading' | 'error' | 'ready' =
    providers !== undefined ? 'ready' : providersError ? 'error' : 'loading';
  const registeredCores = new Set((providers ?? []).map((p) => p.id));

  return (
    <div className="mx-auto w-full max-w-[1400px] p-4 sm:p-6">
      <PageHeader
        title="Agent Providers"
        description="Read-only inventory of the agent cores this build registers and the backend each agent is frozen to. Core and execution mode are configured in Configure → Runtime."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => openConfigure('llm')}>
              LLM Providers → Configure
            </Button>
            <Button type="button" variant="outline" onClick={() => openConfigure('runtime')}>
              Open Configure → Runtime
            </Button>
          </div>
        }
      />

      {/* Provider inventory */}
      {providersLoading && (
        <StateNotice kind="loading" title="Loading providers…" message="Reading the registered core catalog." />
      )}
      {providersError && (
        <StateNotice
          kind="error"
          title="Provider catalog unavailable"
          message="The registered core list could not be read, so no provider or health verdict is shown. This is not an empty catalog."
          actionLabel="Retry"
          onAction={() => { void refetchProviders(); }}
        />
      )}
      {!providersLoading && !providersError && (providers?.length ?? 0) === 0 && (
        <StateNotice
          kind="empty"
          title="No providers registered"
          message="The backend catalog returned no cores. Provider registration is backend configuration; core and mode are applied in Configure."
        />
      )}

      {(providers?.length ?? 0) > 0 && (
        <SectionCard title="Registered Cores">
          <div
            role="region"
            aria-label="Registered cores table"
            tabIndex={0}
            className="table-wrapper overflow-x-auto rounded-md border border-border"
          >
            <table className="data-table w-full border-collapse text-sm">
              <thead>
                <tr>
                  <th className={TH_CLASS}>ID</th>
                  <th className={TH_CLASS}>Display Name</th>
                  <th className={`${TH_CLASS} hidden sm:table-cell`}>Capability</th>
                  <th className={`${TH_CLASS} hidden sm:table-cell`}>Default</th>
                  <th className={TH_CLASS}>Health</th>
                </tr>
              </thead>
              <tbody>
                {providers?.map((p, i) => {
                  const result = healthResults[i];
                  const verdict: HealthVerdict | undefined = result?.data
                    ? result.data.healthy
                      ? 'healthy'
                      : 'unhealthy'
                    : result?.isError
                      ? 'unverified'
                      : undefined;
                  return (
                    <tr key={p.id} className="hover:bg-muted/40">
                      <td className={TD_CLASS}>
                        <MonoValue value={p.id} />
                      </td>
                      <td className={`${TD_CLASS} font-semibold text-foreground`}>
                        <span className="break-words wrap-anywhere" title={p.displayName}>
                          {p.displayName}
                        </span>
                      </td>
                      <td className={`${TD_CLASS} hidden sm:table-cell`}>
                        <Badge
                          variant="outline"
                          title={p.supportsTaskExecution ? 'Supports task execution' : 'Turn-based core only'}
                          className={`type-badge ${TYPE_BADGE} border-border bg-muted text-muted-foreground`}
                        >
                          {p.supportsTaskExecution ? 'Task' : 'Turn'}
                        </Badge>
                      </td>
                      <td className={`${TD_CLASS} hidden sm:table-cell`}>
                        {p.isDefault ? (
                          <Badge
                            variant="secondary"
                            className={`type-badge ${TYPE_BADGE} border-transparent bg-secondary text-secondary-foreground`}
                          >
                            Default
                          </Badge>
                        ) : (
                          <span className="text-muted-foreground" title="Not the default core">
                            —
                          </span>
                        )}
                      </td>
                      <td className={TD_CLASS}>
                        {verdict ? <HealthBadge verdict={verdict} /> : <NotChecked />}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      {/* Per-agent backend overview */}
      <Card className="card mt-6 gap-3 rounded-lg bg-card p-0">
        <CardHeader className="px-4 pt-4">
          <h2 data-slot="card-title" className="text-sm leading-[22px] font-semibold text-card-foreground">
            Per-Agent Backends
          </h2>
          <CardDescription>
            Core and execution mode are stored per agent; a run is admitted against them and is
            never silently re-routed to another core or mode.
          </CardDescription>
        </CardHeader>
        <CardContent className="px-4 pb-4">
          {agentsLoading && (
            <StateNotice kind="loading" title="Loading agents…" message="Reading the stored agent backends." />
          )}
          {agentsError && (
            <StateNotice
              kind="error"
              title="Agent backends unavailable"
              message="The agent roster could not be read, so no stored core or mode is shown. This is not an empty roster."
              actionLabel="Retry"
              onAction={() => { void refetchAgents(); }}
            />
          )}
          {!agentsLoading && !agentsError && (agents?.length ?? 0) === 0 && (
            <StateNotice
              kind="empty"
              title="No agents registered yet"
              message="Once an agent is created, its stored core and execution mode appear here."
            />
          )}
          {(agents?.length ?? 0) > 0 && (
            <div
              role="region"
              aria-label="Per-agent backends table"
              tabIndex={0}
              className="table-wrapper overflow-x-auto rounded-md border border-border"
            >
              <table className="data-table w-full border-collapse text-sm">
                <thead>
                  <tr>
                    <th className={TH_CLASS}>Agent</th>
                    <th className={TH_CLASS}>Agent core</th>
                    <th className={TH_CLASS}>Execution mode</th>
                    <th className={TH_CLASS}>Readiness</th>
                  </tr>
                </thead>
                <tbody>
                  {agents?.map((agent) => {
                    const core = agent.adkProvider;
                    const coreRecorded = core != null && core !== '';
                    const registered = inventory === 'ready' && coreRecorded && registeredCores.has(core);
                    const unsupported = inventory === 'ready' && coreRecorded && !registeredCores.has(core);
                    const healthIndex = registered
                      ? (providers ?? []).findIndex((p) => p.id === core)
                      : -1;
                    const healthResult = healthIndex >= 0 ? healthResults[healthIndex] : undefined;
                    const verdict: HealthVerdict | undefined = healthResult?.data
                      ? healthResult.data.healthy
                        ? 'healthy'
                        : 'unhealthy'
                      : healthResult?.isError
                        ? 'unverified'
                        : undefined;
                    return (
                      <tr
                        key={agent.id}
                        className={unsupported ? 'row-active bg-primary/10' : 'hover:bg-muted/40'}
                      >
                        <td className={`${TD_CLASS} font-semibold text-foreground`}>
                          <span className="break-words wrap-anywhere" title={agent.name}>
                            {agent.name}
                          </span>
                        </td>
                        <td className={TD_CLASS}>
                          {!coreRecorded ? (
                            // Legacy record without a stored core: explicit unknown,
                            // not an invented default.
                            <span className="font-mono text-xs text-muted-foreground">Not recorded</span>
                          ) : registered ? (
                            <MonoValue value={core} />
                          ) : unsupported ? (
                            <Badge
                              variant="outline"
                              title={core}
                              className={`type-badge ${TYPE_BADGE} h-auto max-w-full border-destructive/40 bg-destructive-surface text-destructive`}
                            >
                              <span className="min-w-0 break-words whitespace-normal wrap-anywhere">
                                Unsupported core: {core}
                              </span>
                            </Badge>
                          ) : (
                            // The catalog is unread: the stored value is real, but
                            // its registration is not verified yet/ever.
                            <MonoValue
                              value={core}
                              title={
                                inventory === 'error'
                                  ? 'Provider catalog unavailable; registration not verified'
                                  : 'Reading the provider catalog; registration not verified'
                              }
                            />
                          )}
                        </td>
                        <td className={TD_CLASS}>
                          <MonoValue
                            value={agent.executionMode ?? 'Not recorded'}
                            title={agent.executionMode ?? 'No execution mode is stored for this agent'}
                          />
                        </td>
                        <td className={TD_CLASS}>
                          {!coreRecorded ? (
                            <span
                              className="text-muted-foreground"
                              title="No core is stored for this agent, so there is no probe"
                            >
                              —
                            </span>
                          ) : inventory === 'loading' ? (
                            <span className="text-muted-foreground" title="Reading the provider catalog">
                              —
                            </span>
                          ) : inventory === 'error' ? (
                            <HealthBadge
                              verdict="unverified"
                              title="The provider catalog could not be read, so registration and health are not verified."
                            />
                          ) : !registered ? (
                            // An unregistered core has no probe and no admitted mode
                            // pair to report; the state itself is the finding.
                            <span
                              className="text-muted-foreground"
                              title="The stored core is not in the registered catalog, so there is no probe"
                            >
                              —
                            </span>
                          ) : verdict ? (
                            <HealthBadge verdict={verdict} />
                          ) : (
                            <NotChecked />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default ProvidersPage;
