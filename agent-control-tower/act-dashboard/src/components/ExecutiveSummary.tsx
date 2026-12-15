import { useQuery } from '@tanstack/react-query';
import { listKanbanItems } from '../api/kanban';
import { listRuns } from '../api/runs';
import { listKnowledge } from '../api/knowledge';
import { listAgents } from '../api/agents';
import { canonicalCoreId, composeRuntimes, effectiveRuntimeOf } from '../utils/runtimeComposition';
import { queryPhase, type QueryPhase } from '../utils/queryState';
import { StatTile } from './layout/StatTile';
import { SectionCard } from './layout/SectionCard';
import type { RunStatus } from '../types';

/** The run statuses after which no core/mode migration is ever relevant. */
const TERMINAL_RUN_STATUSES: RunStatus[] = ['COMPLETED', 'FAILED', 'CANCELLED', 'ABORTED'];

function phaseDetail(phase: QueryPhase): string | null {
  if (phase === 'loading') return 'Loading';
  if (phase === 'error') return 'Unavailable';
  if (phase === 'stale') return 'Last known data; refresh failed';
  return null;
}

export default function ExecutiveSummary() {
  const kanbanQuery = useQuery({
    queryKey: ['kanban-items'],
    queryFn: () => listKanbanItems(),
    refetchInterval: 15000,
  });

  const runsQuery = useQuery({
    queryKey: ['runs-all'],
    queryFn: listRuns,
    refetchInterval: 30000,
  });

  const knowledgeQuery = useQuery({
    queryKey: ['knowledge-all'],
    queryFn: () => listKnowledge(),
    refetchInterval: 60000,
  });

  const agentsQuery = useQuery({
    queryKey: ['agents'],
    queryFn: listAgents,
    refetchInterval: 30000,
  });

  const kanbanItems = kanbanQuery.data;
  const runs = runsQuery.data;
  const knowledge = knowledgeQuery.data;
  const agents = agentsQuery.data;

  const kanbanPhase = queryPhase(kanbanQuery);
  const runsPhase = queryPhase(runsQuery);
  const knowledgePhase = queryPhase(knowledgeQuery);
  const agentsPhase = queryPhase(agentsQuery);
  const hasAgents = agentsPhase === 'success' || agentsPhase === 'stale';

  const tasksInProgress = (kanbanItems ?? []).filter(
    (item) => item.status === 'IN_PROGRESS'
  ).length;
  const knowledgeCount = knowledge?.length ?? 0;

  // Fleet runtime governance: the composition over non-retired agents, and the
  // runs still working on a runtime their agent has moved off (they drain to
  // completion or migrate at their next answer — no operator action needed).
  const liveAgentCount = (agents ?? []).filter((a) => a.healthStatus !== 'RETIRED').length;
  const composition = composeRuntimes(agents ?? []);
  const runtimeByAgentId = new Map(
    (agents ?? []).map((a) => [a.id, effectiveRuntimeOf(a)]),
  );
  const draining = (runs ?? []).filter(
    (r) =>
      !TERMINAL_RUN_STATUSES.includes(r.status) &&
      r.coreId != null &&
      r.executionMode != null &&
      // An agent absent from the list (e.g. retired) gives no comparable
      // runtime — a run frozen on a removed agent is not "draining", it has
      // nothing to migrate to; counting it would flag forever.
      runtimeByAgentId.has(r.agentId) &&
      runtimeByAgentId.get(r.agentId) !== `${canonicalCoreId(r.coreId)}/${r.executionMode}`,
  ).length;
  const runtimeUniform = composition.length <= 1;
  const runtimeLabel =
    !hasAgents || liveAgentCount === 0
      ? '—'
      : runtimeUniform
        ? composition[0].runtime
        : 'Mixed';
  const runtimeDetail =
    !hasAgents
      ? phaseDetail(agentsPhase) ?? 'No agents'
      : liveAgentCount === 0
        ? 'No agents'
        : `${
            agentsPhase === 'stale' ? `${phaseDetail(agentsPhase)} · ` : ''
          }${
            runtimeUniform
              ? `${composition[0].count} agent${composition[0].count === 1 ? '' : 's'}${draining > 0 ? ` · ${draining} draining` : ''}`
              : `${composition.map((c) => `${c.runtime} x${c.count}`).join(', ')}${draining > 0 ? ` · ${draining} draining` : ''}`
          }`;

  const kanbanFresh = kanbanPhase === 'success' || kanbanPhase === 'stale';
  const runsFresh = runsPhase === 'success' || runsPhase === 'stale';
  const knowledgeFresh = knowledgePhase === 'success' || knowledgePhase === 'stale';


  return (
    <section id="panel-exec">
      <SectionCard title="Executive Summary" meta="live">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
        <StatTile
          label="Runtime"
          value={runtimeLabel}
          valueClassName="text-[15px] leading-8 whitespace-nowrap"
          detail={runtimeDetail}
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent('act:open-configure', { detail: { tab: 'runtime' } }),
            )
          }
        />
        <StatTile
          label="Tasks In Progress"
          value={kanbanFresh ? tasksInProgress : '—'}
          detail={phaseDetail(kanbanPhase) ?? 'Across the board'}
        />
        <StatTile
          label="Draining Runs"
          value={runsFresh ? draining : '—'}
          detail={phaseDetail(runsPhase) ?? (draining > 0 ? 'Finishing on an old runtime' : 'No drains in flight')}
        />
        <StatTile
          label="Knowledge Items"
          value={knowledgeFresh ? knowledgeCount : '—'}
          detail={phaseDetail(knowledgePhase) ?? 'Indexed assets'}
        />
        </div>
      </SectionCard>
    </section>
  );
}
