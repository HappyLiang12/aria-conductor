import { useEffect, useMemo, useRef } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { listKanbanItems } from '../api/kanban';
import { listRuns } from '../api/runs';
import { getAdkProviderHealth, listAdkProviders } from '../api/adk';
import { groupAttention, type AttentionIssue } from '../utils/errorSignature';
import { mergeStableOrder } from '../utils/stableOrder';
import { queryPhase, type QueryPhase } from '../utils/queryState';
import { sanitizeTechnicalText } from '../utils/reference';

export type AttentionKind = 'pickup' | 'run' | 'provider';

export interface AttentionRow {
  id: string;
  kind: AttentionKind;
  title: string;
  reason: string;
  /** The human label a grouped issue samples (task title / goal). */
  label: string;
  /** When the failure happened; drives grouping and first/last seen. */
  at: string | null;
  taskId?: string;
  runId?: string;
  cardStatus?: string;
}

/** A run without a card title is named by its goal, never by its id. */
export function runGoalTitle(promptSeed: string | null | undefined): string {
  const goal = (promptSeed ?? '').replace(/\s+/g, ' ').trim();
  if (!goal) return 'Untitled run';
  return goal.length > 80 ? `${goal.slice(0, 80)}…` : goal;
}


/**
 * "Needs attention": pickup failures, failed runs with no real ask, and
 * unhealthy providers. A REVIEW card only owns a failure when it actually has
 * a pending ask; otherwise its failed run still needs the operator.
 */
export function useAttentionQueue(options: { locked: boolean }): {
  rows: AttentionRow[];
  /** One issue per root cause; a provider outage is one row, not 34. */
  groups: AttentionIssue[];
  phase: QueryPhase;
  partial: boolean;
  count: number | null;
  retry: () => void;
} {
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
  const providersQuery = useQuery({
    queryKey: ['adk-providers'],
    queryFn: listAdkProviders,
    refetchInterval: 30000,
  });
  const healthResults = useQueries({
    queries: (providersQuery.data ?? []).map((provider) => ({
      queryKey: ['adk-provider-health', provider.id],
      queryFn: () => getAdkProviderHealth(provider.id),
      refetchInterval: 30000,
    })),
  });

  const kanbanPhase = queryPhase(kanbanQuery);
  const runsPhase = queryPhase(runsQuery);
  const providersPhase = queryPhase(providersQuery);
  const providerCount = providersQuery.data?.length ?? 0;
  // A failed provider LIST is an error, not "no providers configured": treating
  // it as success pinned the whole queue at success and made the error phase
  // unreachable while nothing had actually loaded.
  const probePhase: QueryPhase =
    providersPhase === 'loading'
      ? 'loading'
      : providersPhase === 'error'
        ? 'error'
        : providerCount === 0
          ? 'success'
          : healthResults.some((result) => result.isPending)
            ? 'loading'
            : healthResults.some((result) => result.isError)
              ? healthResults.every((result) => result.data === undefined) ? 'error' : 'stale'
              : 'success';

  const phases = [kanbanPhase, runsPhase, providersPhase, probePhase];
  const partial =
    phases.includes('success') && phases.some((p) => p === 'error' || p === 'stale');
  const phase: QueryPhase = phases.includes('loading')
    ? 'loading'
    : phases.every((p) => p === 'error')
      ? 'error'
      : phases.includes('stale')
        ? 'stale'
        : 'success';

  const cards = kanbanQuery.data ?? [];
  const cardsByRun = new Map(
    cards.filter((card) => card.linkedRunId).map((card) => [card.linkedRunId as string, card]),
  );

  const pickupRows: AttentionRow[] = cards
    .filter((card) => card.status === 'TODO' && card.lastError)
    .map((card) => ({
      id: `pickup-${card.id}`,
      kind: 'pickup' as const,
      title: card.title,
      label: card.title,
      reason: sanitizeTechnicalText(card.lastError as string),
      at: card.updatedAt ?? null,
      taskId: card.id,
      cardStatus: card.status,
    }));
  const pickupCardIds = new Set(pickupRows.map((row) => row.taskId));

  const runRows: AttentionRow[] = (runsQuery.data ?? [])
    .filter((run) => run.status === 'FAILED')
    .filter((run) => {
      const card = cardsByRun.get(run.id);
      if (card && pickupCardIds.has(card.id)) return false;
      if (card && (card.pendingAskCount ?? 0) > 0) return false;
      return true;
    })
    .map((run) => {
      const card = cardsByRun.get(run.id);
      const title = card?.title ?? runGoalTitle(run.promptSeed);
      return {
        id: `run-${run.id}`,
        kind: 'run' as const,
        title,
        label: title,
        reason: sanitizeTechnicalText(run.errorMessage ?? 'Run failed'),
        at: run.completedAt ?? run.createdAt ?? null,
        taskId: card?.id,
        runId: run.id,
        cardStatus: card?.status,
      };
    });

  const providerRows: AttentionRow[] = (providersQuery.data ?? [])
    .map((provider, index) => ({ provider, health: healthResults[index]?.data }))
    .filter(({ health }) => health?.healthy === false)
    .map(({ provider }) => ({
      id: `provider-${provider.id}`,
      kind: 'provider' as const,
      title: provider.displayName,
      label: provider.displayName,
      reason: 'Provider health check reported unhealthy',
      at: null,
    }));

  const rows = [...pickupRows, ...runRows, ...providerRows];
  const previousRef = useRef<AttentionRow[] | null>(null);
  const merged = mergeStableOrder(previousRef.current, rows, options.locked);
  const groups = useMemo(() => groupAttention(merged), [merged]);

  useEffect(() => {
    previousRef.current = merged;
  }, [merged]);

  // The operator counts issues, not symptoms: 34 failed runs from one outage
  // are one thing to fix. Stale issues collapse under History and never
  // inflate the visible count.
  const activeCount = groups.filter((group) => !group.stale).length;

  return {
    rows: merged,
    groups,
    phase,
    partial,
    count: phase === 'success' && !partial ? activeCount : null,
    retry: () => {
      void kanbanQuery.refetch();
      void runsQuery.refetch();
      void providersQuery.refetch();
      healthResults.forEach((result) => { void result.refetch(); });
    },
  };
}

