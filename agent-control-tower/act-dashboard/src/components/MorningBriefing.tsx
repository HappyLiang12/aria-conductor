import { useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getSummary } from '../api/dashboard';
import { listKanbanItems } from '../api/kanban';
import { listRuns } from '../api/runs';
import { useWebSocketContext } from './Layout';
import { formatTimestamp } from '../utils/formatTime';
import { isKanbanEvent, isRunLifecycleEvent } from '../utils/wsEvents';
import { reviewNeedsHuman } from '../utils/reviewState';
import { Card, CardContent } from './ui/card';
import { StateNotice } from './StateNotice';
import { queryPhase } from '../utils/queryState';

function getTimeGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Morning Briefing';
  if (hour < 17) return 'Afternoon Briefing';
  return 'Evening Briefing';
}

function formatNow(): string {
  return formatTimestamp(new Date().toISOString());
}

export default function MorningBriefing() {
  const queryClient = useQueryClient();
  const { lastMessage } = useWebSocketContext();

  // S5: react instantly to kanban/run lifecycle events (whitelist — run.progress
  // excluded to avoid invalidation storms).
  useEffect(() => {
    if (!lastMessage) return;
    const t = lastMessage.type;
    if (isKanbanEvent(t)) {
      queryClient.invalidateQueries({ queryKey: ['kanban-items'] });
    }
    if (isRunLifecycleEvent(t)) {
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
      // A failed run must reach the snapshot the moment it happens, not on the
      // next poll — the quiet-snapshot claim depends on this list.
      queryClient.invalidateQueries({ queryKey: ['runs-all'] });
    }
  }, [lastMessage, queryClient]);
  const summaryQuery = useQuery({
    queryKey: ['dashboard-summary'],
    queryFn: getSummary,
    refetchInterval: 30000,
  });

  const kanbanQuery = useQuery({
    queryKey: ['kanban-items'],
    queryFn: () => listKanbanItems(),
    refetchInterval: 30000,
  });

  const { data: summary } = summaryQuery;
  const { data: kanbanItems } = kanbanQuery;
  const summaryPhase = queryPhase(summaryQuery);
  const kanbanPhase = queryPhase(kanbanQuery);
  const briefingLoading = summaryPhase === 'loading' || kanbanPhase === 'loading';
  const briefingFailed = summaryPhase === 'error' || kanbanPhase === 'error';
  const briefingStale = summaryPhase === 'stale' || kanbanPhase === 'stale';
  // The board and the run list are separate sources: a run can fail without a
  // card moving, so "quiet" needs this count as well.
  const { data: runs } = useQuery({
    queryKey: ['runs-all'],
    queryFn: listRuns,
    refetchInterval: 30000,
  });

  const stats = useMemo(() => {
    const items = kanbanItems ?? [];
    return {
      done: items.filter((i) => i.status === 'DONE').length,
      // Review cards are the waiting-on-review signal; BLOCKED was retired
      // (V52 migration), so counting it always yielded 0. F24: only a REVIEW
      // card with an open ask is waiting on the operator — a finished card
      // parked in REVIEW must not inflate the signal.
      review: items.filter(reviewNeedsHuman).length,
      inProgress: items.filter((i) => i.status === 'IN_PROGRESS').length,
    };
  }, [kanbanItems]);

  const generatedAt = formatNow();
  const running = summary?.runningRuns ?? 0;
  const failed = (runs ?? []).filter((r) => r.status === 'FAILED').length;
  const allZero =
    stats.done === 0 &&
    stats.review === 0 &&
    stats.inProgress === 0 &&
    running === 0 &&
    failed === 0;

  return (
    <section className="flex flex-col gap-2" id="panel-briefing">
      <h2 className="flex flex-wrap items-baseline gap-2 text-[18px] leading-[26px] font-semibold text-foreground">
        <span>{getTimeGreeting()}</span>
        <span className="text-[12px] leading-[18px] font-normal text-muted-foreground">· Auto-generated</span>
      </h2>
      <Card>
        <CardContent className="space-y-2 text-[13px] leading-5 text-muted-foreground">
          {briefingLoading && <StateNotice kind="loading" title="Loading briefing…" />}
          {briefingFailed && (
            <StateNotice
              kind="error"
              title="Briefing unavailable"
              message="The briefing sources could not be loaded."
            />
          )}
          {briefingStale && !briefingFailed && (
            <StateNotice
              kind="stale"
              title="Refresh failed — showing last known briefing"
            />
          )}
          {!briefingLoading && !briefingFailed && (
          <>
          <div className="text-sm leading-[22px] font-semibold text-card-foreground">
            Snapshot · {generatedAt}
          </div>
          {allZero ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              Quiet snapshot — no cards moved and no runs started.
            </p>
          ) : (
          <ul className="m-0 list-disc space-y-1 pl-5">
            {/* A failed run is the one count that needs the operator, so it leads
                the snapshot whenever the run list reports one. */}
            {failed > 0 && (
              <li>
                <b className="text-rose-700 dark:text-rose-400">
                  {failed} failed run{failed === 1 ? '' : 's'} need{failed === 1 ? 's' : ''} attention
                </b>
              </li>
            )}
            {/* The four counts come from two unrelated sources — kanban card columns
                and run status — so each label names its own source; the wording must
                not imply that "in progress" cards and "running" runs are one set. */}
            <li>
              <b className="text-success">{stats.done} cards done</b>
            </li>
            {/* Single HITL signal (D7): only the Review cards count; the
                pendingApprovals item was removed to avoid a second signal. */}
            <li>
              <b className="text-warning">{stats.review} cards in review</b>
            </li>
            <li>
              <b className={running > 0 ? 'text-primary' : 'text-muted-foreground'}>
                {running} runs running
              </b>
            </li>
            <li>
              <b className="text-foreground">{stats.inProgress} cards in progress</b>
            </li>
          </ul>
          )}
          <div className="text-[12px] leading-[18px] text-muted-foreground">
            Generated at {generatedAt}
          </div>
          </>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
