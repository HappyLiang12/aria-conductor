import type { Agent, AgentTelemetry } from '../types';
import { effectiveRuntimeOf } from '../utils/runtimeComposition';
import { formatTimestamp } from '../utils/formatTime';
import { dispatchOpenAgentDrawer } from './DrawerContext';
import { HealthBadge } from './HealthBadge';
import { RuntimeBadge } from './RuntimeBadge';
import { Badge } from './ui/badge';

/**
 * AgentCard — rich agent panel rendered inside the Crew view.
 *
 * Visualises the live state of a registered agent: avatar, status pulse,
 * recent activity bars (today's run count) and recorded token usage. Clicking
 * the card opens the agent drawer.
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
  if (parts.length === 0) return '··';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}


/** Quick number formatter — adds K / M suffixes for tokens. */
function fmtTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000)     return (n / 1_000).toFixed(1) + 'K';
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
  const role = agent.role || agent.agentType.toLowerCase();
  const avatarKind = avatarClassFor(role);

  const runCount = telemetry?.runCountToday ?? 0;
  const tokensToday = telemetry?.totalTokensToday ?? 0;
  const activityLevel = computeActivityLevel(runCount);
  const idleDay = runCount === 0 && tokensToday === 0;
  // L3 (live QA): the telemetry aggregate sums the runs' totals and coalesces
  // the absent ones to 0, so a zero beside recorded runs means nothing was
  // measured — it is not a measured zero. Render the absence, not a zero.
  const tokensUnrecorded = runCount > 0 && tokensToday === 0;
  const runtime = agent.adkProvider ? effectiveRuntimeOf(agent) : null;
  const runtimeCore = runtime?.split('/')[0];
  const runtimeMode = runtime?.split('/')[1];
  const modelLabel = agent.model?.trim();
  const providerLabel = agent.provider?.trim();
  // L6 (live QA): the card had no model and no last-seen. The agent API serves
  // exactly two honest signals for that — the recorded model (or none) and the
  // last recorded health probe — so those are what the card shows. There is no
  // version or heartbeat field to show, and none is invented.
  const lastProbedLabel = agent.lastProbedAt ? formatTimestamp(agent.lastProbedAt) : 'never probed';
  const lifecycleTitle =
    `Lifecycle state — set at creation or retire (recorded ${formatTimestamp(agent.createdAt)}), `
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
      className={`crew-card group role-${avatarKind} relative flex cursor-pointer flex-col gap-2.5 rounded-xl border border-border bg-card p-3.5 text-card-foreground transition-colors hover:border-primary/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none`}
      data-agent={agent.id}
      role="button"
      tabIndex={0}
      onClick={handleOpen}
      onKeyDown={handleKey}
      aria-label={`Open details for ${agent.name}`}
    >
      {/* Identity row: avatar + name/role only, so the name owns the width. */}
      <div className="head flex items-center gap-2.5">
        <div className={`avatar flex size-9 shrink-0 items-center justify-center rounded-full border border-border bg-muted! text-xs font-bold text-muted-foreground! shadow-none!`}>
          {initialsOf(agent.name)}
        </div>
        <div className="who flex min-w-0 flex-1 flex-col">
          <span
            className="nm line-clamp-2 text-sm font-bold tracking-wide break-words"
            title={agent.name}
          >
            {agent.name}
          </span>
          <span
            className="role-tag mt-0.5 truncate text-[10.5px] tracking-[.8px] text-muted-foreground uppercase"
            title={role || 'agent'}
          >
            {role || 'agent'}
          </span>
        </div>
      </div>

      {/* Pills row: wraps inside the card instead of running off its edge. */}
      <div className="pill-row flex flex-wrap content-start items-center gap-1.5" data-slot="agent-card-badges">
        <RuntimeBadge core={runtimeCore} mode={runtimeMode} />
        <span title={lifecycleTitle}>
          <HealthBadge status={agent.healthStatus} />
        </span>
        {agent.pickupEligible === false && agent.role !== null && (
          <Badge
            variant="outline"
            className="status max-w-full border-border bg-muted text-muted-foreground"
            title={`Cannot receive kanban cards: ${(agent.pickupIneligibleReasons ?? []).join(', ') || 'no reason reported'}${
              agent.lastProbedAt ? ` · last probed ${agent.lastProbedAt}` : ''
            }`}
          >
            Pickup off
          </Badge>
        )}
        {onSelect && (
          <input
            type="checkbox"
            aria-label={`select ${agent.name}`}
            title={`Select ${agent.name} for bulk retire`}
            checked={!!selected}
            onClick={(e) => e.stopPropagation()}
            onChange={onSelect}
            className={`ml-auto size-3.5 shrink-0 cursor-pointer accent-primary transition-opacity [color-scheme:dark] ${
              selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100'
            }`}
          />
        )}
      </div>

      <div className="activity flex flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-dashed border-border pt-2">
        <span className="activity-l shrink-0 text-[9.5px] tracking-[1px] text-muted-foreground uppercase">
          Activity · today
        </span>
        {activityLevel > 0
          ? <div className="bars flex items-end gap-1">{bars}</div>
          : <span className="text-[10.5px] text-muted-foreground">Quiet today</span>}
        {activityLevel > 0 && (
          <span className="lvl ml-auto text-[10.5px] text-muted-foreground tabular-nums">
            {runCount} run{runCount === 1 ? '' : 's'}
          </span>
        )}
      </div>

      {!idleDay && (
        <div className="stats grid grid-cols-2 gap-2">
          <div className="rounded-lg bg-muted/30 px-2.5 py-2">
            <span className="l block text-[9.5px] tracking-[.9px] text-muted-foreground uppercase">Runs today</span>
            <span className="v run mt-0.5 block text-sm font-bold tabular-nums">{runCount}</span>
          </div>
          <div className="rounded-lg bg-muted/30 px-2.5 py-2">
            <span className="l block text-[9.5px] tracking-[.9px] text-muted-foreground uppercase">Tokens today</span>
            <span
              className={`v tok mt-0.5 block text-sm font-bold tabular-nums ${
                tokensUnrecorded ? 'text-muted-foreground' : 'text-primary'
              }`}
              title={
                tokensUnrecorded
                  ? `No token total was recorded for today's ${runCount} run${runCount === 1 ? '' : 's'}`
                  : undefined
              }
            >
              {tokensUnrecorded ? 'Not reported' : fmtTokens(tokensToday)}
            </span>
          </div>
        </div>
      )}

      <div
        className="meta-foot flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] tracking-wide text-muted-foreground"
        data-slot="agent-card-meta"
      >
        {modelLabel ? (
          <span
            className="chip max-w-full truncate rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] text-primary"
            title={`Model recorded on the agent: ${modelLabel}`}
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
        <span
          className="ml-auto min-w-0 shrink-0 truncate"
          title="Last recorded health probe of this agent's core — not a live heartbeat."
        >
          last probed {lastProbedLabel}
        </span>
      </div>
    </article>
  );
}

export default AgentCard;
