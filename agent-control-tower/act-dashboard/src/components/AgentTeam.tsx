import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { listAgents } from '../api/agents';
import { listProviders } from '../api/llmProviders';
import type { Agent, AgentHealthStatus, LlmProvider } from '../types';
import { useCopyToClipboard } from '../hooks/use-copy-to-clipboard';
import { effectiveModelLabel } from '../utils/effectiveModel';
import { effectiveRuntimeOf } from '../utils/runtimeComposition';
import { displayAgentRole } from '../utils/agentRole';
import { agentRef, referencePayload } from '../utils/reference';
import { dispatchOpenAgentDrawer } from './DrawerContext';
import { RuntimeBadge } from './RuntimeBadge';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { SectionCard } from './layout/SectionCard';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

/**
 * Test/stale fixtures belong to the harness, not the crew.
 *
 * `origin` is authoritative when the backend serves it: only `E2E` folds, and
 * an explicit `USER` never folds even under a misleading `e2e-` name. Records
 * from an older backend carry no origin at all, so they fall back to the
 * long-standing `e2e-` harness naming convention — that keeps the rail
 * reachable again without hiding a real agent once the backend classifies it.
 */
export function isTestOrStaleAgent(agent: Pick<Agent, 'name' | 'origin'>): boolean {
  if (agent.origin) return agent.origin.toUpperCase() === 'E2E';
  const name = (agent.name ?? '').trim();
  return name.startsWith('e2e-') || name.startsWith('Wf');
}

function healthPresentation(health: AgentHealthStatus | undefined): {
  label: string;
  className: string;
} {
  switch (health) {
    case 'HEALTHY':
      // Same word the crew card and drawer StatusBadge use ("Healthy") so one
      // lifecycle value never reads two ways across the crew surfaces.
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

/**
 * One crew row. Identity, health, runtime, pickup capability and the
 * role/runtime line stay separate signals; an unknown name falls back to a
 * human label, never a technical id.
 */
function AgentRow({ agent, providers }: { agent: Agent; providers?: LlmProvider[] }) {
  const displayName = (agent.name ?? '').trim() || 'Unknown agent';
  const role = displayAgentRole(agent, 'Agent');
  const health = healthPresentation(agent.healthStatus);
  const modelLabel = effectiveModelLabel(agent.model, providers, 'no model selected');
  const taskLine = `${role} · ${modelLabel}`;

  return (
    <div
      className="agent flex min-h-11 cursor-pointer items-center gap-2.5 rounded-md border border-transparent bg-transparent p-2 hover:border-border hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      data-agent={agent.id}
      role="button"
      tabIndex={0}
      onClick={() => dispatchOpenAgentDrawer(agent.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          dispatchOpenAgentDrawer(agent.id);
        }
      }}
    >
      <div className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-xs font-semibold text-muted-foreground">
        {initials(displayName)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm leading-[22px] font-semibold text-card-foreground">{displayName}</div>
        <div className="truncate text-xs leading-[18px] text-muted-foreground" title={taskLine}>{taskLine}</div>
      </div>
      <div className="flex max-w-[45%] shrink-0 flex-wrap items-center justify-end gap-1">
        <Badge variant="outline" className={`rounded-sm border px-2 py-0.5 ${health.className}`}>
          {health.label}
        </Badge>
        <RuntimeBadge core={agent.adkProvider} mode={agent.executionMode} />
        {agent.pickupEligible === false && agent.role !== null && (
          <Badge
            variant="outline"
            className="rounded-sm border border-warning bg-warning-surface text-warning"
            title={`Cannot receive kanban cards: ${(agent.pickupIneligibleReasons ?? []).join(', ') || 'no reason reported'}${
              agent.lastProbedAt ? ` · last probed ${agent.lastProbedAt}` : ''
            }`}
          >
            No pickup
          </Badge>
        )}
      </div>
    </div>
  );
}

export default function AgentTeam() {
  const navigate = useNavigate();
  const [showTestAgents, setShowTestAgents] = useState(false);
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  // Shared with the settings surface: TanStack dedupes this one GET, so a cold
  // direct load still resolves the active provider instead of waiting for the
  // Configure dialog to populate the cache first.
  const { data: providers } = useQuery({
    queryKey: ['llm-providers'],
    queryFn: listProviders,
    staleTime: 60_000,
    retry: false,
  });
  const { data: agents, isLoading, error } = useQuery({
    queryKey: ['agents-all'],
    queryFn: listAgents,
    refetchInterval: 20000,
  });

  const visibleAgents: Agent[] = (agents ?? []).filter((a) => a.healthStatus !== 'RETIRED');
  const crewAgents = visibleAgents.filter((agent) => !isTestOrStaleAgent(agent));
  const testAgents = visibleAgents.filter(isTestOrStaleAgent);

  const copyTestReferences = () => {
    // Bulk copy for debugging: the ids travel to the clipboard, never to copy.
    copyToClipboard(testAgents.map((agent) => referencePayload(agentRef(agent.id, agent.name))).join('\n'));
  };

  return (
    <section id="panel-agents">
      <SectionCard title="Agent Team" meta={`${crewAgents.length} registered`}>
        <div className="space-y-1">
          {isLoading && (
            <div className="px-1 py-2 text-sm leading-[22px] text-muted-foreground">Loading agents…</div>
          )}
          {error && (
            <div className="px-1 py-2 text-sm leading-[22px] text-destructive">Failed to load agents.</div>
          )}
          {!isLoading && visibleAgents.length === 0 && (
            <div className="px-1 py-2 text-sm leading-[22px] text-muted-foreground">No agents registered yet.</div>
          )}
          {crewAgents.map((agent) => (
            <AgentRow key={agent.id} agent={agent} providers={providers} />
          ))}
          {!isLoading && !error && visibleAgents.length > 0 && crewAgents.length === 0 && (
            <div className="px-1 py-2 text-sm leading-[22px] text-muted-foreground">
              No home crew agents — test / stale agents are folded below.
            </div>
          )}

          {testAgents.length > 0 && (
            <div className="agent-test-rail mt-2 border-t border-border pt-2" data-testid="agent-team-test-rail">
              <div className="flex flex-wrap items-center gap-2 px-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-expanded={showTestAgents}
                  aria-controls="agent-test-list"
                  onClick={() => setShowTestAgents((value) => !value)}
                >
                  {showTestAgents ? 'Hide' : 'Show'} Test / stale ({testAgents.length})
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label={`Copy references for ${testAgents.length} test agents`}
                  onClick={copyTestReferences}
                >
                  {isCopied ? 'Copied' : 'Copy references'}
                </Button>
                <Button type="button" variant="ghost" size="xs" onClick={() => navigate('/crew')}>
                  Open Crew
                </Button>
              </div>
              {showTestAgents && (
                <div id="agent-test-list" className="mt-1 space-y-1">
                  {testAgents.map((agent) => (
                    <AgentRow key={agent.id} agent={agent} providers={providers} />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </SectionCard>
    </section>
  );
}
