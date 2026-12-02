import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { getAgent } from '../api/agents';
import { listRuns, getRunProgress, pauseRun, resumeRun, cancelRun, injectRunMessage } from '../api/runs';
import { RuntimeBadge } from './RuntimeBadge';
import { RunErrorNotice } from './ErrorNotice';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent } from './ui/card';
import { Textarea } from './ui/textarea';
import { useDrawerContext } from './DrawerContext';
import { apiErrorMessage } from '../api/operatorSession';
import { useWebSocketContext } from './Layout';
import { eventLabel } from '../utils/eventLabels';
import { formatClock, formatTimestamp } from '../utils/formatTime';
import { isRunLifecycleEvent } from '../utils/wsEvents';
import { sanitizeTechnicalText } from '../utils/reference';
import type { Agent, AgentHealthStatus, Run } from '../types';

/* -------------------------------------------------------------------------- */
/*  Types & helpers                                                           */
/* -------------------------------------------------------------------------- */

interface StreamLine {
  id: string;
  ts: string;
  tag: 'read' | 'edit' | 'run' | 'ok' | 'warn' | 'err' | 'think' | 'answer' | 'tool_call' | 'tool_result';
  msg: string;
  // run.progress identity (REST backlog rows and live WS frames alike): `seq` used to
  // dedupe a re-delivered frame against the backlog, and stays the fallback identity
  // for a row with no part id.
  seq?: number;
  // The part this line observes. A growing answer arrives as several observations with
  // one partId and increasing seq, and they all belong to THIS line (issue #103).
  partId?: string | null;
  // The run the observation belongs to: two runs of one agent must never merge their
  // parts into one line, so the part key is always run-scoped.
  runId?: string;
  // The merge key of a progress line (see progressKeyOf). Present ONLY on progress
  // lines, which is what keeps a lifecycle line out of the part merge.
  progressKey?: string;
  // The observation's whole content, as received. `detail` may be a display-truncated
  // view of it for live summaries; a persisted ANSWER/THINKING observation is rendered
  // whole. The merge compares THIS so a bounded live frame cannot look "fuller" than
  // the persisted row of the same part.
  content?: string;
  detail?: {
    toolName?: string;
    toolArgs?: string;
    toolResult?: string;
    thinking?: string;
    answer?: string;
    skills?: string[];
  };
}

interface FileTouch {
  op: 'read' | 'edit' | 'add';
  path: string;
  delta?: string;
}

const HEALTH_LABEL: Record<AgentHealthStatus, string> = {
  HEALTHY: 'Registered',
  DEGRADED: 'Degraded',
  UNHEALTHY: 'Unhealthy',
  RETIRED: 'Retired',
};

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 0 || !parts[0]) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function fmtTime(d: string | Date): string {
  const dt = typeof d === 'string' ? new Date(d) : d;
  return formatClock(dt, true);
}

// Task 6: single mapping used by BOTH the REST backlog replay and the live
// run.progress fold, so replayed history and live frames render identically.
// TOLERANT: WS frames omit null toolName and carry no id/createdAt; REST rows
// carry both.
//
// The kind table mirrors RunProgressEvent.Kind (act-common). THINKING is what the
// model works out, ANSWER is what it says back — issue #103: the assistant's
// reply used to arrive as THINKING and was rendered under the think affordance.
// A kind missing here falls back to 'warn', so an unmapped new kind is loud, not
// silently styled as something it is not.
const PROGRESS_TAG: Record<string, StreamLine['tag']> = {
  THINKING: 'think',
  ANSWER: 'answer',
  TOOL_CALL: 'run',
  TOOL_RESULT: 'ok',
  ERROR: 'err',
};

function truncate(text: string): string {
  return text.length > 200 ? text.slice(0, 200) + '...' : text;
}

function progressToEntry(
  p: {
    kind: string; content: string; toolName?: string | null; createdAt?: string;
    seq?: number; partId?: string | null; runId?: string; id?: string;
  },
): StreamLine {
  const kind = String(p.kind ?? '');
  const content = String(p.content ?? '');
  const tag: StreamLine['tag'] = PROGRESS_TAG[kind] ?? 'warn';
  return {
    // A later observation of one part keeps THIS element (the merge below reuses the
    // id of the line it replaces), so the React key never changes mid-answer and the
    // line cannot flicker to empty or remount.
    id: p.id ?? (p.partId
      ? `prog-part-${p.runId ?? ''}-${p.partId}`
      : `prog-${p.seq ?? 'na'}-${p.createdAt ?? Math.random().toString(36).slice(2, 8)}`),
    ts: fmtTime(p.createdAt || new Date()),
    tag,
    msg: `${eventLabel('run.progress')} · ${kind.toLowerCase()}`,
    seq: p.seq,
    partId: p.partId ?? null,
    runId: p.runId,
    progressKey: progressKeyOf(p),
    content,
    detail: {
      // The persisted observation is the whole answer/thinking text, so the detail
      // block renders it whole (the stream is a fixed-height scroll area). Truncating
      // here made a multi-KB answer unreadable while the row held all of it.
      thinking: kind === 'THINKING' && content ? content : undefined,
      answer: kind === 'ANSWER' && content ? content : undefined,
      toolName: p.toolName ?? undefined,
      toolResult: kind === 'TOOL_RESULT' && content ? content : undefined,
    },
  };
}

/**
 * The identity a progress line is merged on: the part it observed, and — only when the
 * core reported no part id (a pre-V74 row, or a part the wire never named) — its seq.
 * Always run-scoped, so two runs of one agent never merge into one line.
 */
function progressKeyOf(p: { runId?: string; partId?: string | null; seq?: number }): string {
  const run = p.runId ?? '';
  return p.partId ? `part:${run}:${p.partId}` : `seq:${run}:${p.seq ?? 'na'}`;
}

/**
 * Merge progress observations into the stream, in place. Issue #103: the pump re-emits
 * a part when its content changes or it finishes, so one answer arrives as several
 * observations sharing a `partId` with increasing `seq`. They belong to ONE line: the
 * newer observation replaces the older content and keeps the position (and the React
 * key) of the first time that part appeared. An observation that is not newer than the
 * line already on screen changes nothing, so a re-delivered frame can neither duplicate
 * nor blank a line.
 *
 * Only lines carrying a `progressKey` are ever matched, so a lifecycle line can never
 * be mistaken for an observation of a part.
 *
 * The live WS frame is deliberately bounded (500 chars + '...') while the persisted
 * backlog row is the whole observation, and the two can arrive in either order. So
 * "newest" alone is not enough: between two observations of one part the FULLER
 * content wins, and the line remembers the higher seq. A bounded live frame therefore
 * never erases the fuller backlog line, and a late (older) backlog row still completes
 * a line first seen through its bounded live frame.
 *
 * `placement` says where a part that is not on screen yet goes: a live frame appends at
 * the tail, a replayed backlog row prepends, because it is older history.
 */
function mergeProgressLines(
  prev: StreamLine[],
  incoming: StreamLine[],
  placement: 'append' | 'prepend',
): StreamLine[] {
  const merged = prev.slice();
  const added: StreamLine[] = [];
  const keyOf = (l: StreamLine) => l.progressKey;
  for (const line of incoming) {
    const key = keyOf(line);
    const at = merged.findIndex((l) => key && keyOf(l) === key);
    if (at < 0) {
      const dupInBatch = added.findIndex((l) => key && keyOf(l) === key);
      if (dupInBatch < 0) {
        added.push(line);
      } else {
        // Two observations of one part inside the same batch: same rule, in place.
        const combined = preferFullerObservation(added[dupInBatch], line);
        if (combined) added[dupInBatch] = combined;
      }
      continue;
    }
    const combined = preferFullerObservation(merged[at], line);
    if (combined) merged[at] = combined;
  }
  return (placement === 'append' ? [...merged, ...added] : [...added, ...merged]).slice(-60);
}

/** The whole content an observation carries (see StreamLine.content). */
function contentOf(line: StreamLine): string {
  return line.content ?? line.detail?.toolResult ?? line.detail?.answer ?? line.detail?.thinking ?? '';
}

/**
 * One part's line keeps its identity and position across every observation of that
 * part. The observation with the fuller content supplies the text; the newer one
 * supplies the line's metadata (time, kind label); the line remembers the higher seq.
 * Returns null when the line already holds everything the incoming observation has,
 * so a re-delivered frame changes nothing.
 */
function preferFullerObservation(existing: StreamLine, incoming: StreamLine): StreamLine | null {
  const existingLen = contentOf(existing).length;
  const incomingLen = contentOf(incoming).length;
  const newer = (incoming.seq ?? 0) > (existing.seq ?? 0);
  if (!newer && incomingLen <= existingLen) return null;
  // The fuller observation supplies the text; on equal length the newer one wins, so a
  // re-emitted part still shows its latest observation. A SHORTER newer frame (the
  // bounded live view) never wins.
  const useIncomingText = incomingLen > existingLen || (newer && incomingLen === existingLen);
  const base = newer ? incoming : existing;
  const text = useIncomingText ? incoming : existing;
  return {
    ...base,
    id: existing.id,
    seq: newer ? incoming.seq : existing.seq,
    content: text.content,
    detail: text.detail,
  };
}

function pickAgentRuns(runs: Run[] | undefined, agentId: string | null): Run[] {
  if (!runs || !agentId) return [];
  // GET /api/v1/runs returns rows unsorted, but the drawer's replay target is
  // the agent's LATEST run — normalise to newest-first here so agentRuns[0] is
  // always the most recent run regardless of backend ordering.
  return runs
    .filter((r) => r.agentId === agentId)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 5);
}

function clampPercent(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

/* -------------------------------------------------------------------------- */
/*  AgentDrawer                                                               */
/* -------------------------------------------------------------------------- */

export function AgentDrawer() {
  const { state, closeAgentDrawer } = useDrawerContext();
  const { open, agentId } = state.agentDrawer;
  const { subscribe, isConnected } = useWebSocketContext();
  const queryClient = useQueryClient();

  const [order, setOrder] = useState('');
  const [stream, setStream] = useState<StreamLine[]>([]);
  // S2: fixed-height stream window with collapse + auto-follow (UX contract).
  const [streamCollapsed, setStreamCollapsed] = useState(false);
  const streamRef = useRef<HTMLDivElement | null>(null);
  // S11: client-side dedupe for pump watermark resets. Seq counters restart per
  // run, so the key must include the runId; clear when the drawer re-opens or
  // switches agent to avoid unbounded growth.
  const seenSeqs = useRef(new Map<string, Set<number>>());

  const agentQuery = useQuery<Agent>({
    queryKey: ['agents', 'detail', agentId],
    queryFn: () => getAgent(agentId as string),
    enabled: open && Boolean(agentId),
    retry: false,
  });

  const runsQuery = useQuery({
    queryKey: ['runs', 'forAgent', agentId],
    queryFn: () => listRuns(),
    enabled: open && Boolean(agentId),
    refetchInterval: open ? 8000 : false,
  });

  const agent = agentQuery.data;
  const agentRuns = useMemo(
    () => pickAgentRuns(runsQuery.data, agentId),
    [runsQuery.data, agentId]
  );
  const activeRun = agentRuns.find(
    (r) => r.status === 'RUNNING' || r.status === 'INITIALIZING' || r.status === 'PAUSED'
  );

  // Task 6 / defect D5: replay target = the run whose persisted progress
  // backlog (GET /runs/{id}/progress) the stream mirrors. Prefer the active run;
  // otherwise the agent's NEWEST run regardless of status, so a run that
  // completed (or failed) between polls still has a reachable history. The
  // previous "remember the last active run id" ref dance is gone: agentRuns[0]
  // is now a stable answer for terminal runs too.
  const replayRun = activeRun ?? agentRuns[0] ?? null;
  const replayRunId = replayRun?.id ?? null;
  const lastFetchedRunRef = useRef<string | null>(null);
  const lastStreamAgentRef = useRef<string | null>(null);

  useEffect(() => {
    // Closed drawer: leave the buffer untouched. History must survive a
    // close/reopen (it is re-seeded from the persisted backlog below); only an
    // agent switch wipes it.
    if (!open || !agentId) {
      return;
    }
    if (lastStreamAgentRef.current !== agentId) {
      // Agent switch: wipe the previous agent's history + re-arm dedupe.
      lastStreamAgentRef.current = agentId;
      lastFetchedRunRef.current = null;
      seenSeqs.current.clear();
      setStream([]);
    }
    const runId = replayRunId;
    if (!runId) return;
    const rk = String(runId);
    if (lastFetchedRunRef.current !== rk) {
      // New replay target: re-arm the runId+seq watermark so the replayed rows
      // and live frames dedupe against the same watermark.
      lastFetchedRunRef.current = rk;
      seenSeqs.current.clear();
    }
    let cancelled = false;
    const markSeqSeen = (runKey: string, seq: number | null | undefined) => {
      if (seq == null) return;
      let seen = seenSeqs.current.get(runKey);
      if (!seen) {
        seen = new Set<number>();
        seenSeqs.current.set(runKey, seen);
      }
      seen.add(seq);
    };
    // Defect D5: this runs on EVERY open (not just the first one for a run) so
    // a reopened drawer re-seeds from the persisted backlog — including for a
    // run that has already completed.
    getRunProgress(runId)
      .then((backlog) => {
        if (cancelled) return;
        // Review fix: MERGE, never replace — live frames folded while the fetch
        // was in flight must survive backlog resolution. Issue #103: the backlog is
        // the ordered log of OBSERVATIONS, so several rows can name one part; the
        // merge collapses them into that part's line and puts a part that is not on
        // screen yet in front of the live tail (it is older history). On reopen the
        // same rows are already on screen with the same seq, so they change nothing.
        setStream((prev) => mergeProgressLines(
          prev,
          backlog.map((p) => progressToEntry(p)),
          'prepend',
        ));
        // Re-arm the runId+seq watermark so subsequent live frames dedupe
        // against the replayed backlog rows too (existing S11 pattern).
        backlog.forEach((p) => markSeqSeen(rk, p.seq));
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('[drawer] progress backlog fetch failed');
        // Review fix: surface the failure in the stream itself — a silent
        // console.warn leaves the operator staring at an unexplained gap.
        setStream((prev) => [
          ...prev.slice(-59),
          {
            id: `err-${Date.now()}`,
            ts: fmtTime(new Date()),
            tag: 'think',
            msg: 'History unavailable: ' + apiErrorMessage(err, 'fetch failed'),
          },
        ]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, agentId, replayRunId]);

  // Task 6: fold WS events via subscribe — every frame is delivered to the
  // handler (no polling drops) + invalidate queries for real-time updates.
  // Cleanup is the returned unsubscribe.
  useEffect(() => {
    if (!open || !agentId) return;
    const sub = subscribe((event) => {
      const payload = event.payload ?? {};
      const matchAgent =
        payload.agentId === agentId ||
        payload['agent_id'] === agentId ||
        payload.resourceId === agentId;
      if (!matchAgent) return;

      if (isRunLifecycleEvent(event.type)) {
        queryClient.invalidateQueries({ queryKey: ['runs'] });
      }
      if (event.type === 'run.progress') {
        // S11: render pump fragments by kind; dedupe by runId+seq.
        const seq = Number(payload.seq ?? -1);
        const runKey = String(payload.runId ?? '');
        if (seq >= 0 && runKey) {
          let seen = seenSeqs.current.get(runKey);
          if (!seen) {
            seen = new Set<number>();
            seenSeqs.current.set(runKey, seen);
          }
          if (seen.has(seq)) return;
          seen.add(seq);
        }
        const pLn = progressToEntry({
          kind: String(payload.kind ?? ''),
          content: String(payload.content ?? ''),
          toolName: (payload.toolName as string) ?? undefined,
          seq,
          // The part this frame observed. Without it a grown answer would append a
          // second line; with it the frame replaces its own line (issue #103).
          partId: (payload.partId as string | undefined) ?? null,
          runId: runKey || undefined,
          createdAt: event.timestamp,
        });
        // Issue #103: a later observation of a part already on screen updates that
        // line in place, keeping where the part first appeared; a new part appends.
        setStream((prev) => mergeProgressLines(prev, [pLn], 'append'));
        return;
      }

      const tag: StreamLine['tag'] =
        event.type.includes('error') || event.type.includes('fail')
          ? 'err'
          : event.type.includes('warn')
          ? 'warn'
          : event.type.includes('tool')
          ? 'run'
          : event.type.includes('complete')
          ? 'ok'
          : event.type.includes('iteration')
          ? 'run'
          : 'think';

      // Build a more descriptive message with enhanced observability
      let detail = '';
      const lineDetail: StreamLine['detail'] = {};
      if (event.type === 'run.iteration') {
        const thinking = payload.thinking as string | undefined;
        const toolCalls = payload.toolCalls as Array<{name:string;arguments:string;result:string}> | undefined;
        const skills = payload.skills as string[] | undefined;
        detail = `iter ${payload.iteration}/${payload.maxIterations}`;
        if (thinking) lineDetail.thinking = thinking.length > 200 ? thinking.slice(0,200)+'...' : thinking;
        if (toolCalls?.length) {
          const tc = toolCalls[0];
          lineDetail.toolName = tc.name;
          lineDetail.toolArgs = tc.arguments?.length > 100 ? tc.arguments.slice(0,100)+'...' : tc.arguments;
          lineDetail.toolResult = tc.result?.length > 200 ? tc.result.slice(0,200)+'...' : tc.result;
          detail += ` · ${tc.name}`;
        }
        if (skills?.length) lineDetail.skills = skills;
      } else if (event.type === 'run.completed') {
        detail = `status: ${payload.status}`;
        if (payload.finalOutput) {
          const out = String(payload.finalOutput);
          detail += ` — ${out.length > 80 ? out.slice(0, 80) + '...' : out}`;
        }
      } else if (event.type === 'run.started') {
        detail = 'run started';
      } else if (typeof payload.action === 'string') {
        detail = payload.action;
      }

      const ln: StreamLine = {
        id: `${event.timestamp}-${Math.random().toString(36).slice(2, 6)}`,
        ts: fmtTime(event.timestamp || new Date()),
        tag,
        msg: `${eventLabel(event.type)}${detail ? ' · ' + detail : ''}`,
        detail: lineDetail,
      };
      setStream((prev) => [...prev.slice(-59), ln]);
    });
    return () => sub.unsubscribe();
  }, [subscribe, open, agentId, agent?.id, activeRun?.id, queryClient]);

  // S2 auto-follow: only chase the tail when the operator is near the bottom,
  // so scrolling back to read history is never interrupted.
  useEffect(() => {
    const el = streamRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    if (nearBottom) el.scrollTop = el.scrollHeight;
  }, [stream]);

  // Derived resources.
  const runtimeMin = activeRun
    ? Math.max(
        0,
        Math.round((Date.now() - new Date(activeRun.createdAt).getTime()) / 60_000)
      )
    : 0;

  // Agent configuration display (replaces hardcoded mock data)
  const agentConfig = useMemo(() => {
    if (!agent?.config) return null;
    if (typeof agent.config === 'object') return agent.config as Record<string, unknown>;
    return null;
  }, [agent?.config]);

  // Files touched — now shows tool usage from active run

  const submitOrder = async () => {
    if (!order.trim() || !agent || !activeRun) return;
    const instruction = order.trim();
    setOrder('');

    // Optimistic local feedback
    const pendingLn: StreamLine = {
      id: `cmd-${Date.now()}`,
      ts: fmtTime(new Date()),
      tag: 'edit',
      msg: `> Sending order: ${instruction}`,
    };
    setStream((prev) => [...prev.slice(-59), pendingLn]);

    try {
      const result = await injectRunMessage(activeRun.id, instruction);
      const okLn: StreamLine = {
        id: `cmd-ok-${Date.now()}`,
        ts: fmtTime(new Date()),
        tag: 'ok',
        msg: `\u2713 Order accepted (turn: ${result.turnNumber})`,
      };
      setStream((prev) => [...prev.slice(-59), okLn]);
    } catch (err: unknown) {
      const anyErr = err as { message?: string };
      const errLn: StreamLine = {
        id: `cmd-err-${Date.now()}`,
        ts: fmtTime(new Date()),
        tag: 'err',
        msg: `\u2717 Order failed: ${sanitizeTechnicalText(anyErr?.message ?? 'unknown error')}`,
      };
      setStream((prev) => [...prev.slice(-59), errLn]);
    }
  };

  const onOrderKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      submitOrder();
    }
  };

  return (
    <>
      {open && (
        <div
          className="agent-drawer-backdrop"
          onClick={closeAgentDrawer}
          aria-hidden="true"
          role="presentation"
        />
      )}
      {/* Wave 2 D4: the drawer keeps its inline shell. `.agent-drawer.open` is
          the DrawerContext Escape guard's hook, so it wears the sheet token
          surfaces (`data-slot="sheet-*"`) rather than mounting a Base UI
          popup — the design's revisit clause allows this. */}
      <aside
        className={`agent-drawer${open ? ' open' : ''} fixed inset-y-0 left-0 z-[110] flex w-[min(430px,94vw)] flex-col border-r border-border bg-card text-card-foreground shadow-2xl transition-transform`}
        data-slot="sheet-content"
        aria-hidden={!open}
        aria-label="Agent live drawer"
      >
        <header
          className="flex items-center gap-2.5 border-b border-border px-4 py-3"
          data-slot="sheet-header"
        >
          <div className="avatar flex size-[38px] shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground">
            {agent ? initials(agent.name) : '··'}
          </div>
          <div className="who min-w-0 flex-1">
            <div className="role text-[11px] tracking-wider text-muted-foreground uppercase">
              {agent
                ? `${agent.role || agent.agentType} · ${agent.model || '—'}`
                : agentQuery.isLoading
                ? 'Loading…'
                : 'Select an agent'}
            </div>
            <h3 className="mt-0.5 truncate text-base font-semibold text-foreground">
              {agent?.name ?? '—'}
            </h3>
            {agent && <RuntimeBadge core={agent.adkProvider} mode={agent.executionMode} />}
          </div>
          {agent && (
            <Badge variant="outline" className="live-pill gap-1.5">
              <span className="dot size-1.5 rounded-full bg-success" />
              <span>{HEALTH_LABEL[agent.healthStatus]}</span>
            </Badge>
          )}
          <div
            className="close cursor-pointer rounded-md px-2 py-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={closeAgentDrawer}
            role="button"
            aria-label="Close"
          >
            ✕
          </div>
        </header>

        <div className="ad-body min-h-0 flex-1 overflow-y-auto px-4 pt-3.5 pb-3">
          {agentQuery.isLoading && (
            <div className="loading-spinner py-5">
              <div className="spinner" />
              <span>Loading agent…</span>
            </div>
          )}

          {agentQuery.isError && !agentQuery.isLoading && (
            <div className="evidence-error rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              Failed to load agent.
            </div>
          )}

          {agent && (
            <>
              {/* Now-task / active run */}
              {activeRun ? (
                <Card size="sm" className="now-task">
                  <CardContent>
                    <div className="lbl text-[10.5px] tracking-wider text-primary uppercase">
                      Active Run
                    </div>
                    <div className="ttl mt-0.5 mb-1 text-[13.5px] font-semibold text-foreground">
                      {activeRun.promptSeed?.trim()
                        ? activeRun.promptSeed.trim().slice(0, 80)
                        : `Untitled run · started ${formatTimestamp(activeRun.createdAt)}`}
                    </div>
                    <div className="meta flex items-center gap-2 text-[11px] text-muted-foreground">
                      <span className="pill dev">{activeRun.status}</span>
                      <span>{activeRun.iterationCount} turns</span>
                      <span className="ml-auto">{runtimeMin}m elapsed</span>
                    </div>
                  </CardContent>
                </Card>
              ) : (
                <Card size="sm" className="now-task opacity-70">
                  <CardContent>
                    <div className="lbl text-[10.5px] tracking-wider text-primary uppercase">
                      Status
                    </div>
                    <div className="ttl mt-0.5 text-[13.5px] font-semibold text-foreground">
                      Idle — awaiting work
                    </div>
                  </CardContent>
                </Card>
              )}

              {/* Run Result / failure (defect D5): keyed on the REPLAYED run,
                  so a completed or failed run's output is visible too — the
                  old gate (activeRun.status === 'COMPLETED') was unreachable
                  because activeRun only ever holds RUNNING/INITIALIZING/PAUSED. */}
              {replayRun?.finalOutput && (
                <>
                  <div className="section-h text-[11px] tracking-wider text-success uppercase">
                    Run Result
                  </div>
                  <div className="evidence-body mb-3 max-h-[300px] overflow-y-auto rounded-lg border border-success/20 bg-success/10 px-3.5 py-3 text-[13px] leading-relaxed whitespace-pre-wrap">
                    {replayRun.finalOutput}
                  </div>
                </>
              )}
              {replayRun?.errorMessage && (
                <>
                  <div className="section-h text-[11px] tracking-wider text-destructive uppercase">
                    Run Failed
                  </div>
                  <div className="evidence-error mb-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-3 text-xs">
                    <RunErrorNotice
                      message={replayRun.errorMessage}
                      surface={replayRun.errorSurface}
                      code={replayRun.errorCode}
                    />
                  </div>
                </>
              )}

              {/* Live activity stream (S2: fixed window + collapse + auto-follow) */}
              <div className="section-h flex items-center gap-2 text-[11px] tracking-wider text-muted-foreground uppercase">
                Live Activity Stream
                <span className="winbadge rounded-md border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] tracking-normal normal-case">
                  window · last 60 lines · auto-follow
                </span>
                <span className="flex-1" />
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  className="tgl"
                  onClick={() => setStreamCollapsed((v) => !v)}
                >
                  {streamCollapsed ? '▸ expand' : '▾ collapse'}
                </Button>
              </div>
              <div
                className={`stream overflow-y-auto rounded-lg border border-border bg-muted/20 p-2 font-mono text-[11px]${streamCollapsed ? ' collapsed' : ''}`}
                ref={streamRef}
              >
                {stream.length === 0 ? (
                  <div className="ln flex flex-wrap gap-2">
                    <span className="ts text-muted-foreground/70">{fmtTime(new Date())}</span>
                    <span className="tag think rounded bg-muted px-1.5 text-[10px] font-bold tracking-wide">
                      idle
                    </span>
                    <span className="msg caret text-foreground" />
                  </div>
                ) : (
                  stream.map((ln, idx) => (
                    <div
                      key={ln.id}
                      className={`ln flex flex-wrap gap-2${idx === stream.length - 1 ? ' new' : ''}`}
                    >
                      <span className="ts text-muted-foreground/70">{ln.ts}</span>
                      <span className={`tag ${ln.tag} rounded bg-muted px-1.5 text-[10px] font-bold tracking-wide`}>
                        {ln.tag.toUpperCase()}
                      </span>
                      <span className="msg break-words text-foreground">{ln.msg}</span>
                      {ln.detail && (ln.detail.thinking || ln.detail.answer || ln.detail.toolName || ln.detail.toolResult || ln.detail.skills) && (
                        <div className="ln-detail my-1 ml-2 w-full text-[10.5px] text-muted-foreground">
                          {ln.detail.thinking && <div className="think whitespace-pre-wrap break-words text-accent-foreground">{ln.detail.thinking}</div>}
                          {ln.detail.answer && <div className="answer whitespace-pre-wrap break-words text-foreground">{ln.detail.answer}</div>}
                          {ln.detail.toolName && (
                            <div className="tool mt-0.5 break-words text-primary">⚙ {ln.detail.toolName}{ln.detail.toolArgs ? ` · ${ln.detail.toolArgs}` : ''}</div>
                          )}
                          {ln.detail.toolResult && <div className="res mt-1 ml-3 break-words text-success">✓ {ln.detail.toolResult}</div>}
                          {ln.detail.skills && ln.detail.skills.length > 0 && (
                            <div className="skills mt-0.5 text-muted-foreground">skills: {ln.detail.skills.join(', ')}</div>
                          )}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>

              {/* Resource grid */}
              <div className="section-h text-[11px] tracking-wider text-muted-foreground uppercase">
                Resources
              </div>
              <div className="resgrid grid grid-cols-2 gap-2">
                <div className="res green rounded-lg border border-border bg-muted/20 p-2.5">
                  <div className="l text-[10.5px] tracking-wider text-muted-foreground uppercase">
                    Active runs
                  </div>
                  <div className="v text-base font-semibold text-foreground">
                    {agentRuns.filter((r) => r.status === 'RUNNING').length}
                  </div>
                  <div className="sub text-[10.5px] text-muted-foreground">total {agentRuns.length}</div>
                  <div className="bar mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
                    <i
                      className="block h-full rounded-full bg-success"
                      style={{ width: `${clampPercent(agentRuns.length * 20)}%` }}
                    />
                  </div>
                </div>
                <div className="res amber rounded-lg border border-border bg-muted/20 p-2.5">
                  <div className="l text-[10.5px] tracking-wider text-muted-foreground uppercase">
                    Runtime
                  </div>
                  <div className="v text-base font-semibold text-foreground">{runtimeMin}m</div>
                  <div className="sub text-[10.5px] text-muted-foreground">since current run start</div>
                  <div className="bar mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
                    <i
                      className="block h-full rounded-full bg-warning"
                      style={{ width: `${clampPercent(runtimeMin * 5)}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Assigned Skills */}
              <div className="section-h text-[11px] tracking-wider text-muted-foreground uppercase">
                Assigned Skills
              </div>
              <div className="files grid gap-1.5">
                {agent.skills?.length ? agent.skills.map(s => (
                  <div key={s} className="file flex items-center gap-2 rounded-md border border-border bg-muted/20 px-2 py-1.5 text-xs">
                    <span className="op read rounded bg-primary/15 px-1.5 text-[10px] text-primary">SKILL</span>
                    <span>{s}</span>
                  </div>
                )) : (
                  <div className="file flex items-center gap-2 rounded-md border border-border bg-muted/20 px-2 py-1.5 text-xs">
                    <span className="op read rounded bg-muted px-1.5 text-[10px] text-muted-foreground">--</span>
                    <span>No skills assigned</span>
                  </div>
                )}
              </div>

              {/* Config (collapsed) */}
              <details className="mt-3">
                <summary className="section-h inline cursor-pointer text-[11px] tracking-wider text-muted-foreground uppercase">
                  Config
                </summary>
                <div className="files mt-2 grid gap-1.5">
                  <div className="file flex items-center gap-2 rounded-md border border-border bg-muted/20 px-2 py-1.5 text-xs">
                    <span className="op read rounded bg-primary/15 px-1.5 text-[10px] text-primary">CFG</span>
                    <span>maxToolCallRounds</span>
                    <span className="delta ml-auto text-muted-foreground">{String(agentConfig?.maxToolCallRounds ?? '—')}</span>
                  </div>
                  {agentConfig && Object.entries(agentConfig)
                    .filter(([k]) => k !== 'maxToolCallRounds' && k !== 'systemPrompt')
                    .map(([k, v]) => (
                      <div key={k} className="file flex items-center gap-2 rounded-md border border-border bg-muted/20 px-2 py-1.5 text-xs">
                        <span className="op read rounded bg-primary/15 px-1.5 text-[10px] text-primary">CFG</span>
                        <span className="overflow-hidden text-ellipsis">{k}</span>
                        <span className="delta ml-auto text-muted-foreground">{String(v)}</span>
                      </div>
                    ))}
                </div>
              </details>

              {/* Order console */}
              <div className="section-h flex items-center text-[11px] tracking-wider text-muted-foreground uppercase">
                Order Console
                <span className="ml-auto text-[10px] tracking-normal text-muted-foreground normal-case">
                  ⌘ + ↵ to send
                </span>
              </div>
              <div className="order-console mt-2 rounded-lg border border-border bg-muted/20 p-2.5">
                <div className="oc-h mb-1.5 text-[11px] text-muted-foreground">
                  ▶ Send instruction to <span className="ml-1 text-foreground">{agent.name}</span>
                </div>
                <div className="chips mb-2 flex flex-wrap gap-1.5">
                  <Badge
                    variant="outline"
                    className="chip cursor-pointer"
                    onClick={() => setOrder('Focus on the highest-priority task in the queue.')}
                  >
                    🎯 Focus highest priority
                  </Badge>
                  <Badge
                    variant="outline"
                    className="chip cursor-pointer"
                    onClick={() => setOrder('Submit current evidence and request review.')}
                  >
                    🔁 Submit when ready
                  </Badge>
                  <Badge
                    variant="outline"
                    className="chip warn cursor-pointer"
                    onClick={() => setOrder('Pause and wait for review.')}
                  >
                    ⏸ Pause &amp; wait
                  </Badge>
                  <Badge
                    variant="destructive"
                    className="chip danger cursor-pointer"
                    onClick={() => setOrder('Stop work immediately and report state.')}
                  >
                    ⛔ Stop run
                  </Badge>
                </div>
                <div className="order-row flex items-end gap-2">
                  <Textarea
                    aria-label="Order instruction"
                    placeholder="Type a clear instruction…"
                    value={order}
                    onChange={(e) => setOrder(e.target.value)}
                    onKeyDown={onOrderKeyDown}
                    className="min-h-9 flex-1"
                  />
                  <Button
                    variant="default"
                    size="sm"
                    className="send"
                    onClick={submitOrder}
                    disabled={!order.trim() || !activeRun}
                  >
                    Send ▶
                  </Button>
                </div>
              </div>

              {/* Knowledge Space — no entries yet */}
            </>
          )}
        </div>

        <footer
          className="flex gap-2 border-t border-border bg-muted/20 px-4 py-3.5"
          data-slot="sheet-footer"
        >
          <Button
            variant="outline"
            size="sm"
            className="btn warn flex-1"
            disabled={!activeRun || activeRun.status !== 'RUNNING'}
            onClick={() => activeRun && pauseRun(activeRun.id).then(() => queryClient.invalidateQueries({ queryKey: ['runs'] }))}
          >
            ⏸ Pause
          </Button>
          <Button
            variant="default"
            size="sm"
            className="btn primary flex-1"
            disabled={!activeRun || activeRun.status !== 'PAUSED'}
            onClick={() => activeRun && resumeRun(activeRun.id).then(() => queryClient.invalidateQueries({ queryKey: ['runs'] }))}
          >
            ▶ Resume
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="btn danger flex-1"
            disabled={!activeRun || (activeRun.status !== 'RUNNING' && activeRun.status !== 'PAUSED')}
            onClick={() => activeRun && cancelRun(activeRun.id).then(() => queryClient.invalidateQueries({ queryKey: ['runs'] }))}
          >
            ⛔ Stop
          </Button>
          <Button variant="outline" size="sm" className="btn flex-1" onClick={closeAgentDrawer}>
            Close
          </Button>
        </footer>
      </aside>
    </>
  );
}

export default AgentDrawer;
