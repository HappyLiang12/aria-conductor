import { useQuery } from '@tanstack/react-query';
import { listProviders } from '../api/llmProviders';
import type { Agent, AgentHealthStatus, AgentTelemetry } from '../types';
import { effectiveModelLabel } from '../utils/effectiveModel';
import { effectiveRuntimeOf } from '../utils/runtimeComposition';
import { displayAgentRole } from '../utils/agentRole';
import { formatTimestamp } from '../utils/formatTime';
import { dispatchOpenAgentDrawer } from './DrawerContext';
import { RuntimeBadge } from './RuntimeBadge';
import { Badge } from './ui/badge';
import { ChoiceControl } from './ui/choice-control';

/**
 * AgentCard — rich agent panel rendered inside the Crew view.
 *
 * Visualises the live state of a registered agent: avatar, health, runtime,
 * today's run activity and the recorded token total. Clicking the card opens
 * the agent drawer.
 *
 * C (Task 09): health, runtime, pickup capability and workload are separate
 * signals — never one merged pill. Missing health states Unknown, a silent
 * token total states "Not reported", and an agent with no telemetry row shows
 * "—" rather than a measured zero. A long name or role wraps to two lines and
 * keeps its full value in the detail/title. The `crew-card`, lifecycle and
 * `.stats`/`.bars` hooks stay because the crew E2E contracts select them.
 *
 * Anatomy (UI polish): the header only carries identity — avatar + name + role —
 * so a long agent name keeps the card's full text width (2-line clamp, never a
 * mid-word ellipsis while there is room). Every pill (runtime, lifecycle,
 * pickup) lives on its own wrapping row underneath, so no badge can push
 * itself past the card edge; `overflow: hidden` on `.crew-card` then has
 * nothing to clip.
 *
 * Data comes from GET /api/v1/dashboard/agent-telemetry, which aggregates the
 * runs that actually reported usage. There is no price table, so no dollar
 * estimate is shown.
 */

export interface AgentCardProps {
  agent: Agent;
  telemetry?: AgentTelemetry;
  /** H3 bulk selection: when provided, renders a selection checkbox. */
  selected?: boolean;
  onSelect?: () => void;
}

function avatarClassFor(role: string | undefined): string {
  const r = (role || '').toLowerCase();
  if (r.includes('qa') || r.includes('test')) return 'qa';
  if (r.includes('analyst') || r.includes('ba') || r.includes('research')) return 'ba';
  if (r.includes('dev') && !r.includes('devops')) return 'dev';
  if (r.includes('devops') || r.includes('sre') || r.includes('infra')) return 'infra';
  if (r.includes('write') || r.includes('doc')) return 'doc';
  if (r.includes('data')) return 'data';
  if (r.includes('verifier') || r.includes('review')) return 'ver';
  if (r.includes('orchestr') || r.includes('manager') || r.includes('sm')) return 'sm';
  return 'dev';
}

/**
 * Avatar initials from the agent name, the same rule the rest of the dashboard
 * uses (Agent Team / drawer): the first two words' initials, so the three SDD
 * agents read SB / SD / SQ instead of a shared "SA" (which came from reading
 * the trailing "Agent" as the last word). A single-word name falls back to its
 * first two characters.
 */
function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

/**
 * Health is the stored lifecycle/health flag, presented honestly: an absent
 * flag is Unknown (never an optimistic "Active" or "Healthy"), and UNHEALTHY
 * is its own state rather than being folded into Retired (UX-3).
 */
function healthPresentation(health: AgentHealthStatus | undefined, probed: boolean): {
  label: string;
  className: string;
} {
  switch (health) {
    case 'HEALTHY':
      // A HEALTHY flag with no recorded probe is not a measured healthy state:
      // say "Not checked" instead of claiming Healthy beside "Never probed".
      if (!probed) {
        return { label: 'Not checked', className: 'border-border bg-muted text-muted-foreground' };
      }
      // CREW-F18: same word AgentTeam and the drawer's StatusBadge use
      // ("Healthy") so one lifecycle value never reads two ways.
      return { label: 'Healthy', className: 'border-success bg-success-surface text-success' };
    case 'DEGRADED':
      return { label: 'Degraded', className: 'border-warning bg-warning-surface text-warning' };
    case 'UNHEALTHY':
      return { label: 'Unhealthy', className: 'border-destructive bg-destructive-surface text-destructive' };
    case 'RETIRED':
      return { label: 'Retired', className: 'border-border bg-muted text-muted-foreground' };
    default:
      return { label: 'Unknown', className: 'border-border bg-muted text-muted-foreground' };
  }
}

/** Quick number formatter — adds K / M suffixes for tokens. */
function fmtTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
  return String(n);
}

/** Map today's run count to a 0-6 bar activity level. */
function computeActivityLevel(runCount: number): number {
  if (runCount <= 0) return 0;
  if (runCount <= 1) return 1;
  if (runCount <= 3) return 2;
  if (runCount <= 6) return 3;
  if (runCount <= 10) return 4;
  if (runCount <= 15) return 5;
  return 6;
}

export function AgentCard({ agent, telemetry, selected, onSelect }: AgentCardProps) {
  const rawName = agent.name ?? '';
  const displayName = rawName.trim() || 'Unknown agent';
  const role = displayAgentRole(agent, 'Agent');
  const avatarKind = avatarClassFor(role);
  const hasProbe = Boolean(agent.lastProbedAt);
  const health = healthPresentation(agent.healthStatus, hasProbe);

  const runCount = telemetry?.runCountToday ?? 0;
  const tokensToday = telemetry?.totalTokensToday ?? 0;
  const activityLevel = computeActivityLevel(runCount);
  // L3: an aggregate that coalesced absent usage to 0 beside recorded runs is
  // not a measured zero. No telemetry row at all is unreported too.
  const tokensMissing = telemetry === undefined;
  const tokensUnrecorded = telemetry !== undefined && runCount > 0 && tokensToday === 0;
  const tokensLabel = tokensMissing
    ? '—'
    : tokensUnrecorded
      ? 'Not reported'
      : fmtTokens(tokensToday);
  const tokensTitle = tokensMissing
    ? 'No telemetry row was recorded for this agent today.'
    : tokensUnrecorded
      ? `No token total was recorded for today's ${runCount} run${runCount === 1 ? '' : 's'}`
      : undefined;
  // A recorded all-zero day is quiet; no telemetry row at all is unreported and
  // still needs its own honest "—" stat.
  const idleDay = telemetry !== undefined && runCount === 0 && tokensToday === 0;
  const runtime = agent.adkProvider ? effectiveRuntimeOf(agent) : null;
  const runtimeCore = runtime?.split('/')[0];
  const runtimeMode = runtime?.split('/')[1];
  const recordedModel = agent.model?.trim();
  // Shared with Overview and the settings surface: TanStack dedupes this one
  // GET across every card, so a cold direct load still resolves the active
  // provider and only falls back when the request fails or returns nothing.
  const { data: providers } = useQuery({
    queryKey: ['llm-providers'],
    queryFn: listProviders,
    staleTime: 60_000,
    retry: false,
  });
  const modelLabel = effectiveModelLabel(agent.model, providers, '');
  const providerLabel = agent.provider?.trim();
  // L6 (live QA): the card had no model and no last-seen. The agent API serves
  // exactly two honest signals for that — the recorded model (or none) and the
  // last recorded health probe — so those are what the card shows. There is no
  // version or heartbeat field to show, and none is invented.
  const lastProbedLabel = agent.lastProbedAt ? formatTimestamp(agent.lastProbedAt) : null;
  const lifecycleTitle = health.label === 'Not checked'
    ? 'No health probe has been recorded for this agent yet.'
    : `Lifecycle state — set at creation or retire (recorded ${formatTimestamp(agent.createdAt)}), `
      + 'not a live heartbeat.';

  const handleOpen = () => {
    dispatchOpenAgentDrawer(agent.id);
  };

  const handleKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      handleOpen();
    }
  };

  const bars = Array.from({ length: 6 }).map((_, i) => {
    const on = i < activityLevel;
    const tone = activityLevel >= 5 ? 'warn' : '';
    const shim = on ? `on ${tone}`.trim() : '';
    return (
      <i
        key={i}
        className={`${shim} h-3.5 w-1 rounded-sm ${
          on ? (tone === 'warn' ? 'bg-warning' : 'bg-primary') : 'bg-muted'
        }`}
      />
    );
  });

  return (
    <article
      className={`crew-card group role-${avatarKind} relative flex cursor-pointer flex-col gap-3 overflow-visible rounded-lg border border-border bg-card p-4 text-card-foreground shadow-none transition-colors before:hidden hover:[transform:none] hover:border-primary/50 hover:shadow-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none`}
      data-agent={agent.id}
      role="button"
      tabIndex={0}
      onClick={handleOpen}
      onKeyDown={handleKey}
      aria-label={`Open details for ${displayName}`}
    >
      {/* The legacy `.crew-card .head` shim would ellipsize and uppercase the
          identity line, so the C identity row is not a `.head` row. The `.nm`
          hook remains (catalog/journey selectors read template names). */}
      <div className="flex items-center gap-2.5">
        <div className="avatar size-9 shrink-0 rounded-full border border-border bg-muted text-xs font-semibold text-muted-foreground shadow-none flex items-center justify-center">
          {initialsOf(displayName)}
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <span
            className="nm line-clamp-2 text-sm leading-[22px] font-semibold break-words text-foreground"
            title={displayName}
          >
            {displayName}
          </span>
          <span
            className="role-tag mt-0.5 line-clamp-2 text-xs leading-[18px] break-words text-muted-foreground"
            title={role}
          >
            {role}
          </span>
        </div>
      </div>

      {/* Pills row: health, runtime and pickup capability stay distinct signals
          that wrap inside the card instead of running past its edge. */}
      <div className="pill-row flex flex-wrap content-start items-center gap-1.5" data-slot="agent-card-badges">
        <RuntimeBadge core={runtimeCore} mode={runtimeMode} />
        <Badge
          variant="outline"
          className={`rounded-sm border px-2 py-0.5 ${health.className}`}
          title={lifecycleTitle}
        >
          {health.label}
        </Badge>
        {agent.pickupEligible === false && agent.role !== null && (
          <Badge
            variant="outline"
            className="max-w-full rounded-sm border border-warning bg-warning-surface text-warning"
            title={`Cannot receive kanban cards: ${(agent.pickupIneligibleReasons ?? []).join(', ') || 'no reason reported'}${
              agent.lastProbedAt ? ` · last probed ${agent.lastProbedAt}` : ''
            }`}
          >
            Pickup off
          </Badge>
        )}
        {onSelect && (
          <label
            className="ml-auto inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center px-1"
            title={`Select ${displayName} for bulk retire`}
            onClick={(e) => e.stopPropagation()}
          >
            <ChoiceControl
              type="checkbox"
              className="cursor-pointer dark:[color-scheme:dark]"
              aria-label={`Select ${displayName} for bulk retire`}
              checked={!!selected}
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              onChange={onSelect}
            />
          </label>
        )}
      </div>

      <div className="activity flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-solid border-border/60 pt-2">
        <span className="activity-l shrink-0 text-xs leading-[18px] tracking-normal normal-case text-muted-foreground">
          Activity · today
        </span>
        {activityLevel > 0
          ? <div className="bars flex items-end gap-1" aria-hidden="true">{bars}</div>
          : <span className="text-xs leading-[18px] text-muted-foreground">Quiet today</span>}
        {activityLevel > 0 && (
          <span className="lvl ml-auto text-xs leading-[18px] text-muted-foreground tabular-nums">
            {runCount} run{runCount === 1 ? '' : 's'}
          </span>
        )}
      </div>

      {!idleDay && (
        <div className="stats grid grid-cols-2 gap-2">
          <div className="rounded-sm border border-border bg-muted/30 px-2.5 py-2">
            <span className="l block text-xs leading-[18px] tracking-normal normal-case text-muted-foreground">Runs · today</span>
            <span className="v run mt-0.5 block text-sm leading-[22px] font-semibold tabular-nums text-foreground">
              {runCount}
            </span>
          </div>
          <div className="rounded-sm border border-border bg-muted/30 px-2.5 py-2">
            <span className="l block text-xs leading-[18px] tracking-normal normal-case text-muted-foreground">Tokens · today</span>
            <span
              className={`v tok mt-0.5 block text-sm leading-[22px] font-semibold tabular-nums ${
                tokensMissing || tokensUnrecorded ? 'text-muted-foreground' : 'text-foreground'
              }`}
              title={tokensTitle}
            >
              {tokensLabel}
            </span>
          </div>
        </div>
      )}

      <div
        className="meta-foot flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-[18px] text-muted-foreground"
        data-slot="agent-card-meta"
      >
        {modelLabel ? (
          <span
            className="chip max-w-full truncate rounded-sm border border-primary/30 bg-primary/10 px-1.5 py-0.5 font-mono text-[11px] text-primary"
            title={
              recordedModel
                ? `Model recorded on the agent: ${recordedModel}`
                : `Active LLM provider default — the agent records no model: ${modelLabel}`
            }
          >
            {modelLabel}
          </span>
        ) : (
          <span
            className="min-w-0 truncate"
            title="The agent records no model — its core's own default applies."
          >
            model not set
          </span>
        )}
        {providerLabel && <span className="min-w-0 truncate">{providerLabel}</span>}
        {lastProbedLabel && (
          <span
            className="ml-auto min-w-0 shrink-0 truncate"
            title="Last recorded health probe of this agent's core — not a live heartbeat."
          >
            last probed {lastProbedLabel}
          </span>
        )}
      </div>
    </article>
  );
}

export default AgentCard;
