import { Fragment, useState, useEffect, useCallback, useRef } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { listRuns, createRun, cancelRun, pauseRun, resumeRun, getRunTrajectory, getRunToolCalls } from '../api/runs';
import { runContextManifest, type MemoryManifestView, type MemoryManifestSection } from '../api/memory';
import { formatTimestamp } from '../utils/formatTime';
import { listAgents } from '../api/agents';
import { useWebSocketContext } from '../components/Layout';
import { isRunLifecycleEvent } from '../utils/wsEvents';
import { StatusBadge } from '../components/StatusBadge';
import { RuntimeBadge } from '../components/RuntimeBadge';
import { ErrorNotice } from '../components/ErrorNotice';
import { StateNotice } from '../components/StateNotice';
import { PageHeader } from '../components/layout/PageHeader';
import { FilterBar } from '../components/layout/FilterBar';
import { SectionCard } from '../components/layout/SectionCard';
import { Button, buttonVariants } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Field } from '../components/ui/field';
import { Select } from '../components/ui/select';
import { Textarea } from '../components/ui/textarea';
import { ApprovalModeControl } from '../components/approval/ApprovalModeControl';
import { ApprovalModeBadge } from '../components/approval/ApprovalModeBadge';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Badge } from '../components/ui/badge';
import { presentError, presentRunError, humanizeErrorText, type PresentedError } from '../api/errorPresentation';
import { tokenUsageCell, tokenUsageText } from '../utils/tokenUsage';
import { stripCliStartupBanner } from '../utils/trajectoryPreview';
import { runRef, sanitizeTechnicalText } from '../utils/reference';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { CopyReferenceButton } from '../components/TechnicalReference';
import type { ApprovalMode, CreateRunRequest, Run, RunStatus } from '../types';

// C table anatomy. `.data-table` remains a stable E2E hook with no paint; the
// header/border/typography now live in these token utilities.
const TH_CLASS =
  'border-b border-border bg-muted/40 px-3.5 py-2.5 text-left text-xs leading-[18px] font-medium tracking-normal normal-case text-muted-foreground';
const TD_CLASS = 'border-b border-border px-3.5 py-2.5 text-sm align-middle';

const FILTER_CONTROL = 'w-auto! min-w-[9.5rem] max-w-[14rem] truncate';

/**
 * H2: how a turn's context was assembled (`GET /memory/runs/{id}/context-manifest`)
 * is operator copy, not harness vocabulary. Section ids and degraded codes are
 * mapped to human labels; an id with no mapping is humanised rather than hidden,
 * and the raw code stays beside the label as the reason trail. No manifest id,
 * conversation id or agent id is ever rendered.
 */
const SECTION_LABELS: Record<string, string> = {
  memory: 'Memory (governed)',
  'memory:qmd': 'Verified memory (vault)',
  knowledge: 'Knowledge (approved items)',
  'knowledge:qmd': 'Knowledge (vault)',
  'knowledge:weknora': 'Knowledge (WeKnora)',
  'policy.agent': 'Agent policy',
  'policy.client': 'Client policy',
  'policy.aria': 'Aria policy',
  identity: 'Identity',
  goal: 'Goal',
  state: 'Run state',
  workspace: 'Workspace',
  tools: 'Tool catalog',
  skills: 'Skills',
  'tool-catalog': 'Tool catalog',
};

const DEGRADED_LABELS: Record<string, string> = {
  'memory-recall-degraded': 'Verified memory read degraded',
  'knowledge-recall-degraded': 'Knowledge read degraded',
  'weknora-unconfigured': 'WeKnora is not configured',
};

/**
 * L3: a total of 0 is a measurement only when the core said it measured. The
 * number alone cannot tell a measured zero from a silent core, so `usageState`
 * decides; a NOT_REPORTED/NEVER_OBSERVED run reads as not reported everywhere
 * on this surface, including its per-turn counts.
 */
function reportedTokenCount(run: { totalTokensUsed: number | null; usageState?: string }): number | null {
  if (run.usageState === 'NOT_REPORTED' || run.usageState === 'NEVER_OBSERVED') return null;
  return run.totalTokensUsed;
}

/** Token label for an Orca-managed run whose runtime reported no usable usage. */
const ORCA_MANAGED_TOKEN_LABEL = '—';
const ORCA_MANAGED_TOKEN_TITLE =
  'Orca manages this run’s accounting, so token usage is not reported per run.';

function isOrcaManagedRun(run: { orcaSessionId?: string | null; coreId?: string | null }): boolean {
  return Boolean(run.orcaSessionId) || (run.coreId ?? '').toLowerCase() === 'orca';
}

/** Non-null when an Orca-managed run has no reported measurement; never a fake 0. */
function orcaManagedTokenLabel(run: {
  totalTokensUsed: number | null;
  usageState?: string;
  orcaSessionId?: string | null;
  coreId?: string | null;
}): string | null {
  if (!isOrcaManagedRun(run)) return null;
  const reported = reportedTokenCount(run);
  if (reported === null || (reported === 0 && run.usageState !== 'REPORTED')) {
    return ORCA_MANAGED_TOKEN_LABEL;
  }
  return null;
}

function runTokenCell(run: {
  totalTokensUsed: number | null;
  usageState?: string;
  orcaSessionId?: string | null;
  coreId?: string | null;
}): string {
  return orcaManagedTokenLabel(run) ?? tokenUsageCell(reportedTokenCount(run));
}

function runTokenText(run: {
  totalTokensUsed: number | null;
  usageState?: string;
  orcaSessionId?: string | null;
  coreId?: string | null;
}): string {
  return orcaManagedTokenLabel(run) ?? tokenUsageText(reportedTokenCount(run));
}

function runTokenTitle(run: {
  totalTokensUsed: number | null;
  usageState?: string;
  orcaSessionId?: string | null;
  coreId?: string | null;
}): string | undefined {
  return orcaManagedTokenLabel(run) ? ORCA_MANAGED_TOKEN_TITLE : undefined;
}

/** Human label for a section id or degraded/dropped code; never an empty string. */
function humanContextLabel(id: string): string {
  const known = SECTION_LABELS[id] ?? DEGRADED_LABELS[id];
  if (known) return known;
  // A section id may carry the correlation id it belongs to
  // (`knowledge:<uuid>`); that id is not a human label.
  const words = sanitizeTechnicalText(id)
    .replace(/\[id\]/gi, ' ')
    .replace(/[:._-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (words === '') return 'Context source';
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * A3 Runs (Task 11): PageHeader → FilterBar → run table → the selected run's
 * evidence. Filters, start/pause/resume/cancel and the per-record detail keep
 * their existing handlers, query keys and payload shapes; only the presentation
 * moves to C, and an agent the roster cannot name reads "Agent unavailable"
 * instead of a short uuid or a guessed name (UX-03).
 */
const RUN_PAGE_SIZE = 50;

export function RunsPage() {
  const queryClient = useQueryClient();
  const { lastMessage } = useWebSocketContext();
  // H2: `?run=<id>` is the run's permalink. The id may live in the URL and in
  // an href, never in visible copy.
  const [searchParams, setSearchParams] = useSearchParams();
  const linkedRunId = searchParams.get('run');
  const [showForm, setShowForm] = useState(false);
  const [filterStatus, setFilterStatus] = useState<RunStatus | ''>('');
  const [filterAgent, setFilterAgent] = useState<string>('');
  const [expandedRun, setExpandedRun] = useState<string | null>(linkedRunId);
  // CREW-F9: a permalink briefly highlights the row it scrolled to.
  const [flashRunId, setFlashRunId] = useState<string | null>(null);
  // CREW-F9: only a run opened from `?run=` (deep link, "Open run", history
  // navigation) scrolls and flashes. A row's own Details click is already in
  // view; it writes `?run=` too, so the intent is tracked here, not by URL.
  const pendingScrollRunRef = useRef<string | null>(null);
  const toggledFromRowRef = useRef(false);
  const flashTimerRef = useRef<number | null>(null);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [actionError, setActionError] = useState<PresentedError | null>(null);
  // FULL is confirmation-gated: the control only requests it, and the dialog's
  // Confirm is the one path that puts it into the form that is sent.
  const [pendingFullMode, setPendingFullMode] = useState(false);

  // Every dashboard start surface defaults to AUTO; a new run keeps the mode it
  // was dispatched with, so this is form state, not a sticky preference.
  const [form, setForm] = useState<CreateRunRequest>({
    agentId: '',
    promptSeed: '',
    approvalMode: 'AUTO',
  });

  const { data: runs, isLoading, error, refetch: refetchRuns } = useQuery({
    queryKey: ['runs'],
    queryFn: listRuns,
  });

  const { data: agents } = useQuery({
    queryKey: ['agents'],
    queryFn: listAgents,
  });

  const createMutation = useMutation({
    mutationFn: createRun,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['runs'] });
      setShowForm(false);
      setForm({ agentId: '', promptSeed: '', approvalMode: 'AUTO' });
      setFormErrors({});
      setActionError(null);
    },
    onError: (err: unknown) => setActionError(presentError(err, 'The run could not be started.')),
  });

  const cancelMutation = useMutation({
    mutationFn: cancelRun,
    onSuccess: () => {
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: ['runs'] });
    },
    onError: (err: unknown) => setActionError(presentError(err, 'The cancel request was refused.')),
  });

  const pauseMutation = useMutation({
    mutationFn: pauseRun,
    onSuccess: () => {
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: ['runs'] });
    },
    onError: (err: unknown) => setActionError(presentError(err, 'The pause request was refused.')),
  });

  const resumeMutation = useMutation({
    mutationFn: resumeRun,
    onSuccess: () => {
      setActionError(null);
      queryClient.invalidateQueries({ queryKey: ['runs'] });
    },
    onError: (err: unknown) => setActionError(presentError(err, 'The resume request was refused.')),
  });

  useEffect(() => {
    // S1 whitelist: only lifecycle events refresh the list; run.progress is
    // consumed precisely by RunDetailView via runId-matched invalidation.
    if (isRunLifecycleEvent(lastMessage?.type ?? '')) {
      queryClient.invalidateQueries({ queryKey: ['runs'] });
    }
  }, [lastMessage, queryClient]);

  // S3: precise invalidation — streaming/lifecycle events for the expanded run
  // refresh its trajectory/tool-calls only (never the whole list).
  useEffect(() => {
    const t = lastMessage?.type ?? '';
    const runId = (lastMessage?.payload?.runId as string | undefined) ?? '';
    if (!runId || runId !== expandedRun) return;
    if (t === 'run.iteration' || t === 'run.progress' || t === 'run.completed') {
      queryClient.invalidateQueries({ queryKey: ['run-trajectory', runId] });
      queryClient.invalidateQueries({ queryKey: ['run-toolcalls', runId] });
    }
  }, [lastMessage, expandedRun, queryClient]);

  // H2: a permalink opened in a fresh tab (or a link inside the app) expands the
  // run it names. The URL stays the source of truth for what is open.
  useEffect(() => {
    if (!linkedRunId) {
      // Collapsing from the row clears `?run=`; drop the row-origin flag too so
      // the next real permalink still counts as a deep link.
      toggledFromRowRef.current = false;
      return;
    }
    const fromRow = toggledFromRowRef.current;
    toggledFromRowRef.current = false;
    if (!fromRow) pendingScrollRunRef.current = linkedRunId;
    setExpandedRun(linkedRunId);
  }, [linkedRunId]);

  /** Expands/collapses a run and keeps the permalink in step with the panel. */
  const toggleRun = (runId: string) => {
    const next = expandedRun === runId ? null : runId;
    // Opening from the row itself is not a deep link: the row is already in
    // view, so the URL sync below must not trigger a scroll or a flash.
    toggledFromRowRef.current = true;
    pendingScrollRunRef.current = null;
    setExpandedRun(next);
    const params = new URLSearchParams(searchParams);
    if (next) params.set('run', next);
    else params.delete('run');
    setSearchParams(params, { replace: true });
  };

  /**
   * Both close paths (the header toggle and the form's Cancel) route through here.
   * A confirmed FULL belongs to the form session that confirmed it: keeping it
   * would reopen the form with FULL already checked, bypassing the confirmation
   * the next run is supposed to require (mirrors KanbanBoard.closeCreateModal).
   * Other fields survive an accidental dismissal.
   */
  const closeStartForm = useCallback(() => {
    setShowForm(false);
    setFormErrors({});
    setPendingFullMode(false);
    setForm((current) =>
      current.approvalMode === 'FULL' ? { ...current, approvalMode: 'AUTO' } : current,
    );
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const errors: Record<string, string> = {};
    if (!form.agentId) errors.agentId = 'Agent selection is required';
    if (!form.promptSeed.trim()) errors.promptSeed = 'Prompt seed is required';
    setFormErrors(errors);
    if (Object.keys(errors).length > 0) return;
    createMutation.mutate(form);
  };

  const healthyAgents = agents?.filter((a) => a.healthStatus === 'HEALTHY' || a.healthStatus === 'DEGRADED') ?? [];
  const agentMap = new Map(agents?.map((a) => [a.id, a]) ?? []);

  // Truthful identity: a run keeps only its agentId, so an agent the roster
  // cannot name is unavailable — never a short uuid or an invented producer.
  const agentNameOf = (agentId: string): string =>
    agentMap.get(agentId)?.name ?? 'Agent unavailable';

  const filteredRuns = (runs?.filter((run) => {
    if (filterStatus && run.status !== filterStatus) return false;
    if (filterAgent && run.agentId !== filterAgent) return false;
    return true;
  }) ?? []).slice().sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  const narrowRuns = useMediaQuery('(max-width: 767px)');
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(filteredRuns.length / RUN_PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const pagedRuns = filteredRuns.slice((safePage - 1) * RUN_PAGE_SIZE, safePage * RUN_PAGE_SIZE);
  const runsLoaded = runs !== undefined;
  const linkedRunMissing = Boolean(linkedRunId)
    && !isLoading
    && !error
    && runsLoaded
    && !(runs ?? []).some((r) => r.id === linkedRunId);

  // CREW-F9: a permalinked run may sit off the first page (newest-first sort);
  // jump to the page that holds it before scrolling.
  useEffect(() => {
    if (!linkedRunId || !runs) return;
    const idx = filteredRuns.findIndex((r) => r.id === linkedRunId);
    if (idx < 0) return;
    const targetPage = Math.floor(idx / RUN_PAGE_SIZE) + 1;
    setPage((current) => (current === targetPage ? current : targetPage));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedRunId, runs, filterStatus, filterAgent]);

  // CREW-F9: scroll a permalinked row into view and flash it so a deep link
  // (or an "Open run" click) cannot leave the operator hunting off-screen.
  // A row's Details click is already visible and is skipped via the intent ref.
  useEffect(() => {
    if (!expandedRun || !runsLoaded) return;
    if (pendingScrollRunRef.current !== expandedRun) return;
    const escapedRunId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
      ? CSS.escape(expandedRun)
      : expandedRun;
    const target = document.querySelector(`[data-run-id="${escapedRunId}"]`);
    if (!(target instanceof HTMLElement)) return;
    pendingScrollRunRef.current = null;
    target.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    setFlashRunId(expandedRun);
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = null;
      setFlashRunId(null);
    }, 1600);
  }, [expandedRun, runsLoaded, safePage]);

  useEffect(() => () => {
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
  }, []);

  /** Clears an invalid `?run=` permalink and any active filters back to the full list. */
  const clearLinkedRun = () => {
    setExpandedRun(null);
    setFilterStatus('');
    setFilterAgent('');
    const params = new URLSearchParams(searchParams);
    params.delete('run');
    setSearchParams(params, { replace: true });
  };

  // CREW-F10: the create response may omit the frozen core/mode until the run
  // is admitted. The run belongs to this agent, so its frozen pair is the
  // evidence to show instead of "runtime unknown" for the whole run.
  const runtimeOf = (run: Run): { coreId: string | null; executionMode: string | null } => {
    if (run.coreId || run.executionMode) {
      return { coreId: run.coreId ?? null, executionMode: run.executionMode ?? null };
    }
    const agent = agentMap.get(run.agentId);
    return { coreId: agent?.adkProvider ?? null, executionMode: agent?.executionMode ?? null };
  };

  const getDuration = (run: { createdAt: string; completedAt: string | null }): string => {
    const start = new Date(run.createdAt);
    const end = run.completedAt ? new Date(run.completedAt) : new Date();
    const diffMs = Math.max(0, end.getTime() - start.getTime());
    if (diffMs < 60000) return `${Math.floor(diffMs / 1000)}s`;
    if (diffMs < 3600000) return `${Math.floor(diffMs / 60000)}m ${Math.floor((diffMs % 60000) / 1000)}s`;
    return `${Math.floor(diffMs / 3600000)}h ${Math.floor((diffMs % 3600000) / 60000)}m`;
  };

  return (
    <div className="mx-auto w-full min-w-0 max-w-[1400px] p-4 pb-24 sm:p-6 sm:pb-24">
      <PageHeader
        title="Runs"
        description="Every run this workspace started: the runtime it ran on, the usage it reported, and the evidence behind each status."
        actions={
          <Button onClick={() => (showForm ? closeStartForm() : setShowForm(true))}>
            {showForm ? 'Cancel' : '+ Start Run'}
          </Button>
        }
      />

      {actionError && (
        <div className="mb-3">
          <ErrorNotice presented={actionError} />
        </div>
      )}

      {/* Filters — the existing status/agent filters on the shared FilterBar. */}
      <div className="filter-bar mb-4">
        <FilterBar label="Run filters">
          <Field id="run-filter-status" label="Status">
            {(props) => (
              <Select
                {...props}
                className={FILTER_CONTROL}
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value as RunStatus | '')}
              >
                <option value="">All Statuses</option>
                <option value="PENDING">PENDING</option>
                <option value="RUNNING">RUNNING</option>
                <option value="PAUSED">PAUSED</option>
                <option value="COMPLETED">COMPLETED</option>
                <option value="FAILED">FAILED</option>
                <option value="CANCELLED">CANCELLED</option>
                <option value="ABORTED">ABORTED</option>
              </Select>
            )}
          </Field>
          <Field id="run-filter-agent" label="Agent">
            {(props) => (
              <Select
                {...props}
                className={FILTER_CONTROL}
                value={filterAgent}
                onChange={(e) => setFilterAgent(e.target.value)}
              >
                <option value="">All Agents</option>
                {agents?.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </Select>
            )}
          </Field>
        </FilterBar>
      </div>

      {/* Start Run form — shared Field/Select/Textarea anatomy, legacy hooks kept
          for the `runs-page`/journey E2E contracts (`.form-card`, `.error-text`,
          `button[type="submit"]`). */}
      {showForm && (
        <form
          className="card form-card mb-4 rounded-lg border border-border bg-card p-4 sm:p-5"
          onSubmit={handleSubmit}
          noValidate
        >
          <h3 className="mb-4 text-sm leading-[22px] font-semibold text-foreground">Start New Run</h3>
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div className={formErrors.agentId ? 'error-text text-destructive' : undefined}>
              <Field id="run-form-agent" label="Agent *" error={formErrors.agentId}>
                {(props) => (
                  <Select
                    {...props}
                    className="bg-background"
                    value={form.agentId}
                    onChange={(e) => setForm({ ...form, agentId: e.target.value })}
                  >
                    <option value="">Select healthy agent...</option>
                    {healthyAgents.map((a) => (
                      <option key={a.id} value={a.id}>{a.name} ({a.healthStatus})</option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            <div className={`sm:col-span-2 ${formErrors.promptSeed ? 'error-text text-destructive' : ''}`}>
              <Field id="run-form-prompt" label="Prompt Seed *" error={formErrors.promptSeed}>
                {(props) => (
                  <Textarea
                    {...props}
                    className="min-h-20 resize-y bg-background"
                    value={form.promptSeed}
                    onChange={(e) => setForm({ ...form, promptSeed: e.target.value })}
                    rows={4}
                    placeholder="Describe what the agent should do..."
                  />
                )}
              </Field>
            </div>
            <div className="form-field full-width flex flex-col gap-1.5 sm:col-span-2">
              <span className="text-[10.5px] font-semibold tracking-[.8px] text-muted-foreground uppercase">
                Approval
              </span>
              <ApprovalModeControl
                value={form.approvalMode}
                onChange={(mode: ApprovalMode) => setForm({ ...form, approvalMode: mode })}
                onFullRequest={() => setPendingFullMode(true)}
              />
            </div>
          </div>
          <div className="mt-4 flex gap-2">
            <Button type="submit" busy={createMutation.isPending} busyLabel="Starting...">
              Start Run
            </Button>
            <Button type="button" variant="outline" onClick={closeStartForm}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      {/* FULL is the only mode that needs a confirmation: it removes the
          approval wait for every tool action this run takes. */}
      <ConfirmDialog
        open={pendingFullMode}
        danger
        title="Use Full approval mode for this run?"
        message="Every tool action this run takes will run without asking, including destructive and host-file operations. Only clarification, question and review checkpoints will still stop for you. This applies to this run only."
        onConfirm={() => {
          setPendingFullMode(false);
          setForm((current) => ({ ...current, approvalMode: 'FULL' }));
        }}
        onCancel={() => setPendingFullMode(false)}
      />

      {isLoading && <StateNotice kind="loading" title="Loading runs…" />}
      {error && (
        <ErrorNotice
          presented={presentError(error, 'Failed to load runs.')}
          onRetry={() => { void refetchRuns(); }}
        />
      )}
      {linkedRunMissing && (
        <div
          role="status"
          data-testid="run-not-found"
          className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm leading-[22px] text-warning"
        >
          <span className="min-w-0 break-words">
            Run not found — the link may be stale, or the run was removed.
          </span>
          <Button type="button" variant="outline" size="sm" onClick={clearLinkedRun}>
            Show all runs
          </Button>
        </div>
      )}

      {!error && !isLoading && filteredRuns.length === 0 && (
        <StateNotice
          kind="empty"
          title={runs?.length === 0 ? 'No runs yet' : 'No runs match your filters'}
          message={
            runs?.length === 0
              ? 'Start one above with a healthy agent and a prompt seed.'
              : 'Clear one of the status or agent filters to see the rest of the history.'
          }
        />
      )}

      {filteredRuns.length > 0 && (
        <SectionCard title="Run History" count={filteredRuns.length}>
          {!narrowRuns && (
            <p className="mb-2 text-xs leading-[18px] text-muted-foreground sm:hidden">
              Swipe table horizontally for actions →
            </p>
          )}
          {narrowRuns ? (
            <div className="space-y-2" data-testid="run-cards">
              {pagedRuns.map((run) => (
                <div
                  key={run.id}
                  data-testid={`run-row-${run.id}`}
                  data-run-id={run.id}
                  className={`rounded-lg border border-border bg-card p-3${flashRunId === run.id ? ' ring-2 ring-primary' : ''}`}
                >
                  <div className="min-w-0 break-words text-sm font-medium text-foreground">{agentNameOf(run.agentId)}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <RuntimeBadge core={runtimeOf(run).coreId} mode={runtimeOf(run).executionMode} />
                    <StatusBadge status={run.status} />
                    <span className="text-xs text-muted-foreground" title={run.createdAt}>{formatTimestamp(run.createdAt)} · {getDuration(run)}</span>
                  </div>
                  {run.orcaSessionId && (
                    <div className="mt-1.5">
                      <Badge
                        variant="outline"
                        data-testid={`orca-session-badge-${run.id}`}
                        title={`Orca session ${run.orcaSessionId}`}
                        className="block max-w-full truncate border-primary/30 bg-primary/10 text-left font-mono text-[11px] text-primary"
                      >
                        Orca · {run.orcaSessionId}
                      </Badge>
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <CopyReferenceButton variant="outline" size="xs" reference={runRef(run.id, 'run')} />
                    <Link to={`/runs?run=${encodeURIComponent(run.id)}`} className={buttonVariants({ variant: 'outline', size: 'xs' })}>Open run</Link>
                    <Button variant="outline" size="sm" onClick={() => toggleRun(run.id)}>{expandedRun === run.id ? 'Hide' : 'Details'}</Button>
                    {run.status === 'RUNNING' && (runtimeOf(run).coreId !== 'orca' ? (
                      <Button variant="outline" size="sm" onClick={() => pauseMutation.mutate(run.id)}>Pause</Button>
                    ) : (
                      <Button variant="outline" size="sm" disabled title="Pause is not supported for Orca runs — use Cancel">Pause</Button>
                    ))}
                    {run.status === 'PAUSED' && (
                      <Button variant="outline" size="sm" onClick={() => resumeMutation.mutate(run.id)}>Resume</Button>
                    )}
                    {['RUNNING', 'PAUSED', 'PENDING', 'INITIALIZING'].includes(run.status) && (
                      <Button variant="destructive" size="sm" onClick={() => cancelMutation.mutate(run.id)}>Cancel</Button>
                    )}
                  </div>
                  {expandedRun === run.id && (
                    <div className="mt-3 min-w-0 max-w-full overflow-x-auto">
                      <RunDetailView runId={run.id} run={run} agentName={agentNameOf(run.agentId)} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : (
          <div className="table-wrapper min-w-0 max-w-full overflow-x-auto rounded-md border border-border">
            <table className="data-table w-full min-w-[880px] table-auto border-collapse text-sm" aria-label="Run history">
              <colgroup>
                <col style={{ width: '18%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '9%' }} />
                <col style={{ width: '6%' }} />
                <col style={{ width: '7%' }} />
                <col style={{ width: '12%' }} />
                <col style={{ width: '7%' }} />
                <col style={{ width: '31%' }} />
              </colgroup>
              <thead>
                <tr>
                  <th className={`${TH_CLASS} min-w-[160px] whitespace-nowrap`}>Agent</th>
                  <th className={TH_CLASS}>Runtime</th>
                  <th className={TH_CLASS}>Status</th>
                  <th className={TH_CLASS}>Iterations</th>
                  <th className={TH_CLASS}>Tokens</th>
                  <th className={TH_CLASS} aria-sort="descending">Created ↓</th>
                  <th className={TH_CLASS}>Duration</th>
                  <th className={TH_CLASS}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {pagedRuns.map((run) => (
                  <Fragment key={run.id}>
                    <tr
                      data-run-id={run.id}
                      data-testid={`run-row-${run.id}`}
                      className={`${expandedRun === run.id ? 'row-expanded bg-primary/10' : 'hover:bg-muted/40'}${flashRunId === run.id ? ' ring-2 ring-primary ring-inset' : ''}`}
                    >
                      <td className={`${TD_CLASS} min-w-[160px] max-w-[220px] font-medium text-foreground`} title={agentNameOf(run.agentId)}>
                        <span className="block truncate">{agentNameOf(run.agentId)}</span>
                        {run.orcaSessionId && (
                          <span
                            data-testid={`orca-session-badge-${run.id}`}
                            title={`Orca session ${run.orcaSessionId}`}
                            className="mt-1 block max-w-full truncate rounded-sm border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-left font-mono text-[10px] leading-[16px] text-primary"
                          >
                            Orca · {run.orcaSessionId}
                          </span>
                        )}
                      </td>
                      <td className={TD_CLASS}><RuntimeBadge core={runtimeOf(run).coreId} mode={runtimeOf(run).executionMode} /></td>
                      <td className={TD_CLASS} data-testid="run-status"><StatusBadge status={run.status} /></td>
                      <td className={`${TD_CLASS} tabular-nums text-foreground`}>{run.iterationCount}</td>
                      <td
                        className={`${TD_CLASS} tabular-nums text-foreground`}
                        title={runTokenTitle(run)}
                      >
                        {runTokenCell(run)}
                      </td>
                      <td className={`${TD_CLASS} whitespace-nowrap text-muted-foreground`} title={run.createdAt}>{formatTimestamp(run.createdAt)}</td>
                      <td className={`${TD_CLASS} whitespace-nowrap tabular-nums text-muted-foreground`}>{getDuration(run)}</td>
                      <td className={`${TD_CLASS} action-cell whitespace-nowrap`}>
                        <div className="flex flex-nowrap items-center justify-end gap-1 whitespace-nowrap">
                          <CopyReferenceButton
                            variant="outline"
                            size="xs"
                            reference={runRef(run.id, 'run')}
                          />
                          {/* H2: a real permalink — the id travels in the href
                              only, so an operator can reopen or share this run. */}
                          <Link
                            to={`/runs?run=${encodeURIComponent(run.id)}`}
                            className={buttonVariants({ variant: 'outline', size: 'xs' })}
                            title="Open this run's permalink"
                            aria-label={`Open run for ${agentNameOf(run.agentId)}`}
                          >
                            Open run
                          </Link>
                          <Button variant="outline" size="sm" onClick={() => toggleRun(run.id)}>
                            {expandedRun === run.id ? 'Hide' : 'Details'}
                          </Button>
                          {run.status === 'RUNNING' && (runtimeOf(run).coreId !== 'orca' ? (
                            <Button variant="outline" size="sm" onClick={() => pauseMutation.mutate(run.id)}>
                              Pause
                            </Button>
                          ) : (
                            <Button variant="outline" size="sm" disabled title="Pause is not supported for Orca runs — use Cancel">
                              Pause
                            </Button>
                          ))}
                          {run.status === 'PAUSED' && (
                            <Button variant="outline" size="sm" onClick={() => resumeMutation.mutate(run.id)}>
                              Resume
                            </Button>
                          )}
                          {['RUNNING', 'PAUSED', 'PENDING', 'INITIALIZING'].includes(run.status) && (
                            <Button variant="destructive" size="sm" onClick={() => cancelMutation.mutate(run.id)}>
                              Cancel
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {expandedRun === run.id && (
                      <tr key={`${run.id}-detail`}>
                        <td colSpan={8} className="expanded-detail min-w-0">
                          <RunDetailView runId={run.id} run={run} agentName={agentNameOf(run.agentId)} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          )}
          {pageCount > 1 && (
            <div className="mt-3 flex items-center justify-end gap-2 text-xs text-muted-foreground">
              <Button variant="outline" size="sm" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>Previous</Button>
              <span>Page {safePage} of {pageCount}</span>
              <Button variant="outline" size="sm" disabled={safePage >= pageCount} onClick={() => setPage(safePage + 1)}>Next</Button>
            </div>
          )}
        </SectionCard>
      )}
    </div>
  );
}

function RunDetailView({ runId, run, agentName }: { runId: string; run: Pick<Run, 'status' | 'totalTokensUsed' | 'usageState' | 'errorMessage' | 'errorSurface' | 'errorCode' | 'approvalMode' | 'promptSeed' | 'orcaSessionId' | 'coreId'>; agentName: string }) {
  // S3: live while RUNNING (5s), stops at terminal status.
  const live = run.status === 'RUNNING';
  const [trajCollapsed, setTrajCollapsed] = useState(false);
  const [toolsCollapsed, setToolsCollapsed] = useState(false);
  const [manifestCollapsed, setManifestCollapsed] = useState(false);
  const [expandedTurns, setExpandedTurns] = useState<Record<string, boolean>>({});
  const { data: trajectory, isLoading: trajLoading, error: trajError } = useQuery({
    queryKey: ['run-trajectory', runId],
    queryFn: () => getRunTrajectory(runId),
    enabled: true,
    refetchInterval: live ? 5000 : false,
  });

  const { data: toolCalls, isLoading: toolsLoading, error: toolsError } = useQuery({
    queryKey: ['run-toolcalls', runId],
    queryFn: () => getRunToolCalls(runId),
    enabled: true,
    refetchInterval: live ? 5000 : false,
  });

  // H2: the assembly metadata each turn received (sections, sizes, truncation,
  // degraded/dropped reasons). This is the operator's traceability view; the
  // existing service view carries no prompt content.
  const { data: manifests, isLoading: manifestLoading, error: manifestError } = useQuery({
    queryKey: ['run-context-manifest', runId],
    queryFn: () => runContextManifest(runId),
    enabled: true,
    refetchInterval: live ? 5000 : false,
  });

  return (
    <div className="run-detail-panel min-w-0 max-w-full space-y-4 p-3">
      <div className="detail-columns grid min-w-0 max-w-full grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)]">
        {/* Status, identity and usage — the fields this record actually serves. */}
        <Card className="detail-col min-w-0 gap-0 bg-muted/30 p-3">
          <h4 className="mb-2 text-xs leading-[18px] font-semibold text-muted-foreground">Status &amp; Info</h4>
          <div className="detail-info-list space-y-1.5 text-sm leading-[22px]">
            <div className="detail-info-item flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Agent</span>
              <strong className="min-w-0 truncate font-medium text-foreground">{agentName}</strong>
            </div>
            <div className="detail-info-item flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Status</span>
              <StatusBadge status={run.status} />
            </div>
            <div className="detail-info-item flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Task</span>
              <strong
                className="min-w-0 truncate font-medium text-foreground"
                title={run.promptSeed || undefined}
              >
                {run.promptSeed?.trim() ? run.promptSeed : 'No prompt recorded'}
              </strong>
            </div>
            {/* The mode the run was dispatched with — recorded, so it never
                follows a later change to the start-form selector. A legacy run
                with no stored mode reads as ASK, the backend default. */}
            <div className="detail-info-item flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Approval</span>
              <ApprovalModeBadge mode={run.approvalMode} />
            </div>
            <div className="detail-info-item flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Tokens Used</span>
              <strong className="font-medium text-foreground" title={runTokenTitle(run)}>
                {runTokenText(run)}
              </strong>
            </div>
            {run.orcaSessionId && (
              <div className="detail-info-item flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Orca Session</span>
                <strong
                  className="min-w-0 truncate font-mono font-medium text-foreground"
                  title={run.orcaSessionId}
                  data-testid={`orca-session-detail-${runId}`}
                >
                  {run.orcaSessionId}
                </strong>
              </div>
            )}
            <div className="detail-info-item flex items-center justify-between gap-2">
              <span className="text-muted-foreground">Transcript</span>
              <Link
                to={`/chat?runId=${encodeURIComponent(runId)}`}
                className={buttonVariants({ variant: 'outline', size: 'xs' })}
                aria-label={`View transcript for ${agentName}`}
              >
                View transcript
              </Link>
            </div>
            {run.errorMessage && (() => {
              const rawError = run.errorMessage;
              const humanizedError = humanizeErrorText(rawError);
              const presentedError = presentRunError(rawError, run.errorSurface, run.errorCode);
              const trimmedError = rawError.trim();
              const technicalDetail = humanizedError !== rawError
                || /^[{[]/.test(trimmedError)
                || /https?:\/\//i.test(rawError);
              return (
                <div className="detail-info-item error-detail block space-y-1">
                  <span className="text-muted-foreground">Error</span>
                  {presentedError && (
                    <ErrorNotice presented={{ ...presentedError, text: humanizedError }} />
                  )}
                  {technicalDetail && (
                    <details className="error-raw text-xs text-muted-foreground">
                      <summary className="cursor-pointer select-none">Technical details</summary>
                      <pre className="mt-1 max-h-40 overflow-auto rounded-sm border border-border bg-background p-2 font-mono text-[11px] leading-[16px] whitespace-pre-wrap break-all">
                        {rawError}
                      </pre>
                    </details>
                  )}
                </div>
              );
            })()}
          </div>
        </Card>

        {/* Trajectory */}
        <Card className="detail-col detail-col-wide min-w-0 gap-0 bg-muted/30 p-3">
          <h4 className="mb-2 flex items-center gap-2 text-xs leading-[18px] font-semibold text-muted-foreground">
            Session Trajectory
            {live && (
              <span className="winbadge rounded border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary normal-case">
                live · 5s
              </span>
            )}
            <span className="flex-1" />
            <button
              type="button"
              className="tgl rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground normal-case hover:text-foreground"
              onClick={() => setTrajCollapsed((v) => !v)}
            >
              {trajCollapsed ? '▸ expand' : '▾ collapse'}
            </button>
          </h4>
          {!trajCollapsed && (<>
          {trajLoading && <div className="mini-spinner text-xs text-muted-foreground">Loading...</div>}
          {trajError && (
            <ErrorNotice presented={presentError(trajError, 'Failed to load the session trajectory.')} />
          )}
          {!trajLoading && !trajError && (!trajectory || trajectory.length === 0) && <div className="empty-mini text-xs text-muted-foreground">No trajectory was recorded for this run.</div>}
          {trajectory && trajectory.length > 0 && (
            <div className="trajectory-list min-w-0 space-y-2">
              {trajectory.map((turn) => {
                const rawContent = turn.content;
                const previewSource = turn.role.toUpperCase() === 'ASSISTANT'
                  ? stripCliStartupBanner(rawContent)
                  : rawContent;
                const preview = previewSource.length > 200
                  ? `${previewSource.slice(0, 200)}...`
                  : previewSource;
                const expanded = Boolean(expandedTurns[turn.id]);
                const canToggle = rawContent !== preview;
                const toolCallsText = turn.toolCalls
                  ? `${turn.toolCalls.slice(0, 150)}${turn.toolCalls.length > 150 ? '...' : ''}`
                  : null;
                return (
                  <div key={turn.id} className={`trajectory-turn turn-${turn.role} min-w-0 rounded-lg border border-border bg-card p-2.5 text-sm leading-[22px]`}>
                    <div className="turn-header flex items-center gap-2 text-xs leading-[18px] text-muted-foreground">
                      <span className="turn-role font-semibold uppercase">{turn.role}</span>
                      <span className="turn-number tabular-nums">#{turn.turnNumber}</span>
                      <span className="turn-tokens ml-auto tabular-nums">
                        {orcaManagedTokenLabel(run)
                          ?? (reportedTokenCount(run) === null
                            ? 'tokens not reported'
                            : `${turn.inputTokens + turn.outputTokens} tokens`)}
                      </span>
                    </div>
                    <div className="turn-content mt-1 break-words text-foreground">
                      {expanded ? rawContent : preview}
                    </div>
                    {canToggle && (
                      <button
                        type="button"
                        className="mt-1 rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
                        onClick={() => setExpandedTurns((current) => ({
                          ...current,
                          [turn.id]: !current[turn.id],
                        }))}
                      >
                        {expanded ? 'Show less' : 'Show more'}
                      </button>
                    )}
                    {toolCallsText && (
                      <div className="turn-tools mt-1 font-mono text-[11px] text-muted-foreground">
                        {toolCallsText}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          </>)}
        </Card>

        {/* Tool Calls */}
        <Card className="detail-col gap-0 bg-muted/30 p-3">
          <h4 className="mb-2 flex items-center gap-2 text-xs leading-[18px] font-semibold text-muted-foreground">
            Tool Calls
            <span className="flex-1" />
            <button
              type="button"
              className="tgl rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground normal-case hover:text-foreground"
              onClick={() => setToolsCollapsed((v) => !v)}
            >
              {toolsCollapsed ? '▸ expand' : '▾ collapse'}
            </button>
          </h4>
          {!toolsCollapsed && (<>
          {toolsLoading && <div className="mini-spinner text-xs text-muted-foreground">Loading...</div>}
          {toolsError && (
            <ErrorNotice presented={presentError(toolsError, 'Failed to load the tool calls.')} />
          )}
          {!toolsLoading && !toolsError && (!toolCalls || toolCalls.length === 0) && <div className="empty-mini text-xs text-muted-foreground">No tool calls were recorded for this run.</div>}
          {toolCalls && toolCalls.length > 0 && (
            <div className="toolcall-list space-y-1.5">
              {toolCalls.map((tc) => (
                <div key={tc.id} className="toolcall-item min-w-0 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs">
                  <div className="toolcall-header flex min-w-0 flex-wrap items-center justify-between gap-2">
                    <span className="toolcall-name min-w-0 break-all font-mono text-foreground">{tc.toolName}</span>
                    <span className="shrink-0"><StatusBadge status={tc.status} size="sm" /></span>
                  </div>
                  <div className="toolcall-meta mt-0.5 text-xs text-muted-foreground">{tc.latencyMs}ms</div>
                </div>
              ))}
            </div>
          )}
          </>)}
        </Card>
      </div>

      {/* H2: how each turn's context was assembled — the traceability view QA
          could only reach through raw tool JSON before. */}
      <Card className="detail-manifest gap-0 bg-muted/30 p-3">
        <h4 className="mb-2 flex items-center gap-2 text-xs leading-[18px] font-semibold text-muted-foreground">
          Context Manifest
          <span className="flex-1" />
          <button
            type="button"
            className="tgl rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground normal-case hover:text-foreground"
            onClick={() => setManifestCollapsed((v) => !v)}
          >
            {manifestCollapsed ? '▸ expand' : '▾ collapse'}
          </button>
        </h4>
        {!manifestCollapsed && (<>
          {manifestLoading && <div className="mini-spinner text-xs text-muted-foreground">Loading...</div>}
          {manifestError && (
            <ErrorNotice presented={presentError(manifestError, 'Failed to load the context manifest.')} />
          )}
          {!manifestLoading && !manifestError && (!manifests || manifests.length === 0) && (
            <div className="empty-mini text-xs text-muted-foreground">No context manifest recorded for this run.</div>
          )}
          {manifests && manifests.length > 0 && (
            <div className="manifest-list space-y-2">
              {manifests.map((turn) => (
                <ManifestTurn key={turn.turnNumber} turn={turn} />
              ))}
            </div>
          )}
        </>)}
      </Card>
    </div>
  );
}

/**
 * A section's sources are agent/entity ids as often as they are qmd:// labels
 * (policy ships the agent UUID), so ids never reach visible copy.
 */
function manifestSourceLabel(source: string): string | null {
  const cleaned = sanitizeTechnicalText(source)
    .replace(/\s*\[id\]\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned === '' ? null : cleaned;
}

function manifestSourceSummary(sources: string[]): string {
  const labels = sources
    .map(manifestSourceLabel)
    .filter((label): label is string => label !== null);
  if (labels.length > 0) {
    return labels.join(' · ');
  }
  return sources.length === 1 ? '1 source' : `${sources.length} sources`;
}

/** One turn's assembly metadata: human labels first, codes as the reason trail. */
function ManifestTurn({ turn }: { turn: MemoryManifestView }) {
  return (
    <div className="manifest-turn rounded-lg border border-border bg-card p-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-muted-foreground">
        <span className="font-semibold tracking-wide text-foreground uppercase">Turn #{turn.turnNumber}</span>
        <span className="tabular-nums">{turn.estimatedTokens.toLocaleString()} est. tokens</span>
        <span className="tabular-nums">budget {turn.maxChars.toLocaleString()} chars</span>
        {turn.adapter && <span>via {turn.adapter}</span>}
        {turn.createdAt && <span className="ml-auto tabular-nums">{formatTimestamp(turn.createdAt)}</span>}
      </div>
      <ul className="manifest-sections mt-1.5 space-y-1">
        {turn.sections.map((section: MemoryManifestSection) => (
          <li key={section.id} className="flex flex-wrap items-baseline gap-1.5 text-foreground">
            <span className="font-medium">{humanContextLabel(section.id)}</span>
            {section.sources.length > 0 && (
              <span className="text-muted-foreground">{manifestSourceSummary(section.sources)}</span>
            )}
            <span className="ml-auto tabular-nums text-muted-foreground">
              {section.chars.toLocaleString()} chars · {section.tokens.toLocaleString()} tokens
            </span>
            {section.truncated && <span className="text-warning">truncated</span>}
          </li>
        ))}
      </ul>
      {turn.degraded.length > 0 && (
        <div className="manifest-degraded mt-1.5 text-warning">
          Degraded:{' '}
          {turn.degraded.map((code) => (
            <span key={code} className="mr-2">
              {humanContextLabel(code)} <code className="font-mono text-[10.5px] text-muted-foreground">{code}</code>
            </span>
          ))}
        </div>
      )}
      {turn.dropped.length > 0 && (
        <div className="manifest-dropped mt-1 text-muted-foreground">
          Dropped over budget: {turn.dropped.map((code) => humanContextLabel(code)).join(', ')}
        </div>
      )}
    </div>
  );
}
