import { useQuery } from '@tanstack/react-query';
import { listAgents } from '../api/agents';
import type { Agent } from '../types';
import { effectiveRuntimeOf } from '../utils/runtimeComposition';
import { dispatchOpenAgentDrawer } from './DrawerContext';
import { HealthBadge } from './HealthBadge';
import { Badge } from './ui/badge';
import { SectionCard } from './layout/SectionCard';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 0) return '??';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export default function AgentTeam() {
  const { data: agents, isLoading, error } = useQuery({
    queryKey: ['agents-all'],
    queryFn: listAgents,
    refetchInterval: 20000,
  });

  const visibleAgents: Agent[] = (agents ?? []).filter((a) => a.healthStatus !== 'RETIRED');

  return (
    <section id="panel-agents">
      <SectionCard title="Agent Team" meta={`${visibleAgents.length} registered`}>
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
          {visibleAgents.map((agent) => {
            const runtime = agent.adkProvider ? effectiveRuntimeOf(agent) : null;
            const taskLine = `${agent.role || agent.agentType} · ${runtime ?? agent.model ?? 'no model selected'}`;
            return (
              <div
                key={agent.id}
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
          })}
        </div>
      </SectionCard>
    </section>
  );
}
