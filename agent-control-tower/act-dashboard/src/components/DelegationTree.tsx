import { useQuery } from '@tanstack/react-query';
import { getRunToolCalls } from '../api/runs';
import { StatusBadge } from './StatusBadge';
import { Card } from './ui/card';
import { agentRef } from '../utils/reference';
import { CopyReferenceButton } from './TechnicalReference';

function parseArg(args: string, key: string): string | null {
  try {
    const o = JSON.parse(args || '{}');
    const v = o[key];
    return v == null ? null : String(v);
  } catch {
    return null;
  }
}

/**
 * Parent → worker delegation view derived from the orchestrator run's tool calls (create_agent /
 * run_agent). Makes it visible which workers Aria spun up and delegated to, without needing a
 * dedicated parentRunId schema column.
 *
 * Task 16 (C20/C07): the panel is a token `Card`; workers form one relationship
 * list with the shared readable `StatusBadge` and the full agent reference
 * behind a short display. The `.delegation-tree` hook and the worker copy stay;
 * no tree runtime, activity animation or percentage is added.
 */
export default function DelegationTree({ runId, agentName }: { runId: string; agentName?: string }) {
  const { data: toolCalls } = useQuery({
    queryKey: ['run-tool-calls', runId],
    queryFn: () => getRunToolCalls(runId),
    enabled: !!runId,
    refetchInterval: 5000,
  });
  const delegations = (toolCalls ?? []).filter(
    (t) => t.toolName === 'run_agent' || t.toolName === 'create_agent',
  );
  if (delegations.length === 0) return null;
  return (
    <Card size="sm" className="delegation-tree my-1.5 gap-1.5 text-[13px] leading-5">
      <div className="px-(--card-spacing) text-xs leading-[18px] font-medium text-muted-foreground">
        Delegation
      </div>
      <div className="mx-(--card-spacing) border-l-2 border-border pl-2">
        <div className="font-semibold text-foreground">{agentName || 'Orchestrator'}</div>
        <ul role="list" aria-label="Delegated workers" className="mt-1 flex flex-col gap-1">
          {delegations.map((d) => {
            const agentId = parseArg(d.arguments, 'agentId');
            const role = parseArg(d.arguments, 'role') || parseArg(d.arguments, 'name');
            const label =
              d.toolName === 'create_agent'
                ? `created worker · ${role || 'agent'}`
                : `ran agent · ${agentId?.slice(0, 8) || 'worker'}`;
            const reference = d.toolName === 'create_agent' ? role : agentId;
            return (
              <li
                key={d.id}
                className="flex flex-wrap items-center gap-1.5 text-muted-foreground"
              >
                <span aria-hidden>↳</span>
                <span className="min-w-0 break-words" title={reference ?? undefined}>
                  {label}
                </span>
                {agentId && (
                  <CopyReferenceButton reference={agentRef(agentId, 'delegated agent')} />
                )}
                <StatusBadge status={d.status} size="sm" />
              </li>
            );
          })}
        </ul>
      </div>
    </Card>
  );
}
