import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRecentActivity } from '../api/dashboard';
import { useWebSocketContext } from './Layout';
import { Link } from 'react-router-dom';
import { formatTimestamp } from '../utils/formatTime';
import { sanitizeTechnicalText } from '../utils/reference';
import { Card, CardContent } from './ui/card';
import { StateNotice } from './StateNotice';
import { queryPhase } from '../utils/queryState';
import type { ActivityEvent } from '../types';

type ActivityVariant = 'app' | 'blk' | 'qa' | 'night';

function eventVariant(resourceType: string, action: string): ActivityVariant | null {
  const r = resourceType.toLowerCase();
  const a = action.toLowerCase();
  if (r === 'approval' || a.includes('approve')) return 'app';
  if (r === 'run' && (a.includes('fail') || a.includes('block'))) return 'blk';
  if (r === 'knowledge') return 'qa';
  if (a.includes('night') || a.includes('overnight')) return 'night';
  if (a.includes('block') || a.includes('fail')) return 'blk';
  return null;
}

const VARIANT_DOT: Record<ActivityVariant, string> = {
  app: 'bg-success',
  blk: 'bg-destructive',
  qa: 'bg-primary',
  night: 'bg-muted-foreground',
};

function formatTime(iso: string): string {
  return formatTimestamp(iso);
}

/**
 * The audit row's runtime epoch is harness vocabulary: the legacy listener
 * writes "Agent 'X' of type ADK created". Display it as "created" without
 * touching the backend contract those rows are pinned to.
 */
function humanizeDetails(details: string): string {
  return sanitizeTechnicalText(details).replace(/ of type ADK created/gi, ' created');
}

function describe(ev: ActivityEvent): string {
  const subject = ev.resourceType
    ? ev.resourceType.charAt(0).toUpperCase() + ev.resourceType.slice(1)
    : 'Event';
  const action = ev.action ? ev.action.replace(/_/g, ' ') : 'updated';
  const extra = ev.details ? ` — ${humanizeDetails(ev.details).slice(0, 60)}` : '';
  return `${subject} · ${action}${extra}`;
}

export default function ActivityTimeline() {
  const queryClient = useQueryClient();
  const { lastMessage } = useWebSocketContext();

  // S5: relevant WS events refresh the audit feed instantly (polling stays as
  // fallback). High-frequency stream events (run.progress / housekeeping.
  // progress) are NOT persisted, so refetching on them would be a pure storm.
  useEffect(() => {
    if (!lastMessage) return;
    const t = lastMessage.type;
    if (t === 'run.progress' || t === 'housekeeping.progress') return;
    queryClient.invalidateQueries({ queryKey: ['dashboard-activity'] });
  }, [lastMessage, queryClient]);
  const { data: events, isPending, isError, isSuccess } = useQuery({
    queryKey: ['dashboard-activity'],
    queryFn: getRecentActivity,
    refetchInterval: 15000,
  });

  const phase = queryPhase({ data: events, isPending, isError, isSuccess });
  const recent: ActivityEvent[] = (events ?? []).slice(0, 10);

  return (
    <section className="flex flex-col gap-2" id="panel-timeline">
      <h2 className="flex flex-wrap items-baseline gap-2 text-[18px] leading-[26px] font-semibold text-foreground">
        <span>Activity Timeline</span>
        <span className="text-[12px] leading-[18px] font-normal text-muted-foreground">· Recent</span>
      </h2>
      <Card>
        <CardContent>
          {phase === 'loading' && <StateNotice kind="loading" title="Loading activity…" />}
          {phase === 'error' && <StateNotice kind="error" title="Failed to load activity." />}
          {/* A failed refetch keeps the cached audit rows but never claims they
              are current: the stale notice is the only success-adjacent copy. */}
          {phase === 'stale' && (
            <StateNotice kind="stale" title="Refresh failed — showing last known activity." />
          )}
          {/* Quiet copy is only honest after a settled success with no rows. */}
          {phase === 'success' && recent.length === 0 && (
            <div className="flex flex-col items-start gap-1">
              <StateNotice kind="empty" title="No events yet — system is quiet." />
              <Link to="/runs" className="font-medium text-primary hover:underline">Open runs</Link>
            </div>
          )}
          {recent.map((ev, idx) => {
            const variant = eventVariant(ev.resourceType, ev.action);
            return (
              <div
                key={`${ev.timestamp}-${idx}`}
                data-testid="activity-event"
                data-variant={variant ?? undefined}
                className="flex min-w-0 gap-3 border-b border-border/60 py-2 last:border-0"
                title={ev.conversationId ? 'Conversation activity' : undefined}
              >
                <span
                  aria-hidden="true"
                  className={`mt-2 size-1.5 shrink-0 rounded-full ${variant ? VARIANT_DOT[variant] : 'bg-border'}`}
                />
                <div
                  data-activity-time
                  className="w-28 shrink-0 text-[12px] leading-[18px] text-muted-foreground tabular-nums"
                >
                  {formatTime(ev.timestamp)}
                </div>
                <div
                  data-activity-message
                  className="min-w-0 text-[13px] leading-5 break-words text-card-foreground"
                >
                  {describe(ev)}
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </section>
  );
}
