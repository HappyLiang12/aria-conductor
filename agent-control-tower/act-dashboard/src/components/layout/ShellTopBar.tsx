import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueries, useQuery } from '@tanstack/react-query';
import { ChevronDown, Moon, Sun } from 'lucide-react';
import { getSummary } from '../../api/dashboard';
import { getAdkProviderHealth, listAdkProviders } from '../../api/adk';
import { listAgents } from '../../api/agents';
import type { AdkProviderInfo, DashboardSummary } from '../../types';
import { queryPhase, type QueryPhase } from '../../utils/queryState';
import { formatClock } from '../../utils/formatTime';
import { runtimeLabel as formatRuntime } from '../../utils/runtimeLabel';
import { effectiveRuntimeOf } from '../../utils/runtimeComposition';
import { NotificationBell } from '../NotificationBell';
import { useWebSocketContext } from '../Layout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SidebarTrigger } from '@/components/ui/sidebar';

function formatTokens(tokens: number): string {
  if (tokens <= 0) return '0';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(tokens);
}

function kpiValue(
  phase: QueryPhase,
  value: number | undefined,
  format: (n: number) => string = String,
): string {
  if (value === undefined || value === null || phase === 'loading') return '—';
  return format(value);
}

function kpiTitle(phase: QueryPhase): string | undefined {
  if (phase === 'loading') return 'Loading';
  if (phase === 'error') return 'Unavailable';
  if (phase === 'stale') return 'Last known data; refresh failed';
  return undefined;
}

function Kpi({ testId, label, value, title, to }: {
  testId: string;
  label: string;
  value: string;
  title?: string;
  to?: string;
}) {
  const content = (
    <>
      <span className="truncate text-sm font-semibold tabular-nums text-foreground">{value}</span>
      <span className="truncate text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </span>
    </>
  );
  if (to) {
    return (
      <Link
        to={to}
        data-testid={testId}
        title={title}
        aria-label={`${label}: ${value} pending — open Decision Queue`}
        className="flex min-w-0 flex-col rounded-sm px-2 leading-tight hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {content}
      </Link>
    );
  }
  return (
    <div
      data-testid={testId}
      title={title}
      className="flex min-w-0 flex-col px-2 leading-tight"
    >
      {content}
    </div>
  );
}

export function ShellTopBar() {
  const [now, setNow] = useState<Date>(() => new Date());
  const { isConnected } = useWebSocketContext();
  // M5: read the persisted theme so the choice survives a refresh.
  const [isLight, setIsLight] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem('aria-theme');
      if (stored) return stored === 'light';
    } catch { /* localStorage unavailable */ }
    return typeof document !== 'undefined' && document.body.classList.contains('light');
  });

  const { data: summary, isPending, isError, isSuccess } = useQuery<DashboardSummary>({
    queryKey: ['dashboard-summary'],
    queryFn: getSummary,
    refetchInterval: 15_000,
  });

  const { data: providers, isError: providersFailed, isPending: providersPending } = useQuery({
    queryKey: ['adk-providers'],
    queryFn: listAdkProviders,
    refetchInterval: 15_000,
  });

  // There is no runtime endpoint in Phase 1. The fleet is uniform (the backend
  // refuses a mixed runtime), so the first non-retired agent IS the runtime;
  // the provider catalog supplies the core when no agent exists yet.
  const { data: fleet, isPending: fleetPending } = useQuery({
    queryKey: ['agents'],
    queryFn: listAgents,
    refetchInterval: 30_000,
  });

  const healthResults = useQueries({
    queries: (providers ?? []).map((p) => ({
      queryKey: ['adk-provider-health', p.id],
      queryFn: () => getAdkProviderHealth(p.id),
      refetchInterval: 15_000,
    })),
  });

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1_000);
    return () => window.clearInterval(id);
  }, []);

  // M5: apply the persisted theme on mount (avoids resetting to dark on refresh).
  useEffect(() => {
    document.body.classList.toggle('light', isLight);
  }, [isLight]);

  const toggleTheme = () => {
    const next = !document.body.classList.contains('light');
    document.body.classList.toggle('light', next);
    setIsLight(next);
    try {
      localStorage.setItem('aria-theme', next ? 'light' : 'dark');
    } catch { /* localStorage unavailable */ }
  };

  const summaryPhase = queryPhase({ data: summary, isPending, isError, isSuccess });
  const kpiDetail = kpiTitle(summaryPhase);
  const activeAgents = summary?.activeAgents;
  const runningRuns = summary?.runningRuns;
  const pendingDecisions = summary?.pendingDecisions;
  const tokensBurned = summary?.totalTokensBurned;
  // A zero total beside runs that reported nothing is a silence, not a
  // measurement — render the silence, not a false zero. A positive total is
  // still partial while any run was silent, so the count is disclosed there too.
  const runsWithoutUsage = summary?.runsWithoutUsage ?? 0;
  const tokensUnreported = tokensBurned === 0 && runsWithoutUsage > 0;
  const tokensDetail =
    runsWithoutUsage > 0
      ? [kpiDetail, `${runsWithoutUsage} run${runsWithoutUsage === 1 ? '' : 's'} reported no usage`]
          .filter(Boolean)
          .join(' · ')
      : kpiDetail;
  const healthyProviders = healthResults.filter((r) => r.data?.healthy === true).length;
  // Honesty rule: the badge may only report a verdict it actually has evidence for.
  // `data` is the only field that carries a verdict — a pending probe has none yet and
  // an errored probe never produced one (an error is absence of evidence, not proof of
  // unhealth). So evidence is: a non-empty provider list settled AND every probe has data.
  const hasProviderEvidence =
    providers !== undefined
    && providers.length > 0
    && healthResults.every((r) => r.data !== undefined);
  const providerBadgeState: 'healthy' | 'unavailable' | 'empty' | 'unknown' =
    healthyProviders > 0
      ? 'healthy'
      : providersFailed && providers === undefined
        ? 'unknown'
        : providers !== undefined && providers.length === 0
          ? 'empty'
          : hasProviderEvidence
            ? 'unavailable'
            : 'unknown';
  // C07: absence of evidence is neutral and readable, never a success colour.
  const providerBadgeDot =
    providerBadgeState === 'healthy'
      ? 'bg-success'
      : providerBadgeState === 'unavailable'
        ? 'bg-warning'
        : 'bg-muted-foreground';
  const providerBadgeText =
    providerBadgeState === 'healthy'
      ? `${healthyProviders} of ${providers?.length ?? 0} Agent cores healthy`
      : providerBadgeState === 'unavailable'
        ? 'Agent cores unavailable'
        : providerBadgeState === 'empty'
          ? 'No provider probes'
          : providersFailed && providers === undefined
            ? 'Provider health unknown'
            : 'Checking agent cores…';
  const providerCompactText =
    providerBadgeState === 'healthy'
      ? `${healthyProviders}/${providers?.length ?? 0} cores`
      : providerBadgeState === 'unavailable'
        ? 'cores unavailable'
        : providerBadgeState === 'empty'
          ? 'no probes'
          : providersFailed && providers === undefined
            ? 'health unknown'
            : 'checking cores…';
  // M1 (live QA): Configure → LLM Providers said "No LLM providers configured"
  // under a header that said "2 of 2 Providers Healthy". Both were true, but
  // they count different inventories, so the badge now names its own and points
  // at the other one.
  const providerBadgeTitle =
    'Health of the agent runtime that runs agents (Orca). '
    + 'Model providers for platform LLM calls are configured in Configure → LLM Providers.';

  // What each verdict rests on: the menu lists the probes behind the badge.
  const providerEvidence = (provider: AdkProviderInfo) => {
    const index = (providers ?? []).findIndex((p) => p.id === provider.id);
    const result = index >= 0 ? healthResults[index] : undefined;
    if (!result || result.data === undefined) return 'Unverified';
    return result.data.healthy ? 'Healthy' : 'Unhealthy';
  };

  // No runtime endpoint exists in Phase 1, so the badge reports what the app
  // already knows: the fleet is uniform, so the first non-retired agent's frozen
  // core/mode pair IS the runtime; the provider catalog is the fallback before
  // any agent exists. A mode neither source declares is never guessed.
  const defaultProvider = (providers ?? []).find((provider) => provider.isDefault) ?? providers?.[0];
  const runtimeAgent = (fleet ?? []).find(
    (agent) => agent.healthStatus !== 'RETIRED' && agent.adkProvider !== undefined,
  );
  const runtimeCore = runtimeAgent?.adkProvider ?? defaultProvider?.id;
  const runtimeMode = runtimeAgent?.executionMode ?? defaultProvider?.executionModes?.[0];
  const runtimeLabel = runtimeCore
    ? `${runtimeCore}${runtimeMode ? `/${runtimeMode}` : ''}`
    : 'runtime unknown';
  const runtimeTitle = runtimeCore
    ? 'Default agent core from the provider catalog'
    : providersFailed && providers === undefined
      ? 'Provider catalog unavailable; core/mode not established'
      : providersPending || fleetPending
        // While either source is still loading there is no evidence to say
        // nothing declares a core/mode — only that it is not established yet.
        ? 'Runtime not established yet'
        : 'No agent or provider declares a core/mode yet';

  return (
    <header className="flex flex-nowrap items-center gap-x-1.5 border-b border-border bg-background px-2 py-1.5 max-sm:flex-wrap">
      <SidebarTrigger />
      <div className="flex shrink-0 flex-col leading-tight">
        <span className="whitespace-nowrap text-sm font-semibold text-foreground">Aria Conductor</span>
        <span className="hidden truncate text-xs text-muted-foreground sm:inline">Local</span>
      </div>

      {/* SHELL-F14: on phones the status badges move to their own single-line,
          horizontally scrollable row instead of wrapping the header to 3 rows. */}
      <div className="ml-1.5 flex shrink-0 flex-nowrap items-center gap-1 max-sm:order-last max-sm:ml-0 max-sm:basis-full max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:pb-0.5">
        <Badge
          variant="outline"
          data-testid="runtime-badge"
          title={runtimeTitle}
          className={`shrink-0 whitespace-nowrap${runtimeCore ? '' : ' text-muted-foreground'}`}
        >
          {runtimeLabel}
        </Badge>
        <Badge
          variant="outline"
          data-testid="ws-indicator"
          role="status"
          aria-label={isConnected ? 'Live feed connected' : 'Live feed offline'}
          className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-1 text-xs text-muted-foreground"
        >
          <span
            aria-hidden="true"
            className={`size-1.5 rounded-full ${isConnected ? 'bg-success' : 'bg-warning'}`}
          />
          {isConnected ? 'Live feed' : 'Live feed offline'}
        </Badge>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 gap-1.5 whitespace-nowrap text-xs"
                title={providerBadgeTitle}
                aria-label={providerBadgeText}
              />
            }
          >
            <span className={`size-1.5 rounded-full ${providerBadgeDot}`} aria-hidden="true" />
            <span className="hidden 2xl:inline">{providerBadgeText}</span>
            <span className="2xl:hidden">{providerCompactText}</span>
            <ChevronDown aria-hidden="true" className="size-3 opacity-60" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-64">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Agent core probes</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {providers && providers.length > 0 ? (
                providers.map((provider) => (
                  <DropdownMenuItem key={provider.id} disabled className="justify-between gap-4">
                    <span className="truncate">{provider.displayName}</span>
                    <span className="text-xs text-muted-foreground">{providerEvidence(provider)}</span>
                  </DropdownMenuItem>
                ))
              ) : (
                <DropdownMenuItem disabled>
                  {providers === undefined ? 'Checking agent cores…' : 'No agent cores registered'}
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* Counters need ~460px; below `md` the row would push the document
          wider than the viewport, so they live on the desktop shell only. */}
      <div className="ml-auto hidden shrink-0 items-center gap-0.5 md:flex">
        <Kpi testId="kpi-active-agents" label="Agents" value={kpiValue(summaryPhase, activeAgents)} title={kpiDetail} />
        <Kpi testId="kpi-running-runs" label="Running Runs" value={kpiValue(summaryPhase, runningRuns)} title={kpiDetail} />
        <Kpi testId="kpi-decisions" label="Decisions" value={kpiValue(summaryPhase, pendingDecisions)} title={kpiDetail} to="/ops" />
        <Kpi
          testId="kpi-tokens"
          label="Recorded tokens"
          value={tokensUnreported ? 'not reported' : kpiValue(summaryPhase, tokensBurned, formatTokens)}
          title={tokensDetail}
        />
      </div>

      <div className="flex shrink-0 flex-nowrap items-center gap-1 pl-1.5 max-sm:ml-auto">
        <Badge variant="ghost" className="hidden font-normal text-muted-foreground tabular-nums sm:inline-flex" aria-label="Current time">
          {formatClock(now, true)}
        </Badge>
        <NotificationBell />
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={toggleTheme}
          aria-pressed={isLight}
          aria-label="Toggle theme"
        >
          {isLight ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
        </Button>
      </div>
    </header>
  );
}

export default ShellTopBar;
