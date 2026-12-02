import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { listAgents } from '../api/agents';
import type { Agent } from '../types';
import { useCopyToClipboard } from '../hooks/use-copy-to-clipboard';
import { effectiveRuntimeOf } from '../utils/runtimeComposition';
import { agentRef, referencePayload } from '../utils/reference';
import { dispatchOpenAgentDrawer } from './DrawerContext';
import { HealthBadge } from './HealthBadge';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { SectionCard } from './layout/SectionCard';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 0) return '??';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

/**
 * Test and stale fixtures belong to the harness, not the crew. `origin` is the
 * authoritative signal when the backend sends it (PR1); until then the naming
 * convention (`e2e-…`, `Wf…`) is the fallback. An explicit non-test origin
 * always wins over a misleading name, so a real agent named "e2e-canary" stays.
 */
export function isTestOrStaleAgent(agent: Pick<Agent, 'name' | 'origin'>): boolean {
  if (agent.origin) return agent.origin.toUpperCase() === 'E2E';
  const name = agent.name.trim();
  return name.startsWith('e2e-') || name.startsWith('Wf');
}

function AgentRow({ agent }: { agent: Agent }) {
  const runtime = agent.adkProvider ? effectiveRuntimeOf(agent) : null;
  const taskLine = `${agent.role || agent.agentType} · ${runtime ?? agent.model ?? 'no model selected'}`;
  return (
    <div
      className="agent flex cursor-pointer items-center gap-2 rounded-lg border border-transparent p-2 hover:border-border hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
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
      <div className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-[11px] font-bold text-muted-foreground">
        {initials(agent.name)}
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs font-semibold text-card-foreground">{agent.name}</div>
        <div className="truncate text-[11px] text-muted-foreground" title={taskLine}>{taskLine}</div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1">
        <HealthBadge status={agent.healthStatus} />
        {agent.pickupEligible === false && agent.role !== null && (
          <Badge
            variant="outline"
            title={`Cannot receive kanban cards: ${(agent.pickupIneligibleReasons ?? []).join(', ') || 'no reason reported'}${
              agent.lastProbedAt ? ` · last probed ${agent.lastProbedAt}` : ''
            }`}
          >
            Pickup off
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
            <div className="px-1 py-2 text-xs text-muted-foreground">Loading agents…</div>
          )}
          {error && (
            <div className="px-1 py-2 text-xs text-destructive">Failed to load agents.</div>
          )}
          {!isLoading && visibleAgents.length === 0 && (
            <div className="px-1 py-2 text-xs text-muted-foreground">No agents registered yet.</div>
          )}
          {crewAgents.map((agent) => (
            <AgentRow key={agent.id} agent={agent} />
          ))}

          {testAgents.length > 0 && (
            <div className="agent-test-rail mt-1 border-t border-border/60 pt-2" data-testid="agent-test-rail">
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
                    <AgentRow key={agent.id} agent={agent} />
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
