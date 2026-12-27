import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { listJobs, createJob, updateJob, deleteJob, pauseJob, resumeJob, triggerJob } from '../api/ariaJobs';
import { listDefinitions } from '../api/dynamicWorkflows';
import type { ScheduledJob, CreateScheduledJobRequest, JobCategory, JobStatus, JobTargetType } from '../types';
import { apiErrorMessage } from '../api/operatorSession';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FilterBar } from '../components/layout/FilterBar';
import { PageFrame } from '../components/layout/PageFrame';
import { PageHeader } from '../components/layout/PageHeader';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { ChoiceControl } from '../components/ui/choice-control';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { Select } from '../components/ui/select';
import { Textarea } from '../components/ui/textarea';
import { formatTimestamp } from '../utils/formatTime';

// Spring cron accepts the three-letter month and weekday names as aliases for
// their numbers (case-insensitive); the preview must accept the same grammar
// or a job the backend schedules is blocked as invalid here.
const MONTH_NAMES: Record<string, number> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
};
const DOW_NAMES: Record<string, number> = {
  SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6,
};

/** Resolve one cron atom: a plain number or a named alias from `names`. */
function parseCronAtom(atom: string, names?: Record<string, number>): number {
  const named = names?.[atom.toUpperCase()];
  if (named !== undefined) return named;
  // Only all-digit atoms are numbers: parseInt('9x') would silently accept junk.
  return /^\d+$/.test(atom) ? parseInt(atom, 10) : NaN;
}

/** Parse a single cron field into an array of allowed values. */
function parseCronField(
  field: string,
  min: number,
  max: number,
  names?: Record<string, number>,
): number[] {
  const values = new Set<number>();
  const parts = field.split(',');
  for (const part of parts) {
    if (part === '*') {
      for (let i = min; i <= max; i++) values.add(i);
    } else if (part.includes('/')) {
      const [range, stepStr] = part.split('/');
      const step = parseInt(stepStr, 10);
      if (!step || step < 1) continue; // guard against */0 freeze
      const [rawStart, rawEnd] = range === '*' ? ['', ''] : range.split('-');
      const start = range === '*' ? min : parseCronAtom(rawStart, names);
      const end = range === '*'
        ? max
        : rawEnd === undefined ? max : parseCronAtom(rawEnd, names);
      for (let i = isNaN(start) ? min : start; i <= (isNaN(end) ? max : end); i += step) {
        values.add(i);
      }
    } else if (part.includes('-')) {
      const [rawStart, rawEnd] = part.split('-');
      const start = parseCronAtom(rawStart, names);
      const end = parseCronAtom(rawEnd, names);
      if (!isNaN(start) && !isNaN(end)) {
        for (let i = start; i <= end; i++) values.add(i);
      }
    } else {
      const v = parseCronAtom(part, names);
      if (!isNaN(v)) values.add(v);
    }
  }
  return [...values].filter((value) => value >= min && value <= max).sort((a, b) => a - b);
}

// Cron macros accepted by the backend map onto their canonical 5-field schedule
// so the preview agrees with the server-side normalization.
const CRON_MACROS: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@midnight': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
};

/** Compute the next N fire times from a cron macro, 5-field, or Spring 6-field cron expression. */
function getNextCronRuns(expr: string, count = 3): Date[] | null {
  const expanded = CRON_MACROS[expr.trim().toLowerCase()] ?? expr.trim();
  const rawFields = expanded.split(/\s+/);
  // Spring cron accepts a leading seconds column (6 fields). The preview
  // resolves to the minute, so drop the seconds column and preview the
  // remaining 5; any other field count stays invalid.
  const fields = rawFields.length === 6 ? rawFields.slice(1) : rawFields;
  if (fields.length !== 5) return null;
  try {
    const mins = parseCronField(fields[0], 0, 59);
    const hrs = parseCronField(fields[1], 0, 23);
    const days = parseCronField(fields[2], 1, 31);
    const months = parseCronField(fields[3], 1, 12, MONTH_NAMES);
    // Spring accepts both 0 and 7 for Sunday (0=Sunday); collapse 7 onto 0 so
    // `0 9 * * 7` previews as valid instead of being filtered out as out of range.
    const dows = [...new Set(parseCronField(fields[4], 0, 7, DOW_NAMES).map((v) => (v === 7 ? 0 : v)))]
      .sort((a, b) => a - b);

    const results: Date[] = [];
    const from = new Date();
    from.setUTCSeconds(0, 0);
    from.setUTCMinutes(from.getUTCMinutes() + 1); // start from next minute (cron is UTC)

    // bound the minute scan (JOB-F5): 366 days is more than enough for a valid cron
    const limit = new Date(from.getTime() + 366 * 24 * 60 * 60 * 1000);

    let cursor = new Date(from);
    while (results.length < count && cursor <= limit) {
      const m = cursor.getUTCMonth() + 1;
      const d = cursor.getUTCDate();
      const h = cursor.getUTCHours();
      const mn = cursor.getUTCMinutes();
      const dw = cursor.getUTCDay();

      if (months.includes(m) && days.includes(d) && hrs.includes(h) && mins.includes(mn) && dows.includes(dw)) {
        results.push(new Date(cursor));
      }
      cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
    }
    return results.length > 0 ? results : null;
  } catch {
    return null;
  }
}

const DOW_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_LABELS = [
  '', 'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function formatCronClock(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** Plain-language summary for the common recurring cron shapes; null when unknown. */
export function describeCronSchedule(expression: string): string | null {
  const trimmed = expression.trim();
  if (!trimmed) return null;
  const expanded = CRON_MACROS[trimmed.toLowerCase()] ?? trimmed;
  const rawFields = expanded.split(/\s+/);
  const fields = rawFields.length === 6 ? rawFields.slice(1) : rawFields;
  if (fields.length !== 5) return null;
  const [minField, hourField, domField, monField, dowField] = fields;

  const everyMinuteMatch = /^\*\/(\d+)$/.exec(minField);
  if (
    everyMinuteMatch
    && hourField === '*'
    && domField === '*'
    && monField === '*'
    && dowField === '*'
  ) {
    const step = Number(everyMinuteMatch[1]);
    if (step >= 1 && step <= 59) return `Every ${step} min`;
  }

  const minute = parseCronAtom(minField);
  if (Number.isNaN(minute)) return null;

  if (hourField === '*' && domField === '*' && monField === '*' && dowField === '*') {
    return minute === 0
      ? 'Every hour'
      : `Every hour at :${String(minute).padStart(2, '0')}`;
  }

  const hour = parseCronAtom(hourField);
  if (Number.isNaN(hour)) return null;
  const clock = formatCronClock(hour, minute);

  if (domField === '*' && monField === '*') {
    if (dowField === '*') return `Daily at ${clock}`;
    if (dowField.includes('-') || dowField.includes(',')) {
      const dows = [...new Set(
        parseCronField(dowField, 0, 7, DOW_NAMES).map((value) => (value === 7 ? 0 : value)),
      )];
      const labels = dows.map((dow) => DOW_LABELS[dow]).filter(Boolean);
      if (labels.length > 0) return `Weekly on ${labels.join(', ')} at ${clock}`;
    }
    const dow = parseCronAtom(dowField, DOW_NAMES);
    if (!Number.isNaN(dow)) {
      const day = DOW_LABELS[dow === 7 ? 0 : dow];
      if (day) return `Weekly on ${day} at ${clock}`;
    }
    return null;
  }

  if (monField === '*' && dowField === '*') {
    const dom = parseCronAtom(domField);
    if (!Number.isNaN(dom)) return `Monthly on day ${dom} at ${clock}`;
  }

  if (dowField === '*') {
    const dom = parseCronAtom(domField);
    const mon = parseCronAtom(monField, MONTH_NAMES);
    if (!Number.isNaN(dom) && !Number.isNaN(mon)) {
      const month = MONTH_LABELS[mon];
      if (month) return `Yearly on ${month} ${dom} at ${clock}`;
    }
  }

  return null;
}

type TabFilter = 'ALL' | JobCategory;

/** Status tone carried by a dot so it survives the Badge variant's own colours. */
function statusDot(status: JobStatus): string {
  if (status === 'ACTIVE') return 'bg-success';
  if (status === 'PAUSED') return 'bg-warning';
  return 'bg-muted-foreground';
}

// The shared Select keeps its token anatomy; the filter bar only widens it.
const FILTER_CONTROL = 'w-auto! min-w-[9.5rem]';

// `.modal-dialog` is retained as the scheduled-jobs E2E hook. Its legacy
// unlayered paint is retired, so the token utilities below are the dialog's
// only surface (C card fill, 10px radius, 1px border, bounded height).
const DIALOG_SHELL =
  'modal-dialog z-50! max-h-[85vh] overflow-y-auto gap-0 rounded-[10px]! border border-border! bg-card! bg-none! p-0! text-card-foreground! shadow-lg!';
const DIALOG_TITLE = 'm-0 text-base leading-[22px] font-semibold tracking-normal text-foreground';
const DIALOG_FIELD_OVERRIDES =
  '[&_label]:mt-0 [&_label]:mb-0 [&_label]:text-[13px] [&_label]:leading-5'
  + ' [&_label]:normal-case [&_label]:tracking-normal [&_label]:text-foreground'
  + ' [&_p]:m-0 [&_p]:text-xs [&_p]:leading-[18px]';
const DIALOG_CONTROL_CLASS = 'h-8';

export function ScheduledJobsPage() {
  const queryClient = useQueryClient();
  const [categoryFilter, setCategoryFilter] = useState<TabFilter>('ALL');
  const [statusFilter, setStatusFilter] = useState<JobStatus | ''>('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingJob, setEditingJob] = useState<ScheduledJob | null>(null);
  // Job awaiting delete confirmation. Deletion is irreversible, so the control
  // only opens the shared dialog (Task 10).
  const [deletingJob, setDeletingJob] = useState<ScheduledJob | null>(null);
  // Operation feedback — the page has no global toast, so keep a local notice
  // (replaces the previous blocking alert() calls).
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 2800);
    return () => clearTimeout(t);
  }, [toastMsg]);

  const categoryParam = categoryFilter === 'ALL' ? undefined : categoryFilter;
  const statusParam = statusFilter || undefined;

  const { data: jobs = [], isLoading, isError, error: jobsError } = useQuery({
    queryKey: ['scheduled-jobs', categoryParam, statusParam],
    queryFn: () => listJobs({ category: categoryParam, status: statusParam }),
  });

  const deleteMut = useMutation({ mutationFn: deleteJob, onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['scheduled-jobs'] }); setDeletingJob(null); }, onError: (err: unknown) => { setToastMsg(apiErrorMessage(err, (err as Error)?.message ?? 'Operation failed.')); setDeletingJob(null); } });
  const pauseMut = useMutation({ mutationFn: pauseJob, onSuccess: () => queryClient.invalidateQueries({ queryKey: ['scheduled-jobs'] }), onError: (err: unknown) => { setToastMsg(apiErrorMessage(err, (err as Error)?.message ?? 'Operation failed.')); } });
  const resumeMut = useMutation({ mutationFn: resumeJob, onSuccess: () => queryClient.invalidateQueries({ queryKey: ['scheduled-jobs'] }), onError: (err: unknown) => { setToastMsg(apiErrorMessage(err, (err as Error)?.message ?? 'Operation failed.')); } });
  const triggerMut = useMutation({
    mutationFn: (job: ScheduledJob) => triggerJob(job.id),
    onSuccess: (_result, job) => {
      setToastMsg(`Triggered "${job.title}".`);
      queryClient.invalidateQueries({ queryKey: ['scheduled-jobs'] });
    },
    onError: (err: unknown) => {
      setToastMsg(apiErrorMessage(err, (err as Error)?.message ?? 'Trigger failed.'));
    },
  });
  const triggeringJobId = triggerMut.isPending ? triggerMut.variables?.id ?? null : null;

  const categoryEmoji: Record<string, string> = { REMINDER: '🔔', MONITOR: '📊', BRIEF: '📋' };

  const [form, setForm] = useState<CreateScheduledJobRequest>({
    scheduleType: 'RECURRING', category: 'REMINDER', title: '',
    scheduleExpression: '', notificationTitle: '', notificationBody: '',
    targetType: 'NOTIFICATION', workflowSlug: '', workflowInputsJson: '',
  });
  const [cronPreview, setCronPreview] = useState<Date[] | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const { data: workflowDefs = [] } = useQuery({
    queryKey: ['workflow-definitions', 'ACTIVE'],
    queryFn: () => listDefinitions(undefined, 'ACTIVE'),
    enabled: modalOpen && form.targetType === 'WORKFLOW',
  });

  const openCreateModal = () => {
    setEditingJob(null);
    setForm({
      scheduleType: 'RECURRING', category: 'REMINDER', title: '', scheduleExpression: '',
      notificationTitle: '', notificationBody: '',
      targetType: 'NOTIFICATION', workflowSlug: '', workflowInputsJson: '',
    });
    setCronPreview(null);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (job: ScheduledJob) => {
    setEditingJob(job);
    setForm({
      scheduleType: job.scheduleType,
      category: job.category,
      title: job.title,
      scheduleExpression: job.scheduleExpression,
      notificationTitle: job.notificationTitle,
      notificationBody: job.notificationBody ?? '',
      targetType: job.targetType ?? 'NOTIFICATION',
      workflowSlug: job.workflowSlug ?? '',
      workflowInputsJson: job.workflowInputsJson ?? '',
    });
    if (job.scheduleType === 'RECURRING') {
      setCronPreview(getNextCronRuns(job.scheduleExpression));
    } else {
      setCronPreview(null);
    }
    setFormError(null);
    setModalOpen(true);
  };

  const updateForm = <K extends keyof CreateScheduledJobRequest>(key: K, value: CreateScheduledJobRequest[K]) => {
    setForm(prev => {
      const next = { ...prev, [key]: value };
      if (key === 'scheduleExpression' && next.scheduleType === 'RECURRING') {
        setCronPreview(getNextCronRuns(value as string));
      } else if (key === 'scheduleType') {
        if (value === 'RECURRING' && next.scheduleExpression) {
          setCronPreview(getNextCronRuns(next.scheduleExpression));
        } else {
          setCronPreview(null);
        }
      }
      return next;
    });
  };

  const createMut = useMutation({
    mutationFn: createJob,
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['scheduled-jobs'] }); setModalOpen(false); },
    onError: (err: unknown) => {
      const message = apiErrorMessage(err, 'Create failed.');
      setFormError(message);
      setToastMsg(message);
    },
  });
  const updateMut = useMutation({
    mutationFn: (req: { id: string; data: CreateScheduledJobRequest }) => updateJob(req.id, req.data),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['scheduled-jobs'] }); setModalOpen(false); },
    onError: (err: unknown) => {
      const message = apiErrorMessage(err, 'Update failed.');
      setFormError(message);
      setToastMsg(message);
    },
  });

  const oneShotDate = form.scheduleType === 'ONE_SHOT' && form.scheduleExpression
    ? new Date(form.scheduleExpression)
    : null;
  const scheduleError = form.scheduleExpression.trim() === ''
    ? null
    : form.scheduleType === 'RECURRING'
      ? (cronPreview === null ? 'Enter a valid 5-field cron (min hour day month weekday), 6-field Spring cron, or @daily/@hourly/@weekly/@monthly/@midnight.' : null)
      : (oneShotDate === null || Number.isNaN(oneShotDate.getTime())
          ? 'Enter a valid ISO-8601 timestamp, e.g. 2027-01-01T09:00:00Z.'
          : oneShotDate.getTime() <= Date.now() ? 'One-shot time must be in the future.' : null);

  const workflowSlugError = form.targetType === 'WORKFLOW' && !form.workflowSlug?.trim()
    ? 'Select an active workflow.' : null;
  const workflowInputsError = (() => {
    if (form.targetType !== 'WORKFLOW') return null;
    const raw = (form.workflowInputsJson ?? '').trim();
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return 'Workflow inputs must be a JSON object.';
      }
    } catch {
      return 'Workflow inputs must be valid JSON.';
    }
    return null;
  })();

  const handleSubmit = () => {
    if (scheduleError) {
      setFormError(scheduleError);
      return;
    }
    if (workflowSlugError) {
      setFormError(workflowSlugError);
      return;
    }
    if (workflowInputsError) {
      setFormError(workflowInputsError);
      return;
    }
    setFormError(null);
    const targetType: JobTargetType = form.targetType ?? 'NOTIFICATION';
    const payload: CreateScheduledJobRequest = {
      ...form,
      targetType,
      workflowSlug: targetType === 'WORKFLOW' ? form.workflowSlug?.trim() : null,
      workflowInputsJson: targetType === 'WORKFLOW' && form.workflowInputsJson?.trim()
        ? form.workflowInputsJson.trim() : null,
    };
    if (editingJob) {
      updateMut.mutate({ id: editingJob.id, data: payload });
    } else {
      createMut.mutate(payload);
    }
  };

  return (
    <PageFrame>
    <div className="page scheduled-jobs-page space-y-4">
      <PageHeader
        title="Scheduled Jobs"
        description="One-shot and recurring agent jobs, their next fire time and the notification they deliver."
        actions={<Button size="sm" onClick={openCreateModal}>+ New Job</Button>}
      />

      <FilterBar label="Job filters">
        <Field id="job-filter-category" label="Category">
          {(control) => (
            <Select
              {...control}
              className={FILTER_CONTROL}
              value={categoryFilter}
              onChange={e => setCategoryFilter(e.target.value as TabFilter)}
            >
              <option value="ALL">All</option>
              <option value="REMINDER">{categoryEmoji.REMINDER} Reminder</option>
              <option value="MONITOR">{categoryEmoji.MONITOR} Monitor</option>
              <option value="BRIEF">{categoryEmoji.BRIEF} Brief</option>
            </Select>
          )}
        </Field>
        <Field id="job-filter-status" label="Status">
          {(control) => (
            <Select
              {...control}
              className={FILTER_CONTROL}
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value as JobStatus | '')}
            >
              <option value="">All Status</option>
              <option value="ACTIVE">Active</option>
              <option value="PAUSED">Paused</option>
              <option value="COMPLETED">Completed</option>
            </Select>
          )}
        </Field>
      </FilterBar>

      {isLoading && <div className="loading-spinner"><div className="spinner" /><span>Loading jobs…</span></div>}
      {isError && <div className="px-4 py-4 text-center text-sm text-destructive">{apiErrorMessage(jobsError, 'Failed to load jobs.')}</div>}

      {!isLoading && !isError && jobs.length === 0 && (
        <div className="rounded-lg border border-dashed border-border px-6 py-10 text-center">
          <p className="text-sm text-muted-foreground">No scheduled jobs found.</p>
        </div>
      )}

      <div className="job-grid">
        {jobs.map(job => {
          const cronSummary = job.scheduleType === 'RECURRING'
            ? describeCronSchedule(job.scheduleExpression)
            : null;
          return (
          <Card key={job.id} className="job-card">
            <div className="flex flex-col gap-2 px-(--card-spacing)">
              <div className="job-card-header flex items-center gap-2">
                <span className="job-card-emoji text-xl" aria-hidden="true">{categoryEmoji[job.category] || '📌'}</span>
                <div className="job-card-title min-w-0 flex-1 truncate text-sm font-semibold text-card-foreground">{job.title}</div>
                <Badge
                  variant="outline"
                  className={`pill gap-1.5 ${
                    job.status === 'ACTIVE'
                      ? 'ok border-success/40 bg-success/10 text-success'
                      : job.status === 'PAUSED'
                        ? 'warn border-warning/40 bg-warning/10 text-warning'
                        : 'dim border-border bg-muted text-muted-foreground'
                  }`}
                >
                  <span className={`size-1.5 rounded-full ${statusDot(job.status)}`} aria-hidden="true" />
                  {job.status}
                </Badge>
              </div>
              <div className="job-card-cron flex flex-wrap items-center gap-1.5 rounded-md bg-muted px-2.5 py-1 font-mono text-xs text-foreground">
                <span>{job.scheduleExpression}</span>
                <span className="rounded-sm border border-border bg-background px-1 text-[10px] leading-[16px] text-muted-foreground">
                  UTC
                </span>
                {cronSummary && (
                  <span
                    className="font-sans text-[11px] text-muted-foreground"
                    data-testid={`job-cron-summary-${job.id}`}
                  >
                    {cronSummary}
                  </span>
                )}
              </div>
              <div className="job-card-target flex items-center gap-2">
                <Badge variant="outline" className="job-target-badge border-border bg-muted text-muted-foreground">
                  {job.targetType === 'WORKFLOW'
                    ? `Workflow: ${job.workflowSlug ?? '—'}`
                    : 'Notification'}
                </Badge>
              </div>
              <div className="job-card-meta flex justify-between text-[11px] text-muted-foreground">
                <span>Next: {formatTimestamp(job.nextFireAt)}</span>
                <span>Last: {formatTimestamp(job.lastFiredAt)}</span>
              </div>
              <div className="job-card-actions flex flex-wrap gap-1.5 border-t border-border pt-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => triggerMut.mutate(job)}
                  disabled={triggeringJobId === job.id}
                  busy={triggeringJobId === job.id}
                  busyLabel="Running…"
                >
                  Run Now
                </Button>
                {job.status === 'ACTIVE' && (
                  <Button variant="outline" size="sm" onClick={() => pauseMut.mutate(job.id)} disabled={pauseMut.isPending}>
                    {pauseMut.isPending ? 'Pausing…' : '⏸ Pause'}
                  </Button>
                )}
                {job.status === 'PAUSED' && (
                  <Button size="sm" onClick={() => resumeMut.mutate(job.id)} disabled={resumeMut.isPending}>
                    {resumeMut.isPending ? 'Resuming…' : '▶ Resume'}
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={() => openEditModal(job)}>✏️ Edit</Button>
                <Button variant="destructive" size="sm" onClick={() => setDeletingJob(job)} disabled={deleteMut.isPending}>
                  {deleteMut.isPending ? 'Deleting…' : '🗑 Delete'}
                </Button>
              </div>
            </div>
          </Card>
          );
        })}
      </div>

      {/* Create/Edit dialog. Conditionally mounted so a closed dialog leaves no
          focusable nodes behind; the shared Dialog owns Escape, backdrop close
          and focus handling. The `modal-dialog` hook stays because the
          scheduled-jobs E2E addresses it, and the title renders as `<h3>`. */}
      {modalOpen && (
        <Dialog open onOpenChange={(next) => { if (!next) setModalOpen(false); }}>
          <DialogContent
            showCloseButton={false}
            className={`${DIALOG_SHELL} flex flex-col overflow-hidden p-0!`}
            aria-modal="true"
            aria-labelledby="job-dialog-title"
            style={{ width: 'min(540px, 94vw)', maxHeight: '85vh', maxWidth: 'calc(100vw - 2rem)' }}
          >
            <div className="relative shrink-0 space-y-1 border-b border-border px-5 py-3.5">
              <DialogTitle id="job-dialog-title" render={<h3 />} className={DIALOG_TITLE}>
                {editingJob ? 'Edit Job' : 'New Job'}
              </DialogTitle>
              <DialogDescription className="m-0! text-xs! leading-[18px]! text-muted-foreground!">
                {editingJob
                  ? 'Update the schedule or the notification this job delivers.'
                  : 'Schedule a one-shot run or a recurring cron job and the notification it delivers.'}
              </DialogDescription>
              <DialogClose
                render={<Button variant="ghost" size="icon-sm" aria-label="Close job form" />}
                className="absolute top-3 right-3"
              >
                ✕
              </DialogClose>
            </div>
          <form onSubmit={(e) => { e.preventDefault(); handleSubmit(); }} className="flex min-h-0 flex-1 flex-col">
            <div className={`flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-5 py-3 ${DIALOG_FIELD_OVERRIDES}`}>
              <Field id="job-title" label="Title">
                {(control) => (
                  <Input {...control} required className={DIALOG_CONTROL_CLASS}
                    value={form.title} onChange={e => updateForm('title', e.target.value)}
                    placeholder="Daily summary brief" />
                )}
              </Field>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <Field id="job-category" label="Category">
                  {(control) => (
                    <Select {...control} className={DIALOG_CONTROL_CLASS}
                      value={form.category}
                      onChange={e => updateForm('category', e.target.value as JobCategory)}
                    >
                      <option value="REMINDER">🔔 Reminder</option>
                      <option value="MONITOR">📊 Monitor</option>
                      <option value="BRIEF">📋 Brief</option>
                    </Select>
                  )}
                </Field>
                <Field id="job-target-type" label="Target Type">
                  {(control) => (
                    <Select {...control} className={DIALOG_CONTROL_CLASS}
                      value={form.targetType ?? 'NOTIFICATION'}
                      onChange={e => updateForm('targetType', e.target.value as JobTargetType)}
                    >
                      <option value="NOTIFICATION">Notification</option>
                      <option value="WORKFLOW">Workflow</option>
                    </Select>
                  )}
                </Field>
              </div>
              {form.targetType === 'WORKFLOW' && (
                <>
                  <Field
                    id="job-workflow-slug"
                    label="Workflow"
                    error={workflowSlugError ?? undefined}
                    description="Only ACTIVE workflow definitions can be triggered."
                  >
                    {(control) => (
                      <Select {...control} className={DIALOG_CONTROL_CLASS}
                        value={form.workflowSlug ?? ''}
                        onChange={e => updateForm('workflowSlug', e.target.value)}
                      >
                        <option value="">Select a workflow…</option>
                        {workflowDefs.map(def => (
                          <option key={def.id} value={def.slug}>{def.name} ({def.slug})</option>
                        ))}
                        {form.workflowSlug && !workflowDefs.some(def => def.slug === form.workflowSlug) && (
                          <option value={form.workflowSlug}>{form.workflowSlug}</option>
                        )}
                      </Select>
                    )}
                  </Field>
                  <Field
                    id="job-workflow-inputs"
                    label="Workflow Inputs (JSON)"
                    error={workflowInputsError ?? undefined}
                    description="Optional JSON object passed as the workflow run inputs."
                  >
                    {(control) => (
                      <Textarea {...control} rows={3} className={DIALOG_CONTROL_CLASS}
                        value={form.workflowInputsJson ?? ''}
                        onChange={e => updateForm('workflowInputsJson', e.target.value)}
                        placeholder='{"key": "value"}' />
                    )}
                  </Field>
                </>
              )}
              <fieldset className="m-0 flex flex-wrap gap-4 border-0 p-0">
                <legend className="mb-1 text-[13px] leading-5 font-medium text-foreground">Schedule Type</legend>
                <label className="inline-flex min-h-8 cursor-pointer items-center gap-2 text-sm text-muted-foreground">
                  <ChoiceControl type="radio" name="scheduleType" value="ONE_SHOT"
                    checked={form.scheduleType === 'ONE_SHOT'}
                    onChange={() => updateForm('scheduleType', 'ONE_SHOT')} />
                  One-Shot
                </label>
                <label className="inline-flex min-h-8 cursor-pointer items-center gap-2 text-sm text-muted-foreground">
                  <ChoiceControl type="radio" name="scheduleType" value="RECURRING"
                    checked={form.scheduleType === 'RECURRING'}
                    onChange={() => updateForm('scheduleType', 'RECURRING')} />
                  Recurring
                </label>
              </fieldset>
              <Field
                id="job-schedule"
                label="Schedule Expression"
                error={scheduleError ?? undefined}
                description={form.scheduleType === 'RECURRING'
                  ? 'cron: min hour day month weekday (UTC), 6-field with leading seconds, or @daily/@hourly/@weekly/@monthly/@midnight'
                  : 'ISO-8601 timestamp, e.g. 2027-01-01T09:00:00Z'}
              >
                {(control) => (
                  <Input {...control} required className={DIALOG_CONTROL_CLASS}
                    value={form.scheduleExpression}
                    onChange={e => updateForm('scheduleExpression', e.target.value)}
                    placeholder={form.scheduleType === 'ONE_SHOT' ? '2027-01-01T09:00:00Z' : '0 9 * * * or @daily'} />
                )}
              </Field>
              {/* Cron Preview */}
              {form.scheduleType === 'RECURRING' && form.scheduleExpression && (
                <div className="cron-preview rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
                  {describeCronSchedule(form.scheduleExpression) && (
                    <div className="cron-preview-description mb-1 font-medium text-foreground">
                      {describeCronSchedule(form.scheduleExpression)}
                    </div>
                  )}
                  <div className="cron-preview-label mb-1 font-medium text-muted-foreground">Next 3 runs (UTC cron · local time):</div>
                  {cronPreview === null ? (
                    <div className="cron-preview-item text-destructive">Invalid expression</div>
                  ) : (
                    cronPreview.map((d, i) => (
                      <div key={i} className="cron-preview-item py-px font-mono text-foreground">{formatTimestamp(d.toISOString())}</div>
                    ))
                  )}
                </div>
              )}
              <Field id="job-notification-title" label="Notification Title">
                {(control) => (
                  <Input {...control} required className={DIALOG_CONTROL_CLASS}
                    value={form.notificationTitle}
                    onChange={e => updateForm('notificationTitle', e.target.value)}
                    placeholder="Daily brief ready" />
                )}
              </Field>
              <Field id="job-notification-body" label="Notification Body" description="Optional">
                {(control) => (
                  <Textarea {...control} rows={2} className={DIALOG_CONTROL_CLASS}
                    value={form.notificationBody}
                    onChange={e => updateForm('notificationBody', e.target.value)}
                    placeholder="Your daily summary is ready for review." />
                )}
              </Field>
            </div>
            {formError && (
              <div role="alert" className="border-t border-destructive/30 px-5 py-2 text-xs leading-[18px] text-destructive">
                {formError}
              </div>
            )}
            <div className="flex shrink-0 justify-end gap-2 border-t border-border bg-card px-5 py-3">
              <Button variant="outline" size="sm" type="button" onClick={() => setModalOpen(false)}>Cancel</Button>
              <Button size="sm" type="submit"
                disabled={createMut.isPending || updateMut.isPending
                  || Boolean(scheduleError) || Boolean(workflowSlugError)
                  || Boolean(workflowInputsError)}>
                {createMut.isPending || updateMut.isPending ? 'Saving…' : editingJob ? 'Update' : 'Create'}
              </Button>
            </div>
          </form>
          </DialogContent>
        </Dialog>
      )}

      {/* Shared destructive-action confirmation (Task 10): the Delete control
          only opens this dialog, and the deletion fires from onConfirm. */}
      <ConfirmDialog
        open={deletingJob !== null}
        title="Delete this job?"
        message={
          <>
            Delete <strong>{deletingJob?.title}</strong>? Its schedule stops
            permanently and it cannot be restored from here.
          </>
        }
        danger
        onConfirm={() => {
          if (!deletingJob) return;
          const id = deletingJob.id;
          // Closed immediately: onSuccess/onError re-clear (idempotent) so a
          // rejection can never strand the dialog open.
          setDeletingJob(null);
          deleteMut.mutate(id);
        }}
        onCancel={() => setDeletingJob(null)}
      />

      {/* ---------- Toast ---------- */}
      {toastMsg && (
        <div
          role="status"
          className="fixed right-6 bottom-6 z-50 rounded-lg border border-border bg-card px-3.5 py-2.5 text-xs text-card-foreground shadow-lg backdrop-blur"
        >
          {toastMsg}
        </div>
      )}
    </div>
    </PageFrame>
  );
}

export default ScheduledJobsPage;
