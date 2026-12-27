import { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Check,
  ListChecks,
  RefreshCw,
  Scale,
  Sun,
  TriangleAlert,
} from 'lucide-react';
import { listRuns } from '../api/runs';
import { getSummary, getRecentActivity } from '../api/dashboard';
import { listApprovals, approveApproval, rejectApproval } from '../api/approvals';
import { listAgents } from '../api/agents';
import { apiErrorMessage } from '../api/operatorSession';
import { presentError } from '../api/errorPresentation';
import { ErrorNotice } from '../components/ErrorNotice';
import {
  NativePermissionFacts,
  NativePermissionKindPill,
  nativePermissionOf,
  nativePermissionSummary,
} from '../components/NativePermissionAsk';
import HousekeepingPanel from '../components/HousekeepingPanel';
import OrcaMonitorPanel from '../components/OrcaMonitorPanel';
import { PageHeader } from '../components/layout/PageHeader';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent, CardHeader } from '../components/ui/card';
import { Input } from '../components/ui/input';
import { formatClock, formatTimestamp } from '../utils/formatTime';
import { sanitizeTechnicalText } from '../utils/reference';
import type { Approval, Run, ActivityEvent, Agent, RunStatus } from '../types';

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                    */
/* -------------------------------------------------------------------------- */

interface RunTone {
  label: string;
  /** Badge paint for the run state; semantic tones, never legacy `.pill`. */
  badge: string;
  /**
   * The status dot. INITIALIZING is the semantic primary/info role
   * (`bg-primary` → `hsl(var(--primary))`), not the legacy bare
   * `var(--accent)` colour that collided with the semantic accent token.
   */
  dot: string;
}

const STATUS_TONE: Record<RunStatus, RunTone> = {
  PENDING: {
    label: 'Pending',
    badge: 'border-border bg-muted text-muted-foreground',
    dot: 'bg-muted-foreground',
  },
  INITIALIZING: {
    label: 'Initializing',
    badge: 'border-primary/30 bg-primary/10 text-primary',
    dot: 'bg-primary',
  },
  RUNNING: {
    label: 'Running',
    badge: 'border-warning/30 bg-warning/10 text-warning',
    dot: 'bg-warning',
  },
  PAUSED: {
    label: 'Paused',
    badge: 'border-warning/30 bg-warning/10 text-warning',
    dot: 'bg-warning',
  },
  WAITING_INPUT: {
    label: 'Waiting for your answer',
    badge: 'border-warning/30 bg-warning/10 text-warning',
    dot: 'bg-warning',
  },
  COMPLETED: {
    label: 'Completed',
    badge: 'border-success/30 bg-success/10 text-success',
    dot: 'bg-success',
  },
  FAILED: {
    label: 'Failed',
    badge: 'border-destructive/30 bg-destructive/10 text-destructive',
    dot: 'bg-destructive',
  },
  CANCELLED: {
    label: 'Cancelled',
    badge: 'border-border bg-muted text-muted-foreground',
    dot: 'bg-muted-foreground',
  },
  ABORTED: {
    label: 'Aborted',
    badge: 'border-destructive/30 bg-destructive/10 text-destructive',
    dot: 'bg-destructive',
  },
};

function relativeTime(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '—';
  const diff = Date.now() - t;
  if (diff < 0) return 'in future';
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

function clockHHMM(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  return formatClock(d);
}

function durationOf(run: Run): string {
  const start = new Date(run.createdAt).getTime();
  const end = run.completedAt ? new Date(run.completedAt).getTime() : Date.now();
  const ms = Math.max(0, end - start);
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  if (m < 60) return `${m}m ${rs}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function approvalKindOf(reason: string | null | undefined): { label: string; badge: string } {
  const r = (reason ?? '').toLowerCase();
  if (r.includes('deploy') || r.includes('release')) {
    return { label: 'Deployment', badge: 'border-primary/30 bg-primary/10 text-primary' };
  }
  if (r.includes('knowledge') || r.includes('skill') || r.includes('script')) {
    return { label: 'Knowledge', badge: 'border-border bg-secondary text-secondary-foreground' };
  }
  if (r.includes('write') || r.includes('delete') || r.includes('exec')) {
    return { label: 'Action', badge: 'border-warning/30 bg-warning/10 text-warning' };
  }
  return { label: 'Action', badge: 'border-border bg-muted text-muted-foreground' };
}

const APPROVAL_PROMPT_MAX = 160;

function firstMeaningfulLine(markdown: string | null | undefined): string | null {
  if (!markdown) return null;
  for (const raw of markdown.split(/\r?\n/)) {
    const cleaned = raw.replace(/^\s*#+\s*/, '').replace(/\s+#+\s*$/, '').trim();
    if (cleaned) return cleaned;
  }
  return null;
}

function truncatePrompt(text: string, max = APPROVAL_PROMPT_MAX): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

/** Gate question/prompt from the richest metadata the ask carries. */
function approvalPromptOf(approval: Approval): string | null {
  const contextLine = firstMeaningfulLine(approval.contextMd);
  if (contextLine) return truncatePrompt(sanitizeTechnicalText(contextLine));
  const content = approval.content?.trim();
  if (content) return truncatePrompt(sanitizeTechnicalText(content));
  const reason = approval.reason?.trim();
  if (reason) return truncatePrompt(sanitizeTechnicalText(reason));
  return null;
}

/** Dot paint for one activity event; text carries the same meaning beside it. */
function eventDotOf(eventType: string): string {
  const t = eventType.toLowerCase();
  if (t.includes('approval')) return 'bg-success';
  if (t.includes('error') || t.includes('fail')) return 'bg-destructive';
  if (t.includes('agent') || t.includes('run')) return 'bg-primary';
  if (t.includes('night') || t.includes('schedule')) return 'bg-muted-foreground';
  return 'bg-border';
}

function avatarInitials(name: string): string {
  if (!name) return '··';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/* -------------------------------------------------------------------------- */
/*  Component                                                                  */
/* -------------------------------------------------------------------------- */

export default function OpsPage() {
  const qc = useQueryClient();
  const [now, setNow] = useState<Date>(new Date());
  const [toast, setToast] = useState<{ kind: 'ok' | 'info' | 'err'; msg: string } | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});

  // Heartbeat for "generated at" + relative timestamps.
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);

  // Auto-dismiss toast.
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 2_800);
    return () => clearTimeout(id);
  }, [toast]);

  /* ---------- Data ---------- */
  const pendingQ = useQuery<Approval[]>({
    queryKey: ['ops', 'approvals', 'pending'],
    queryFn: () => listApprovals('PENDING'),
    refetchInterval: 8_000,
  });

  const runsQ = useQuery<Run[]>({
    queryKey: ['ops', 'runs'],
    queryFn: listRuns,
    refetchInterval: 10_000,
  });

  const agentsQ = useQuery<Agent[]>({
    queryKey: ['ops', 'agents'],
    queryFn: listAgents,
  });

  const summaryQ = useQuery({
    queryKey: ['ops', 'summary'],
    queryFn: getSummary,
    refetchInterval: 15_000,
  });

  const activityQ = useQuery<ActivityEvent[]>({
    queryKey: ['ops', 'activity'],
    queryFn: getRecentActivity,
    refetchInterval: 12_000,
  });

  const agentMap = useMemo(() => {
    const m = new Map<string, Agent>();
    (agentsQ.data ?? []).forEach((a) => m.set(a.id, a));
    return m;
  }, [agentsQ.data]);

  /** A native permission ask carries a run id, not an agent id; resolve it first. */
  const runMap = useMemo(() => {
    const m = new Map<string, Run>();
    (runsQ.data ?? []).forEach((run) => m.set(run.id, run));
    return m;
  }, [runsQ.data]);

  /* ---------- Mutations ---------- */
  const approveM = useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string }) => approveApproval(id, note),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ops', 'approvals'] });
      setToast({ kind: 'ok', msg: 'Approval granted — agent unblocked.' });
    },
    onError: (err: unknown) => {
      setToast({ kind: 'err', msg: sanitizeTechnicalText(apiErrorMessage(err, 'Approve failed.')) });
    },
  });

  const rejectM = useMutation({
    mutationFn: ({ id, note }: { id: string; note?: string }) => rejectApproval(id, note),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['ops', 'approvals'] });
      setToast({ kind: 'ok', msg: 'Approval rejected.' });
    },
    onError: (err: unknown) => {
      setToast({ kind: 'err', msg: sanitizeTechnicalText(apiErrorMessage(err, 'Reject failed.')) });
    },
  });

  /* ---------- Derived: Activity Timeline ---------- */
  const timeline = useMemo(() => {
    const native = (activityQ.data ?? []).map((ev) => {
      // UX-03: an agent resource is named from the roster; unresolved names fall
      // back to human text. Run/task ids are technical and never printed here.
      const agentName = ev.resourceType.toLowerCase() === 'agent'
        ? agentMap.get(ev.resourceId)?.name?.trim()
        : undefined;
      return {
        ts: ev.timestamp,
        dot: eventDotOf(ev.eventType),
        msg: `${ev.action} · ${ev.resourceType.toLowerCase()}${agentName ? ` ${agentName}` : ''}`,
        type: ev.eventType,
        details: ev.details,
        conversationId: ev.conversationId,
      };
    });

    if (native.length > 0) return native.slice(0, 12);

    // Fallback: derive from runs when activity feed is empty.
    return (runsQ.data ?? [])
      .slice(0, 12)
      .map((r) => ({
        ts: r.completedAt ?? r.createdAt,
        dot: eventDotOf(
          r.status === 'COMPLETED' ? 'approval'
            : r.status === 'FAILED' ? 'error'
              : r.status === 'RUNNING' ? 'run' : '',
        ),
        msg: `${agentMap.get(r.agentId)?.name ?? 'Agent'} · ${r.status.toLowerCase()}`,
        type: r.status,
      }));
  }, [activityQ.data, runsQ.data, agentMap]);

  /* ---------- Derived: Activity failure states ----------
   * Task 08 review P2: a failed activity read is unknown, not silent. A first
   * load with no cached events renders the actual failure instead of "Quiet on
   * the wire."; a failed REFETCH keeps the events already on screen and marks
   * them stale, because dropping them would hide the last known state.
   */
  const activityError = activityQ.isError
    ? presentError(activityQ.error, 'Failed to load recent activity.')
    : null;
  const activityMissing = activityError !== null && activityQ.data === undefined;

  /* ---------- Derived: Briefing ----------
   * A failed source is unknown, not zero (C: truthful feedback). The null
   * values render as an em dash, so an unreachable summary cannot look like a
   * measured quiet day.
   */
  const briefing = useMemo(() => {
    const s = summaryQ.data;
    const runs = runsQ.data ?? [];
    const summaryUnknown = summaryQ.isError;
    const runsUnknown = runsQ.isError;
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const completedToday = runs.filter(
      (r) => r.status === 'COMPLETED' && r.completedAt && new Date(r.completedAt) >= startOfDay,
    ).length;
    const failedToday = runs.filter(
      (r) => r.status === 'FAILED' && r.completedAt && new Date(r.completedAt) >= startOfDay,
    ).length;
    return {
      activeAgents: summaryUnknown ? null : s?.activeAgents ?? 0,
      runningRuns: summaryUnknown ? null : s?.runningRuns ?? 0,
      // One authority: the backend's open-decision count. Never the local list
      // length — that fallback is a different (filtered) number.
      pendingDecisions: summaryUnknown ? null : s?.pendingDecisions ?? 0,
      tokens: summaryUnknown ? null : s?.totalTokensBurned ?? 0,
      completedToday: runsUnknown ? null : completedToday,
      failedToday: runsUnknown ? null : failedToday,
    };
  }, [summaryQ.data, summaryQ.isError, runsQ.data, runsQ.isError]);

  const briefingNarrative = useMemo(() => {
    if (briefing.activeAgents === null || briefing.runningRuns === null || briefing.failedToday === null) {
      return 'Some operations sources could not be read — the metrics below stay unknown until they are refreshed.';
    }
    const hr = now.getHours();
    const greeting = hr < 5 ? 'Night watch' : hr < 12 ? 'Morning' : hr < 18 ? 'Afternoon' : 'Evening';
    const pendingDecisions = briefing.pendingDecisions ?? 0;
    const tail =
      briefing.failedToday > 0
        ? `${briefing.failedToday} run${briefing.failedToday === 1 ? '' : 's'} failed — investigate.`
        : pendingDecisions > 0
          ? `${pendingDecisions} decision${pendingDecisions === 1 ? '' : 's'} awaiting your call.`
          : 'All systems nominal.';
    return `${greeting}. ${briefing.activeAgents} agent${briefing.activeAgents === 1 ? '' : 's'} on deck, ${briefing.runningRuns} active run${briefing.runningRuns === 1 ? '' : 's'}. ${tail}`;
  }, [briefing, now]);

  /* ---------- Render ---------- */
  // Post-run reviews are board work, not blocking approvals: Ops and the KPI
  // agree on the same blocking-only set.
  const pending = (pendingQ.data ?? []).filter((a) => a.askType !== 'REVIEW_REQUEST');
  const runs = (runsQ.data ?? []).slice().sort((a, b) =>
    new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  ).slice(0, 14);
  // Panels that silently degrade to empty must say so instead of showing a
  // healthy-looking surface built from missing data.
  const degradedPanels = [runsQ, agentsQ, summaryQ, activityQ]
    .filter((q) => q.isError)
    .map((q) => presentError(q.error, 'A dashboard query failed.').text);

  return (
    <div className="view-zone mx-auto w-full max-w-[1400px] p-4 sm:p-6" data-view="ops">
      {/* ---------- Header ---------- */}
      <PageHeader
        title="Operations"
        description="Command Surface — approval queue, run history, live activity, and today's briefing in one focused work surface."
        actions={
          <>
            <Badge
              variant="outline"
              className="gap-1.5 border-success/30 bg-success/10 text-success"
              title="Auto-refreshing every 8–15s"
            >
              <span className="size-1.5 rounded-full bg-success" aria-hidden />Live
            </Badge>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                qc.invalidateQueries({ queryKey: ['ops'] });
                setToast({ kind: 'info', msg: 'Refreshing ops surface…' });
              }}
            >
              <RefreshCw className="size-4" aria-hidden />
              Refresh
            </Button>
          </>
        }
      />

      {/* ---------- Degraded panels: name what could not be loaded ---------- */}
      {degradedPanels.length > 0 && (
        <div
          className="mb-3 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm leading-[22px] text-destructive"
          role="alert"
        >
          {Array.from(new Set(degradedPanels)).join(' ')}
        </div>
      )}

      {/* ---------- Housekeeping + diagnostics + 2-column ops grid ---------- */}
      <HousekeepingPanel />
      <details
        className="mb-4 rounded-lg border border-border bg-card"
        data-testid="ops-advanced-diagnostics"
      >
        <summary className="flex min-h-11 cursor-pointer items-center px-4 py-2 text-sm font-semibold text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
          Advanced diagnostics
        </summary>
        <div className="border-t border-border p-3">
          <OrcaMonitorPanel />
        </div>
      </details>
      <div className="ops-grid-2 grid grid-cols-1 gap-4 min-[1100px]:grid-cols-2">
        {/* =================== LEFT COLUMN =================== */}
        <div className="flex min-w-0 flex-col gap-4">
          {/* ----- Approval Queue ----- */}
          <section className="panel" aria-labelledby="ops-approvals-h">
            <Card className="gap-0">
              <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-border">
                <h2
                  id="ops-approvals-h"
                  className="m-0 flex flex-wrap items-center gap-2 border-0 bg-transparent p-0 text-[14px] leading-[22px] tracking-normal normal-case text-card-foreground"
                >
                  <Scale className="size-4 text-primary" aria-hidden />
                  Pending Approvals
                  <Badge
                    variant="outline"
                    className={
                      pending.length > 0
                        ? 'border-warning/30 bg-warning/10 text-warning'
                        : 'border-success/30 bg-success/10 text-success'
                    }
                  >
                    {pending.length} {pending.length === 1 ? 'item' : 'items'}
                  </Badge>
                </h2>
              </CardHeader>
              <CardContent className="p-0">
                {pendingQ.isLoading && (
                  <div className="px-4 py-3 text-sm leading-[22px] text-muted-foreground">
                    Loading queue…
                  </div>
                )}
                {pendingQ.isError && (
                  <div className="p-3">
                    <ErrorNotice presented={presentError(pendingQ.error, 'Failed to load approvals.')} />
                  </div>
                )}
                {!pendingQ.isLoading && !pendingQ.isError && pending.length === 0 && (
                  <div className="flex items-center gap-2.5 px-4 py-5 text-sm leading-[22px] text-muted-foreground">
                    <Check className="size-5 text-success" aria-hidden />
                    Inbox zero. All requests resolved.
                  </div>
                )}

                {pending.length > 0 && (
                  <div className="flex flex-col gap-2 p-3">
                    {pending.map((a, idx) => {
                      const approvalRun = runMap.get(a.runId);
                      const requester = approvalRun ? agentMap.get(approvalRun.agentId) ?? null : null;
                      const isWorkflowGate = Boolean(a.contextMarkdown?.trim())
                        || Boolean(a.toolName?.startsWith('workflow:'));
                      const runId = a.runId?.trim() ? a.runId.trim() : null;
                      const kind = approvalKindOf(a.reason);
                      const permission = nativePermissionOf(a);
                      const prompt = permission ? null : approvalPromptOf(a);
                      const note = decisionNotes[a.id] ?? '';
                      const ageMs = Date.now() - new Date(a.requestedAt).getTime();
                      const stale = ageMs > 5 * 60_000;
                      const busy = approveM.isPending || rejectM.isPending;
                      return (
                        <div
                          key={a.id}
                          data-approval-id={a.id}
                          className={`qitem flex flex-col gap-2 rounded-md border p-3 ${
                            idx === 0
                              ? 'border-warning/40 bg-warning/5'
                              : 'border-border bg-muted/20'
                          }`}
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            {permission ? (
                              <NativePermissionKindPill permission={permission} />
                            ) : (
                              <Badge variant="outline" className={kind.badge}>
                                {kind.label}
                              </Badge>
                            )}
                            <span
                              className={`ml-auto text-[12px] leading-[18px] tabular-nums ${
                                stale ? 'text-warning' : 'text-muted-foreground'
                              }`}
                              title={formatTimestamp(a.requestedAt)}
                            >
                              {relativeTime(a.requestedAt)}
                            </span>
                          </div>

                          <div className="break-words wrap-anywhere text-[14px] leading-[22px] font-semibold text-foreground">
                            {permission
                              ? nativePermissionSummary(permission)
                              : prompt
                                ? prompt
                                : a.toolCallId
                                  ? 'Tool call requires sign-off'
                                  : 'Approval requires sign-off'}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[12px] leading-[18px] text-muted-foreground">
                            <span
                              className="flex size-5 items-center justify-center rounded-full bg-primary/20 text-[10px] font-bold text-primary"
                              aria-hidden
                            >
                              {avatarInitials(requester?.name ?? (isWorkflowGate ? 'WG' : 'AG'))}
                            </span>
                            <span className="break-words text-foreground">
                              {requester?.name ?? (isWorkflowGate ? 'Workflow gate' : 'Unknown agent')}
                            </span>
                            {runId && (
                              <Link
                                to={`/runs?run=${encodeURIComponent(runId)}`}
                                className="ml-auto rounded-sm text-primary underline-offset-3 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                              >
                                View run
                              </Link>
                            )}
                          </div>

                          {permission && (
                            <div className="flex flex-wrap items-center gap-2">
                              <NativePermissionFacts ask={a} permission={permission} />
                            </div>
                          )}

                          {a.source === 'CLARIFICATION' ? (
                            <div className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[12px] leading-[18px] text-warning">
                              This ask is waiting on the run - answer it on the kanban card (Answer &amp;
                              continue) or finalize the run from there.
                            </div>
                          ) : (
                            <div className="flex flex-col gap-2">
                              <Input
                                aria-label="Decision note"
                                placeholder="Optional decision note"
                                value={note}
                                disabled={busy}
                                onChange={(event) => {
                                  const value = event.target.value;
                                  setDecisionNotes((prev) => ({ ...prev, [a.id]: value }));
                                }}
                              />
                              <div className="flex gap-2">
                                <Button
                                  className="flex-1"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => approveM.mutate({
                                    id: a.id,
                                    note: note.trim() || undefined,
                                  })}
                                >
                                  {approveM.isPending && approveM.variables?.id === a.id
                                    ? 'Approving…'
                                    : 'Approve'}
                                </Button>
                                <Button
                                  className="flex-1"
                                  variant="destructive"
                                  size="sm"
                                  disabled={busy}
                                  onClick={() => rejectM.mutate({
                                    id: a.id,
                                    note: note.trim() || undefined,
                                  })}
                                >
                                  {rejectM.isPending && rejectM.variables?.id === a.id
                                    ? 'Rejecting…'
                                    : 'Reject'}
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </section>

          {/* ----- Run History ----- */}
          <section className="panel" aria-labelledby="ops-runs-h">
            <Card className="gap-0">
              <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-border">
                <h2
                  id="ops-runs-h"
                  className="m-0 flex flex-wrap items-center gap-2 border-0 bg-transparent p-0 text-[14px] leading-[22px] tracking-normal normal-case text-card-foreground"
                >
                  <ListChecks className="size-4 text-primary" aria-hidden />
                  Recent Runs
                  <span className="text-[12px] leading-[18px] font-normal text-muted-foreground">
                    {runs.length} latest
                  </span>
                </h2>
              </CardHeader>
              <CardContent className="p-0">
                {runsQ.isLoading && !runsQ.isError && (
                  <div className="px-4 py-3 text-sm leading-[22px] text-muted-foreground">
                    Loading runs…
                  </div>
                )}
                {runsQ.isError && (
                  <div className="p-3">
                    <ErrorNotice presented={presentError(runsQ.error, 'Failed to load runs.')} />
                  </div>
                )}
                {!runsQ.isLoading && !runsQ.isError && runs.length === 0 && (
                  <div className="px-4 py-3 text-sm leading-[22px] text-muted-foreground">
                    No runs yet.
                  </div>
                )}

                {runs.length > 0 && (
                  <div className="min-w-0 overflow-x-auto">
                    <div role="table" className="flex flex-col text-xs">
                    <div role="row" className="flex border-b border-border bg-muted/50">
                      <div role="columnheader" className="min-w-0 flex-[0_0_116px] px-3 py-2.5 text-[12px] leading-[18px] font-medium tracking-[1px] text-muted-foreground uppercase sm:flex-[0_0_128px]">Agent</div>
                      <div role="columnheader" className="min-w-0 flex-1 px-3 py-2.5 text-[12px] leading-[18px] font-medium tracking-[1px] text-muted-foreground uppercase">Prompt</div>
                      <div role="columnheader" className="flex-[0_0_112px] px-3 py-2.5 text-[12px] leading-[18px] font-medium tracking-[1px] text-muted-foreground uppercase">Status</div>
                      <div role="columnheader" className="flex-[0_0_60px] px-3 py-2.5 text-right text-[12px] leading-[18px] font-medium tracking-[1px] text-muted-foreground uppercase">Duration</div>
                      <div role="columnheader" className="flex-[0_0_76px] px-3 py-2.5 text-right text-[12px] leading-[18px] font-medium tracking-[1px] text-muted-foreground uppercase">When</div>
                    </div>
                    {runs.map((r) => {
                      const agent = agentMap.get(r.agentId);
                      const tone = STATUS_TONE[r.status];
                      const isSel = selectedRunId === r.id;
                      return (
                        <div
                          role="row"
                          key={r.id}
                          onClick={() => setSelectedRunId(isSel ? null : r.id)}
                          className={`flex cursor-pointer border-b border-dashed border-border transition-colors hover:bg-muted/40 ${
                            isSel ? 'bg-primary/10' : ''
                          }`}
                        >
                          <div className="flex min-w-0 flex-[0_0_116px] items-center gap-2 px-3 py-2.5 sm:flex-[0_0_128px]">
                            <span
                              className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/20 text-[10px] font-bold text-primary"
                              aria-hidden
                            >
                              {avatarInitials(agent?.name ?? 'AG')}
                            </span>
                            <span
                              className="min-w-0 truncate whitespace-nowrap"
                              title={agent?.name ?? 'Unknown agent'}
                            >
                              {agent?.name ?? 'Unknown agent'}
                            </span>
                          </div>
                          <div
                            className="min-w-0 flex-1 px-3 py-2.5 leading-[22px] text-muted-foreground"
                            title={r.promptSeed}
                          >
                            <span className="block truncate">
                              {r.promptSeed || <span className="text-muted-foreground">—</span>}
                            </span>
                          </div>
                          <div className="flex flex-[0_0_112px] items-center px-3 py-2.5">
                            {/* The track is fixed at 112px, so a long status label
                                wraps (up to its readable height) instead of being
                                silently ellipsized; the full text stays in the DOM. */}
                            <Badge
                              variant="outline"
                              className={`${tone.badge} h-auto! max-w-full gap-1.5 py-0.5 text-[12px] leading-[18px]`}
                            >
                              <span
                                data-status-dot={r.status}
                                className={`size-1.5 shrink-0 rounded-full ${tone.dot}`}
                                aria-hidden
                              />
                              <span className="min-w-0 break-words whitespace-normal wrap-anywhere">
                                {tone.label}
                              </span>
                            </Badge>
                          </div>
                          <div className="flex flex-[0_0_60px] items-center justify-end px-3 py-2.5 text-muted-foreground tabular-nums">
                            {durationOf(r)}
                          </div>
                          <div
                            className="flex flex-[0_0_76px] items-center justify-end px-3 py-2.5 text-[12px] leading-[18px] text-muted-foreground"
                            title={formatTimestamp(r.createdAt)}
                          >
                            {relativeTime(r.createdAt)}
                          </div>
                        </div>
                      );
                    })}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </section>
        </div>

        {/* =================== RIGHT COLUMN =================== */}
        <div className="flex min-w-0 flex-col gap-4">
          {/* ----- Activity Timeline ----- */}
          <section className="panel" aria-labelledby="ops-activity-h">
            <Card className="gap-0">
              <CardHeader className="border-b border-border">
                <h2
                  id="ops-activity-h"
                  className="m-0 flex items-center gap-2 border-0 bg-transparent p-0 text-[14px] leading-[22px] tracking-normal normal-case text-card-foreground"
                >
                  <Activity className="size-4 text-primary" aria-hidden />
                  Activity Timeline
                </h2>
              </CardHeader>
              <CardContent>
                {activityMissing && activityError ? (
                  <ErrorNotice presented={activityError} />
                ) : (
                  <>
                    {activityError && (
                      <div
                        role="status"
                        data-testid="ops-activity-stale"
                        className="mb-3 flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-2 text-[12px] leading-[18px] text-warning"
                      >
                        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                        <span className="min-w-0 break-words wrap-anywhere">
                          The latest activity refresh failed — showing the last loaded events.{' '}
                          {activityError.text}
                        </span>
                      </div>
                    )}
                    {timeline.length === 0
                      ? !activityError && (
                          <div className="text-sm leading-[22px] text-muted-foreground">
                            {activityQ.isLoading ? 'Listening for events…' : 'Quiet on the wire.'}
                          </div>
                        )
                      : (
                        <ol className="relative space-y-3 border-l border-border pl-4">
                          {timeline.map((ev, i) => (
                            <li
                              key={`${ev.ts}-${i}`}
                              className="relative text-sm leading-[22px]"
                            >
                              <span
                                className={`absolute -left-[21px] top-1.5 size-1.5 rounded-full ${ev.dot}`}
                                aria-hidden
                              />
                              <span className="mr-2 text-[12px] leading-[18px] text-muted-foreground tabular-nums">
                                {clockHHMM(ev.ts)}
                              </span>
                              <span className="break-words wrap-anywhere text-foreground">{ev.msg}</span>
                            </li>
                          ))}
                        </ol>
                      )}
                  </>
                )}
              </CardContent>
            </Card>
          </section>

          {/* ----- Today's Briefing ----- */}
          <section className="panel" aria-labelledby="ops-brief-h">
            <Card className="gap-0">
              <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-border">
                <h2
                  id="ops-brief-h"
                  className="m-0 flex items-center gap-2 border-0 bg-transparent p-0 text-[14px] leading-[22px] tracking-normal normal-case text-card-foreground"
                >
                  <Sun className="size-4 text-primary" aria-hidden />
                  Today&apos;s Briefing
                </h2>
                <span className="text-[12px] leading-[18px] tracking-[1px] text-muted-foreground tabular-nums">
                  Generated {clockHHMM(now.toISOString())}
                </span>
              </CardHeader>
              <CardContent className="space-y-3.5">
                <p className="m-0 border-l-2 border-primary pl-3 text-[14px] leading-[22px] text-foreground">
                  {briefingNarrative}
                </p>

                <div className="grid grid-cols-2 gap-2">
                  <BriefStat label="Active agents" value={briefing.activeAgents} tone="brand" />
                  <BriefStat label="Running" value={briefing.runningRuns} tone="amber" />
                  <BriefStat label="Completed today" value={briefing.completedToday} tone="green" />
                  <BriefStat label="Pending decisions" value={briefing.pendingDecisions} tone="purple" />
                </div>

                {briefing.failedToday !== null && briefing.failedToday > 0 && (
                  <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-[12px] leading-[18px] text-destructive">
                    <TriangleAlert className="size-4" aria-hidden />
                    {briefing.failedToday} failed run{briefing.failedToday === 1 ? '' : 's'} {briefing.failedToday === 1 ? 'needs' : 'need'} attention.
                  </div>
                )}
              </CardContent>
            </Card>
          </section>
        </div>
      </div>

      {/* ---------- Toast ---------- */}
      {toast && (
        <div
          role="status"
          className={`fixed right-6 bottom-6 z-[80] rounded-xl border bg-card px-3.5 py-2.5 text-xs font-semibold tracking-wide shadow-xl ${
            toast.kind === 'ok'
              ? 'border-success/40 text-success'
              : toast.kind === 'err'
                ? 'border-destructive/40 text-destructive'
                : 'border-primary/40 text-primary'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Small inline subcomponents                                                 */
/* -------------------------------------------------------------------------- */

function BriefStat({
  label,
  value,
  tone,
}: {
  label: string;
  value: number | null;
  tone: 'brand' | 'amber' | 'green' | 'purple';
}) {
  const accentClass =
    tone === 'amber'  ? 'text-warning' :
    tone === 'green'  ? 'text-success' :
    tone === 'purple' ? 'text-primary' :
                        'text-primary';
  const barClass =
    tone === 'amber'  ? 'bg-warning' :
    tone === 'green'  ? 'bg-success' :
    tone === 'purple' ? 'bg-primary' :
                        'bg-primary';
  return (
    <div className="relative overflow-hidden rounded-lg border border-border bg-muted/40 px-3 py-2.5">
      <span className={`absolute inset-y-0 left-0 w-[3px] ${value === null ? 'bg-muted-foreground' : barClass}`} aria-hidden />
      <div className="pl-1 text-[12px] leading-[18px] tracking-[1px] text-muted-foreground uppercase">
        {label}
      </div>
      <div className={`pl-1 text-[24px] leading-[30px] font-semibold tabular-nums ${value === null ? 'text-muted-foreground' : accentClass}`}>
        {value === null ? '—' : value}
      </div>
    </div>
  );
}
