import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronRight,
  OctagonX,
  Pause,
  Play,
  RotateCw,
  Send,
  Square,
  Target,
  X,
} from 'lucide-react';
import { getAgent, retireAgent, updateAgent } from '../api/agents';
import { listRuns, getRunProgress, pauseRun, resumeRun, cancelRun, injectRunMessage } from '../api/runs';
import { listProviders } from '../api/llmProviders';
import { getOrcaCapabilities } from '../api/orcaRuntime';
import { presentError } from '../api/errorPresentation';
import { RuntimeBadge } from './RuntimeBadge';
import { ErrorNotice, RunErrorNotice } from './ErrorNotice';
import {
  EMPTY_ORCA_ROUTING,
  OrcaRoutingFields,
  normalizeOrcaEffort,
  normalizeWorktreeMode,
  type OrcaRoutingValue,
} from './OrcaRoutingFields';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent } from './ui/card';
import { Field } from './ui/field';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { StatusBadge } from './StatusBadge';
import { StateNotice } from './StateNotice';
import { ConfirmDialog } from './ConfirmDialog';
import { useDrawerContext } from './DrawerContext';
import { apiErrorMessage } from '../api/operatorSession';
import { useWebSocketContext } from './Layout';
import { eventLabel } from '../utils/eventLabels';
import { displayAgentRole } from '../utils/agentRole';
import { formatClock, formatTimestamp } from '../utils/formatTime';
import { agentModelLabel } from '../utils/effectiveModel';
import { isRunLifecycleEvent } from '../utils/wsEvents';
import { sanitizeTechnicalText } from '../utils/reference';
import type { Agent, AgentHealthStatus, CreateAgentRequest, LlmProvider, Run } from '../types';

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
/** Token tones for the live-stream tag chips; the tag names stay hooks. */
const STREAM_TAG_TONE: Record<StreamLine['tag'], string> = {
  read: 'bg-primary/15 text-primary',
  edit: 'bg-primary/15 text-primary',
  run: 'bg-primary/15 text-primary',
  answer: 'bg-primary/15 text-primary',
  ok: 'bg-success/15 text-success',
  warn: 'bg-warning/15 text-warning',
  err: 'bg-destructive/15 text-destructive',
  think: 'bg-muted text-muted-foreground',
  tool_call: 'bg-muted text-muted-foreground',
  tool_result: 'bg-muted text-muted-foreground',
};

const PROGRESS_TAG: Record<string, StreamLine['tag']> = {
  THINKING: 'think',
  ANSWER: 'answer',
  TOOL_CALL: 'run',
  TOOL_RESULT: 'ok',
  ERROR: 'err',
};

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

/** The stop gate's own run authority: only a live RUNNING/PAUSED run can be stopped. */
function isStoppableRun(run: Run | undefined): boolean {
  return Boolean(run && (run.status === 'RUNNING' || run.status === 'PAUSED'));
}

/* -------------------------------------------------------------------------- */
/*  AgentDrawer                                                               */
/* -------------------------------------------------------------------------- */

/** Accepts the object form or the JSON text the agents API may serve. */
export function parseAgentConfig(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Not JSON: there is no configuration to show.
    }
  }
  return null;
}

export function AgentDrawer() {
  const { state, closeAgentDrawer } = useDrawerContext();
  const { open, agentId } = state.agentDrawer;
  const { subscribe } = useWebSocketContext();
  const queryClient = useQueryClient();

  const [order, setOrder] = useState('');
  const [stream, setStream] = useState<StreamLine[]>([]);
  // S2: fixed-height stream window with collapse + auto-follow (UX contract).
  const [streamCollapsed, setStreamCollapsed] = useState(false);
  // Task 10 review (Medium): the destructive stop is gated behind an explicit
  // confirmation that PINS the run it was opened for. A refetch can end that run
  // or swap in a newer one while the dialog is open, so Confirm must resolve the
  // pinned id — never `activeRun`, which by then may name a different run.
  const [stopTarget, setStopTarget] = useState<{ runId: string; label: string } | null>(null);
  const [confirmRetire, setConfirmRetire] = useState(false);
  const [retireError, setRetireError] = useState<unknown | null>(null);
  const [retiring, setRetiring] = useState(false);
  const [editingRouting, setEditingRouting] = useState(false);
  const [routing, setRouting] = useState<OrcaRoutingValue>(EMPTY_ORCA_ROUTING);
  const [editModel, setEditModel] = useState('');
  const [routingError, setRoutingError] = useState<unknown | null>(null);
  const streamRef = useRef<HTMLDivElement | null>(null);
  // S11: client-side dedupe for pump watermark resets. Seq counters restart per
  // run, so the key must include the runId; clear when the drawer re-opens or
  // switches agent to avoid unbounded growth.
  const seenSeqs = useRef(new Map<string, Set<number>>());

  // Task 10 focus contract (mirrors TaskDrawer/Task 7): opening moves focus to the
  // agent heading (the first thing worth reading), closing returns it to the
  // opener; if the opener is gone, the close control is the fallback. The opener
  // is captured before the programmatic focus so a dialog-like open cannot capture
  // its own heading. The target can change while open (a queue row names another
  // agent), so the opener is re-captured for the new selection.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  useLayoutEffect(() => {
    if (!open) return;
    wasOpenRef.current = true;
    const active = document.activeElement;
    const drawerEl = headingRef.current?.closest('.agent-drawer.open');
    if (
      active instanceof HTMLElement
      && active !== document.body
      && !(drawerEl && drawerEl.contains(active))
    ) {
      openerRef.current = active;
    }
    const raf = requestAnimationFrame(() => {
      const heading = headingRef.current;
      if (!heading) return;
      // A late frame yields to an already-focused control inside the drawer so a
      // draft typed in the order console is never pulled out from under the caret.
      const drawer = heading.closest('.agent-drawer.open');
      const current = document.activeElement;
      if (
        drawer
        && current instanceof HTMLElement
        && current !== drawer
        && current !== heading
        && drawer.contains(current)
      ) {
        return;
      }
      heading.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open, agentId]);

  // Closing restores the opener (or the close control when it left the DOM). One
  // microtask later wins over React's post-commit focus restoration.
  useLayoutEffect(() => {
    if (open) return;
    if (!wasOpenRef.current) return;
    wasOpenRef.current = false;
    const opener = openerRef.current;
    openerRef.current = null;
    const target = opener?.isConnected ? opener : closeRef.current;
    queueMicrotask(() => {
      if (target?.isConnected) target.focus();
    });
  }, [open]);

  // Unmounting mid-drawer still returns the operator to the trigger.
  useEffect(() => () => {
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener?.isConnected) opener.focus();
  }, []);

  // Closing the drawer drops any pending stop gate (and its pinned run), so it
  // cannot re-open over the next selection.
  useEffect(() => {
    if (!open) setStopTarget(null);
  }, [open]);

  // Focus starts inside the drawer (the heading), and DrawerContext deliberately
  // ignores Escape that originates inside it. Keep Escape working for the drawer
  // itself without stealing the key from the order draft or from the stop dialog
  // stacked on top.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const drawer = document.querySelector('.agent-drawer.open');
      const target = e.target instanceof Node ? e.target : null;
      if (!drawer || !target || !drawer.contains(target)) return;
      if (document.querySelector('.modal-overlay, .modal.open')) return;
      if (
        target instanceof Element &&
        target.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        return;
      }
      closeAgentDrawer();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, closeAgentDrawer]);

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

  const { data: orcaCapabilities } = useQuery({
    queryKey: ['orca-capabilities'],
    queryFn: () => getOrcaCapabilities(false),
    enabled: open && editingRouting,
    retry: false,
  });

  const { data: llmProviders } = useQuery({
    queryKey: ['llm-providers'],
    queryFn: listProviders,
    enabled: open && editingRouting,
    retry: false,
  });

  useEffect(() => {
    setEditingRouting(false);
    setRoutingError(null);
    setConfirmRetire(false);
    setRetireError(null);
  }, [open, agentId]);

  const saveRoutingMutation = useMutation({
    mutationFn: ({ id, req }: { id: string; req: Partial<CreateAgentRequest> }) =>
      updateAgent(id, req),
    onSuccess: (updated: Agent, variables) => {
      queryClient.setQueryData(['agents', 'detail', variables.id], updated);
      void queryClient.invalidateQueries({ queryKey: ['agents'] });
      setRoutingError(null);
      setEditingRouting(false);
    },
    onError: (err: unknown) => setRoutingError(err),
  });

  const agent = agentQuery.data;
  const llmProvidersForLabel = llmProviders
    ?? queryClient.getQueryData<LlmProvider[]>(['llm-providers']);
  const displayModelLabel = agent ? agentModelLabel(agent, llmProvidersForLabel, '—') : '—';
  const canRetire = Boolean(
    agent
    && agent.name?.trim().toLowerCase() !== 'aria'
    && agent.healthStatus !== 'RETIRED',
  );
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

  // Agent configuration display (replaces hardcoded mock data).
  // CREW-F12: the API can serve `config` as a JSON string (the persisted column
  // is text), so parse it instead of rendering every value as "—".
  const agentConfig = useMemo(() => parseAgentConfig(agent?.config), [agent?.config]);

  const openRoutingEditor = () => {
    if (!agent) return;
    setRouting({
      orcaAgentId: agent.orcaAgentId ?? '',
      orcaModelId: agent.orcaModelId ?? '',
      orcaEffort: normalizeOrcaEffort(agent.orcaEffort),
      worktreeMode: normalizeWorktreeMode(agent.worktreeMode),
      worktreeSelector: agent.worktreeSelector ?? '',
    });
    setEditModel(agent.model ?? '');
    setRoutingError(null);
    setEditingRouting(true);
  };

  const saveRouting = () => {
    const id = agentId;
    if (!id) return;
    setRoutingError(null);
    const selector = routing.worktreeMode === 'EPHEMERAL' ? '' : routing.worktreeSelector.trim();
    saveRoutingMutation.mutate({
      id,
      req: {
        model: editModel.trim(),
        orcaAgentId: routing.orcaAgentId.trim(),
        orcaModelId: routing.orcaModelId.trim(),
        orcaEffort: routing.orcaEffort,
        worktreeMode: routing.worktreeMode,
        worktreeSelector: selector,
      },
    });
  };

  const confirmRetireAgent = async () => {
    setConfirmRetire(false);
    const target = agent;
    if (!target || !canRetire) return;
    setRetiring(true);
    setRetireError(null);
    try {
      await retireAgent(target.id);
      void queryClient.invalidateQueries({ queryKey: ['agents'] });
      closeAgentDrawer();
    } catch (err) {
      setRetireError(err);
    } finally {
      setRetiring(false);
    }
  };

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
      // Task 10: the operator sees the acknowledgement and the turn, never a raw
      // internal message id in the stream.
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

  // Task 10: only the confirmation's Confirm reaches the stop mutation. The gate
  // keeps the same cancelRun authority — the UI guard adds no new backend
  // permission and never reports a stop before the request is sent.
  //
  // Review (Medium): Confirm resolves the PINNED run, not `activeRun`. If the
  // pinned run ended (or a newer run took over the active slot) while the dialog
  // was open, the gate closes without cancelling anything and the stream says so
  // — the operator is never told a different run was stopped, and no stop is
  // silently swallowed.
  const confirmStop = () => {
    const target = stopTarget;
    setStopTarget(null);
    if (!target) return;
    const current = agentRuns.find((r) => r.id === target.runId);
    if (!isStoppableRun(current)) {
      setStream((prev) => [
        ...prev.slice(-59),
        {
          id: `stop-skip-${Date.now()}`,
          ts: fmtTime(new Date()),
          tag: 'warn',
          msg: `Stop not sent: "${target.label}" is no longer stoppable (${current?.status ?? 'no longer reported'}). Nothing was cancelled.`,
        },
      ]);
      return;
    }
    cancelRun(target.runId)
      .then(() => queryClient.invalidateQueries({ queryKey: ['runs'] }))
      .catch((err: unknown) => {
        setStream((prev) => [
          ...prev.slice(-59),
          {
            id: `stop-err-${Date.now()}`,
            ts: fmtTime(new Date()),
            tag: 'err',
            msg: `Stop failed: ${apiErrorMessage(err, 'request failed')}`,
          },
        ]);
      });
  };

  const stopTargetRun = stopTarget
    ? agentRuns.find((r) => r.id === stopTarget.runId)
    : undefined;
  const stopTargetStoppable = isStoppableRun(stopTargetRun);

  return (    <>
      {open && (
        <div
          className="agent-drawer-backdrop"
          onClick={closeAgentDrawer}
          aria-hidden="true"
          role="presentation"
        />
      )}
      {/* Wave 2 D4 / Task 10: the drawer keeps its inline shell. `.agent-drawer.open`
          is the DrawerContext Escape guard's hook, so it wears the sheet token
          surfaces (`data-slot="sheet-*"`) rather than mounting a Base UI popup —
          the design's revisit clause allows this. */}
      <aside
        className={`agent-drawer${open ? ' open' : ''} fixed inset-y-0 left-0 z-[110] flex w-[min(430px,94vw)] flex-col border-r border-border bg-card text-card-foreground shadow-2xl transition-transform`}
        data-slot="sheet-content"
        aria-hidden={!open}
        inert={!open}
        aria-label="Agent live drawer"
      >
        <header
          className="flex items-center gap-2.5 border-b border-border px-4 py-3"
          data-slot="sheet-header"
        >
          {/* C16 identity tile: initials are decorative (the name follows), and the
              legacy `.avatar` gradient/glow recipe is deliberately not worn. */}
          <div
            className="flex size-[38px] shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground"
            data-slot="avatar"
            aria-hidden="true"
          >
            {agent ? initials(agent.name) : '··'}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[12px] leading-[18px] tracking-wider text-muted-foreground uppercase">
              {agent
                ? `${displayAgentRole(agent, 'Agent')} · ${displayModelLabel}`
                : agentQuery.isLoading
                ? 'Loading…'
                : 'Select an agent'}
            </div>
            <h3
              ref={headingRef}
              tabIndex={-1}
              className="mt-0.5 line-clamp-2 break-words text-[18px] leading-[26px] font-semibold text-foreground"
              title={agent ? agent.name?.trim() || undefined : undefined}
            >
              {agent ? (agent.name?.trim() || 'Unknown agent') : '—'}
            </h3>
            {agent && <RuntimeBadge core={agent.adkProvider} mode={agent.executionMode} />}
          </div>
          {agent && (
            <StatusBadge
              status={!agent.lastProbedAt && agent.healthStatus === 'HEALTHY'
                ? 'NOT_CHECKED'
                : agent.healthStatus}
            />
          )}
          <button
            ref={closeRef}
            type="button"
            className="close ml-auto inline-flex min-h-11 min-w-11 items-center justify-center rounded-sm p-2 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            onClick={closeAgentDrawer}
            aria-label="Close"
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </header>

        <div className="ad-body min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {agentQuery.isLoading && <StateNotice kind="loading" title="Loading agent…" />}

          {agentQuery.isError && !agentQuery.isLoading && (
            <StateNotice kind="error" title="Failed to load agent." />
          )}

          {agent && (
            <>
              {/* Now-task / active run */}
              {activeRun ? (
                <Card size="sm" className="now-task rounded-lg mt-0 border border-primary/30 bg-primary/10">
                  <CardContent>
                    <div className="text-[12px] leading-[18px] tracking-wider text-primary uppercase">
                      Active Run
                    </div>
                    <div
                      className="mt-0.5 mb-1 line-clamp-2 break-words text-sm leading-[22px] font-semibold text-foreground"
                      title={activeRun.promptSeed?.trim() || undefined}
                    >
                      {activeRun.promptSeed?.trim()
                        ? activeRun.promptSeed.trim()
                        : `Untitled run · started ${formatTimestamp(activeRun.createdAt)}`}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[12px] leading-[18px] text-muted-foreground">
                      <StatusBadge status={activeRun.status} />
                      <span className="tabular-nums">
                        Iter {activeRun.iterationCount} / {activeRun.maxIterations}
                      </span>
                      <span className="ml-auto tabular-nums">{runtimeMin}m elapsed</span>
                    </div>
                  </CardContent>
                </Card>
              ) : (
                <Card size="sm" className="now-task rounded-lg mt-0 border border-primary/30 bg-primary/10 opacity-70">
                  <CardContent>
                    <div className="text-[12px] leading-[18px] tracking-wider text-primary uppercase">
                      Status
                    </div>
                    <div className="mt-0.5 text-sm leading-[22px] font-semibold text-foreground">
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
                  <div className="section-h text-[12px] leading-[18px] tracking-wider text-success uppercase">
                    Run Result
                  </div>
                  <div className="evidence-body mb-3 max-h-[300px] overflow-y-auto rounded-md border border-success/20 bg-success/10 px-3.5 py-3 text-sm leading-[22px] whitespace-pre-wrap break-words">
                    {replayRun.finalOutput}
                  </div>
                </>
              )}
              {replayRun?.errorMessage && (
                <>
                  <div className="section-h text-[12px] leading-[18px] tracking-wider text-destructive uppercase">
                    Run Failed
                  </div>
                  <div className="mb-3 rounded-md border border-destructive/30 bg-destructive/10 px-3.5 py-3 text-sm leading-[22px]">
                    <RunErrorNotice
                      message={replayRun.errorMessage}
                      surface={replayRun.errorSurface}
                      code={replayRun.errorCode}
                    />
                  </div>
                </>
              )}

              {/* Live activity stream (S2: fixed window + collapse + auto-follow) */}
              <div className="section-h flex items-center gap-2 text-[12px] leading-[18px] tracking-wider text-muted-foreground uppercase">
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
                  {streamCollapsed ? (
                    <ChevronRight aria-hidden="true" />
                  ) : (
                    <ChevronDown aria-hidden="true" />
                  )}
                  {streamCollapsed ? 'expand' : 'collapse'}
                </Button>
              </div>
              <div
                className={`stream overflow-y-auto rounded-lg border border-border bg-muted/20 p-2 font-mono text-[11px]${streamCollapsed ? ' collapsed' : ''}`}
                ref={streamRef}
              >
                {stream.length === 0 ? (
                  <div className="ln flex flex-wrap gap-2">
                    <span className="ts text-muted-foreground/70">{fmtTime(new Date())}</span>
                    <span className={`tag think rounded px-1.5 text-[10px] font-bold tracking-wide ${STREAM_TAG_TONE.think}`}>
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
                      <span className={`tag ${ln.tag} rounded px-1.5 text-[10px] font-bold tracking-wide ${STREAM_TAG_TONE[ln.tag]}`}>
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
              <div className="section-h text-[12px] leading-[18px] tracking-wider text-muted-foreground uppercase">
                Resources
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-md border border-border bg-muted/20 p-2.5">
                  <div className="text-[12px] leading-[18px] tracking-wider text-muted-foreground uppercase">
                    Active runs
                  </div>
                  <div className="text-2xl leading-[30px] font-semibold tabular-nums text-foreground">
                    {agentRuns.filter((r) => r.status === 'RUNNING').length}
                  </div>
                  <div className="text-[12px] leading-[18px] tabular-nums text-muted-foreground">total {agentRuns.length}</div>
                  <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
                    <i
                      className="block h-full rounded-full bg-success"
                      style={{ width: `${clampPercent(agentRuns.length * 20)}%` }}
                    />
                  </div>
                </div>
                <div className="rounded-md border border-border bg-muted/20 p-2.5">
                  <div className="text-[12px] leading-[18px] tracking-wider text-muted-foreground uppercase">
                    Runtime
                  </div>
                  <div className="text-2xl leading-[30px] font-semibold tabular-nums text-foreground">{runtimeMin}m</div>
                  <div className="text-[12px] leading-[18px] text-muted-foreground">since current run start</div>
                  <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
                    <i
                      className="block h-full rounded-full bg-warning"
                      style={{ width: `${clampPercent(runtimeMin * 5)}%` }}
                    />
                  </div>
                </div>
              </div>

              {/* Orca routing (create/edit) */}
              <div className="section-h flex items-center gap-2 text-[12px] leading-[18px] tracking-wider text-muted-foreground uppercase">
                Orca Routing
                <span className="flex-1" />
                {!editingRouting && (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={openRoutingEditor}
                  >
                    Edit routing
                  </Button>
                )}
              </div>
              {editingRouting ? (
                <div className="mb-3 flex flex-col gap-3" data-testid="agent-orca-edit-form">
                  <OrcaRoutingFields
                    idPrefix={`edit-agent-${agent.id}`}
                    value={routing}
                    onChange={setRouting}
                    capabilities={orcaCapabilities}
                    llmProviders={llmProviders ?? []}
                    model={editModel}
                    onModelChange={setEditModel}
                  />
                  <Field id={`edit-agent-model-${agent.id}`} label="Model (optional)">
                    {(control) => (
                      <Input
                        {...control}
                        value={editModel}
                        maxLength={120}
                        placeholder="e.g. gpt-4o-mini"
                        onChange={(e) => setEditModel(e.target.value)}
                      />
                    )}
                  </Field>
                  {routingError != null && (
                    <ErrorNotice
                      presented={presentError(routingError, 'The agent routing could not be saved.')}
                    />
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      busy={saveRoutingMutation.isPending}
                      onClick={saveRouting}
                    >
                      Save routing
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={saveRoutingMutation.isPending}
                      onClick={() => {
                        setEditingRouting(false);
                        setRoutingError(null);
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              ) : (
                <div
                  className="mb-3 grid grid-cols-2 gap-1.5"
                  data-testid="agent-orca-routing-summary"
                >
                  <div className="rounded-md border border-border bg-muted/20 p-2 text-xs leading-[18px]">
                    <div className="text-muted-foreground">Orca CLI</div>
                    <div className="min-w-0 break-all font-mono text-foreground">
                      {agent.orcaAgentId || 'Default'}
                    </div>
                  </div>
                  <div className="rounded-md border border-border bg-muted/20 p-2 text-xs leading-[18px]">
                    <div className="text-muted-foreground">Orca model</div>
                    <div className="min-w-0 break-all font-mono text-foreground">
                      {agent.orcaModelId || 'Default'}
                    </div>
                  </div>
                  <div className="rounded-md border border-border bg-muted/20 p-2 text-xs leading-[18px]">
                    <div className="text-muted-foreground">Effort</div>
                    <div className="min-w-0 break-all font-mono text-foreground">
                      {normalizeOrcaEffort(agent.orcaEffort) || 'Default'}
                    </div>
                  </div>
                  <div className="rounded-md border border-border bg-muted/20 p-2 text-xs leading-[18px]">
                    <div className="text-muted-foreground">Worktree policy</div>
                    <div className="min-w-0 break-all font-mono text-foreground">
                      {normalizeWorktreeMode(agent.worktreeMode)}
                      {agent.worktreeSelector ? ` · ${agent.worktreeSelector}` : ''}
                    </div>
                  </div>
                </div>
              )}

              {/* Assigned Skills */}
              <div className="section-h text-[12px] leading-[18px] tracking-wider text-muted-foreground uppercase">
                Assigned Skills
              </div>
              <div className="grid gap-1.5">
                {agent.skills?.length ? agent.skills.map((s) => (
                  <div key={s} className="flex items-center gap-2 rounded-md border border-border bg-muted/20 px-2 py-1.5 text-sm leading-[22px]">
                    <Badge variant="outline" className="rounded-sm px-1.5 text-[12px] leading-[18px] text-primary">SKILL</Badge>
                    <span className="min-w-0 break-words">{s}</span>
                  </div>
                )) : (
                  <div className="flex items-center gap-2 rounded-md border border-border bg-muted/20 px-2 py-1.5 text-sm leading-[22px]">
                    <Badge variant="outline" className="rounded-sm px-1.5 text-[12px] leading-[18px] text-muted-foreground">--</Badge>
                    <span className="text-muted-foreground">No skills assigned</span>
                  </div>
                )}
              </div>

              {/* Config (collapsed) */}
              <details className="mt-3">
                <summary className="section-h inline cursor-pointer text-[12px] leading-[18px] tracking-wider text-muted-foreground uppercase">
                  Config
                </summary>
                <div className="mt-2 grid gap-1.5">
                  <div className="flex items-center gap-2 rounded-md border border-border bg-muted/20 px-2 py-1.5 text-sm leading-[22px]">
                    <Badge variant="outline" className="rounded-sm px-1.5 text-[12px] leading-[18px] text-primary">CFG</Badge>
                    <span className="min-w-0 break-words">maxToolCallRounds</span>
                    <span className="ml-auto tabular-nums text-muted-foreground">{String(agentConfig?.maxToolCallRounds ?? '—')}</span>
                  </div>
                  {agentConfig && Object.entries(agentConfig)
                    .filter(([k]) => k !== 'maxToolCallRounds' && k !== 'systemPrompt')
                    .map(([k, v]) => (
                      <div key={k} className="flex items-center gap-2 rounded-md border border-border bg-muted/20 px-2 py-1.5 text-sm leading-[22px]">
                        <Badge variant="outline" className="rounded-sm px-1.5 text-[12px] leading-[18px] text-primary">CFG</Badge>
                        <span className="truncate">{k}</span>
                        <span className="ml-auto tabular-nums text-muted-foreground">{String(v)}</span>
                      </div>
                    ))}
                </div>
              </details>

              {canRetire && (
                <div className="mt-3 flex flex-col gap-2">
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    className="min-h-11 self-start"
                    busy={retiring}
                    onClick={() => setConfirmRetire(true)}
                  >
                    Retire agent
                  </Button>
                  {retireError != null && (
                    <ErrorNotice
                      presented={presentError(retireError, 'The agent could not be retired.')}
                    />
                  )}
                </div>
              )}

              {/* Order console */}
              <div className="section-h flex items-center text-[12px] leading-[18px] tracking-wider text-muted-foreground uppercase">
                Order Console
                <span className="ml-auto text-[12px] leading-[18px] tracking-normal text-muted-foreground normal-case">
                  ⌘ + ↵ to send
                </span>
              </div>
              <div className="mt-2 rounded-lg border border-border bg-muted/20 p-3">
                <div className="mb-2 text-sm leading-[22px] text-muted-foreground">
                  Send instruction to <span className="text-foreground">{agent.name}</span>
                </div>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11"
                    onClick={() => setOrder('Focus on the highest-priority task in the queue.')}
                  >
                    <Target aria-hidden="true" />
                    Focus highest priority
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11"
                    onClick={() => setOrder('Submit current evidence and request review.')}
                  >
                    <RotateCw aria-hidden="true" />
                    Submit when ready
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11 border-warning/40 text-warning"
                    onClick={() => setOrder('Pause and wait for review.')}
                  >
                    <Pause aria-hidden="true" />
                    Pause &amp; wait
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11 border-destructive/40 text-destructive"
                    onClick={() => setOrder('Stop work immediately and report state.')}
                  >
                    <OctagonX aria-hidden="true" />
                    Stop run
                  </Button>
                </div>
                <div className="flex items-end gap-2">
                  <Textarea
                    aria-label="Order instruction"
                    placeholder="Type a clear instruction…"
                    value={order}
                    onChange={(e) => setOrder(e.target.value)}
                    onKeyDown={onOrderKeyDown}
                    className="min-h-9 flex-1 text-sm!"
                  />
                  <Button
                    variant="default"
                    size="sm"
                    className="min-h-11"
                    onClick={submitOrder}
                    disabled={!order.trim() || !activeRun}
                  >
                    <Send aria-hidden="true" />
                    Send
                  </Button>
                </div>
              </div>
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
            className="min-h-11 flex-1"
            disabled={!activeRun || activeRun.status !== 'RUNNING'}
            onClick={() => activeRun && pauseRun(activeRun.id).then(() => queryClient.invalidateQueries({ queryKey: ['runs'] }))}
          >
            <Pause aria-hidden="true" />
            Pause
          </Button>
          <Button
            variant="default"
            size="sm"
            className="min-h-11 flex-1"
            disabled={!activeRun || activeRun.status !== 'PAUSED'}
            onClick={() => activeRun && resumeRun(activeRun.id).then(() => queryClient.invalidateQueries({ queryKey: ['runs'] }))}
          >
            <Play aria-hidden="true" />
            Resume
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="min-h-11 flex-1"
            disabled={!activeRun || (activeRun.status !== 'RUNNING' && activeRun.status !== 'PAUSED')}
            onClick={() => {
              if (!activeRun) return;
              // Pin the run NOW: the confirmation must stop this run only.
              setStopTarget({
                runId: activeRun.id,
                label: activeRun.promptSeed?.trim() || 'Run in progress',
              });
            }}
          >
            <Square aria-hidden="true" />
            Stop
          </Button>
          <Button variant="outline" size="sm" className="min-h-11 flex-1" onClick={closeAgentDrawer}>
            Close
          </Button>
        </footer>
      </aside>

      <ConfirmDialog
        open={open && confirmRetire}
        danger
        title="Retire agent — confirmation required"
        message={
          <>
            This retires {agent?.name?.trim() ? `“${agent.name.trim()}”` : 'this agent'} and
            removes it from the active crew. Past runs are kept; the agent can no longer be
            dispatched.
          </>
        }
        onConfirm={() => { void confirmRetireAgent(); }}
        onCancel={() => setConfirmRetire(false)}
      />

      {/* Shared destructive-action confirmation (Task 10). Rendered outside the
          transformed drawer so the fixed overlay covers the viewport and owns
          Escape before the underlying sheet. */}
      <ConfirmDialog
        open={open && stopTarget !== null}
        danger
        title="Stop run — confirmation required"
        message={
          <>
            This stops the run &quot;{stopTarget?.label}&quot; and cancels the work in
            progress. The stop is only requested when you confirm.
            {stopTarget && !stopTargetStoppable && (
              <span className="mt-2 block font-medium text-destructive">
                That run is no longer running. Confirming will only dismiss this
                dialog — nothing is stopped.
              </span>
            )}
          </>
        }
        onConfirm={confirmStop}
        onCancel={() => setStopTarget(null)}
      />
    </>
  );
}

export default AgentDrawer;
