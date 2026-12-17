import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  amendReport,
  archiveReport,
  generateReport,
  getReportHtml,
  listReports,
  regenerateReport,
  reportHtmlUrl,
} from '../api/reports';
import { useWebSocketContext } from '../components/Layout';
import { apiErrorMessage } from '../api/operatorSession';
import { presentError } from '../api/errorPresentation';
import { ErrorNotice } from '../components/ErrorNotice';
import { ReportContentViewer } from '../components/ReportContentViewer';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PageHeader } from '../components/layout/PageHeader';
import { SectionCard } from '../components/layout/SectionCard';
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card, CardContent } from '../components/ui/card';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { Select } from '../components/ui/select';
import { Textarea } from '../components/ui/textarea';
import { formatTimestamp } from '../utils/formatTime';
import type {
  GenerateReportRequest,
  ReportArtifact,
  ReportStatus,
} from '../types';

interface NewReportForm {
  title: string;
  description: string;
  dataScope: string;
  owner: string;
  sensitivity: string;
}

const EMPTY_FORM: NewReportForm = {
  title: '',
  description: '',
  dataScope: '',
  owner: '',
  sensitivity: 'internal',
};

function countWords(html: string): number {
  if (!html) return 0;
  const text = html.replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return 0;
  return text.split(' ').length;
}

function countSections(html: string): number {
  if (!html) return 0;
  const matches = html.match(/<(h1|h2|h3|section)\b/gi);
  return matches ? matches.length : 0;
}

function formatRelative(iso: string | null | undefined): string {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '—';
  const diff = Math.max(0, Date.now() - t);
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  return `${day}d ago`;
}

const METRIC_TILE = 'rounded-lg border border-border bg-muted/30 p-2.5';
const METRIC_LABEL =
  'block text-xs leading-[18px] font-medium tracking-normal normal-case text-muted-foreground';
const METRIC_VALUE = 'mt-0.5 block text-sm leading-[22px] font-semibold tabular-nums text-foreground';

/**
 * C07: the stored report enums do not change — only the presented label and
 * tone. Anything outside the union reads as `Unknown`, never a raw fallback.
 */
const REPORT_STATUS_PRESENTATION: Readonly<
  Record<ReportStatus, { label: string; className: string }>
> = {
  GENERATED: { label: 'Generated', className: 'border-primary/40 bg-primary/10 text-primary' },
  AMENDED: { label: 'Amended', className: 'border-primary/40 bg-primary/10 text-primary' },
  ARCHIVED: {
    label: 'Archived',
    className: 'border-border bg-muted text-muted-foreground',
  },
  INCOMPLETE: {
    label: 'Incomplete',
    className: 'border-warning bg-warning-surface text-warning',
  },
  MISSING: {
    label: 'Missing',
    className: 'border-destructive bg-destructive-surface text-destructive',
  },
};

function reportStatus(status: string): { label: string; className: string } {
  return (
    REPORT_STATUS_PRESENTATION[status as ReportStatus] ?? {
      label: 'Unknown',
      className: 'border-border bg-muted text-muted-foreground',
    }
  );
}

// The dialog's labels/controls use the shared Field/Input/Select anatomy; the
// only local geometry left is the 32px control height.
const DIALOG_FIELD_OVERRIDES =
  '[&_label]:mt-0 [&_label]:mb-0 [&_label]:text-[13px] [&_label]:leading-5'
  + ' [&_label]:normal-case [&_label]:tracking-normal [&_label]:text-foreground'
  + ' [&_p]:m-0 [&_p]:text-xs [&_p]:leading-[18px]';
const DIALOG_CONTROL_CLASS = 'h-8';

export function ReportsPage() {
  const queryClient = useQueryClient();
  const { lastMessage } = useWebSocketContext();
  const [showCreate, setShowCreate] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [form, setForm] = useState<NewReportForm>(EMPTY_FORM);
  const [createError, setCreateError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [amendInstruction, setAmendInstruction] = useState('');
  const [copyToast, setCopyToast] = useState<string | null>(null);
  // A regenerate/archive failure kept as the API error so the shared notice can
  // decide: an operator-only refusal reads as the operator-session notice, a
  // fault keeps the ordinary error path. A toast cannot make that distinction.
  const [actionFailure, setActionFailure] = useState<{
    error: unknown;
    fallback: string;
  } | null>(null);
  // Delete awaiting confirmation. Archiving is irreversible from the UI, so the
  // Delete control only opens the shared dialog (Task 10).
  const [confirmingArchive, setConfirmingArchive] = useState(false);
  const [confirmingRegenerate, setConfirmingRegenerate] = useState(false);

  const { data: reports, isLoading, error } = useQuery({
    queryKey: ['reports'],
    queryFn: listReports,
    refetchInterval: 15000,
  });

  const totalReports = reports?.length ?? 0;

  // Delete soft-archives (status ARCHIVED). Archived rows stay out of the list
  // until the operator opts in via the "Show archived" toggle.
  const sortedReports = useMemo(
    () => (reports ?? []).filter((r) => showArchived || r.status !== 'ARCHIVED'),
    [reports, showArchived]
  );

  const selected = useMemo(
    () => sortedReports.find((r) => r.id === selectedId) ?? null,
    [sortedReports, selectedId]
  );

  // Auto-select the first VISIBLE report. When the current selection is hidden
  // (archived, or filtered out by the toggle), fall back to the first visible
  // report — or clear the selection when nothing is visible.
  useEffect(() => {
    if (sortedReports.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (!sortedReports.some((r) => r.id === selectedId)) {
      setSelectedId(sortedReports[0].id);
    }
  }, [sortedReports, selectedId]);

  // Realtime: invalidate reports when a report event arrives
  useEffect(() => {
    if (lastMessage?.type?.startsWith('report.')) {
      queryClient.invalidateQueries({ queryKey: ['reports'] });
      queryClient.invalidateQueries({ queryKey: ['report-html'] });
    }
  }, [lastMessage, queryClient]);

  // Fetch HTML content for selected report (used for srcDoc + metrics)
  const htmlQuery = useQuery({
    queryKey: ['report-html', selected?.id, selected?.version, selected?.amendedAt],
    queryFn: () => getReportHtml(selected!.id),
    enabled: !!selected,
  });

  const generateMutation = useMutation({
    mutationFn: (request: GenerateReportRequest) => generateReport(request),
    onSuccess: (created: ReportArtifact) => {
      queryClient.invalidateQueries({ queryKey: ['reports'] });
      setShowCreate(false);
      setForm(EMPTY_FORM);
      setCreateError(null);
      setSelectedId(created.id);
    },
    onError: (err: unknown) => {
      setCreateError(extractError(err) ?? 'Failed to generate report');
    },
  });

  // Escape dismisses the Generate Report dialog while a generation is not
  // pending (the backdrop and Cancel already close it the same way).
  useEffect(() => {
    if (!showCreate || generateMutation.isPending) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowCreate(false);
        setCreateError(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showCreate, generateMutation.isPending]);

  const amendMutation = useMutation({
    mutationFn: ({ id, instruction }: { id: string; instruction: string }) =>
      amendReport(id, { instruction }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reports'] });
      queryClient.invalidateQueries({ queryKey: ['report-html'] });
      setAmendInstruction('');
    },
  });

  const regenerateMutation = useMutation({
    mutationFn: (id: string) => regenerateReport(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reports'] });
      queryClient.invalidateQueries({ queryKey: ['report-html'] });
      setActionFailure(null);
    },
    onError: (err: unknown) => {
      setActionFailure({
        error: err,
        fallback: 'Regeneration failed.',
      });
    },
  });

  const archiveMutation = useMutation({
    mutationFn: (id: string) => archiveReport(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['reports'] });
      setSelectedId(null);
      setActionFailure(null);
      // Task 10: the confirmed archive is done — drop the pending confirmation.
      setConfirmingArchive(false);
    },
    onError: (err: unknown) => {
      // The confirmed action is over (it failed) — never leave the confirmation
      // stuck open. The failure then renders in front of the operator, not
      // behind the dialog that would have hidden it.
      setConfirmingArchive(false);
      setActionFailure({
        error: err,
        fallback: 'Archive failed. Please retry.',
      });
    },
  });

  const handleGenerate = () => {
    const title = form.title.trim();
    const description = form.description.trim();
    if (!title || !description) {
      setCreateError('Title and topic/prompt are required');
      return;
    }
    generateMutation.mutate({
      title,
      description,
      dataScope: form.dataScope.trim() || undefined,
      owner: form.owner.trim() || undefined,
      sensitivity: form.sensitivity || undefined,
    });
  };

  const handleAmend = () => {
    if (!selected) return;
    const text = amendInstruction.trim();
    if (!text) return;
    amendMutation.mutate({ id: selected.id, instruction: text });
  };

  const handleCopyLink = async () => {
    if (!selected) return;
    const link = window.location.origin + reportHtmlUrl(selected.id);
    try {
      await navigator.clipboard.writeText(link);
      setCopyToast('Link copied');
    } catch {
      setCopyToast('Copy failed');
    }
    setTimeout(() => setCopyToast(null), 1800);
  };

  const handleDownload = () => {
    if (!selected || !htmlQuery.data) return;
    const blob = new Blob([htmlQuery.data], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selected.title.replace(/[^a-z0-9]+/gi, '_').toLowerCase()}_v${selected.version}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleDelete = () => {
    if (!selected) return;
    // Opens the shared confirmation only — the archive fires from onConfirm.
    setConfirmingArchive(true);
  };

  const reportHtml = htmlQuery.data ?? '';
  const isBusy =
    htmlQuery.isLoading ||
    htmlQuery.isFetching ||
    amendMutation.isPending ||
    regenerateMutation.isPending;

  const wordCount = useMemo(() => countWords(reportHtml), [reportHtml]);
  const sectionCount = useMemo(() => countSections(reportHtml), [reportHtml]);

  return (
    <div
      className="view-zone reports-page mx-auto max-w-[1400px] space-y-4 p-4"
      data-view="reports"
    >
      <PageHeader
        title="Generative UI · Agent Report Workspace"
        description="Agents author sandboxed HTML briefings · review them in tabs · chat to amend or regenerate."
        actions={
          <Button
            onClick={() => {
              setForm(EMPTY_FORM);
              setCreateError(null);
              setShowCreate(true);
            }}
          >
            + Generate Report
          </Button>
        }
      />

      {actionFailure && (
        <ErrorNotice
          presented={presentError(actionFailure.error, actionFailure.fallback)}
        />
      )}

      {isLoading && (
        <Card>
          <CardContent className="text-sm text-muted-foreground">Retrieving archive…</CardContent>
        </Card>
      )}
      {error && (
        <Card>
          <CardContent className="text-sm text-destructive">Failed to load reports.</CardContent>
        </Card>
      )}

      {!isLoading && !error && totalReports === 0 && (
        <SectionCard title="Reports · no dossiers yet">
          <div className="max-w-3xl space-y-3 text-sm leading-[22px] text-muted-foreground">
            <p>
              The archive is silent. Commission your first dossier — the agent composes structured
              HTML from a prompt and your data scope, then renders it inside a sandboxed iframe.
            </p>
            <Button onClick={() => setShowCreate(true)}>+ Generate Report</Button>
          </div>
        </SectionCard>
      )}

      {totalReports > 0 && (
        <SectionCard title="Reports · sandboxed render · amend on demand">
            {/* Delete soft-archives: archived dossiers are hidden unless revealed. */}
            <div className="mb-3 flex justify-end">
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  className="accent-primary"
                  checked={showArchived}
                  onChange={(e) => setShowArchived(e.target.checked)}
                />
                Show archived
              </label>
            </div>
            <div className="report-grid grid grid-cols-1 gap-4 lg:grid-cols-[minmax(240px,0.72fr)_minmax(0,1.28fr)]">
              {/* ============== LEFT: LIST + METRICS ============== */}
              <aside className="min-w-0">
                {sortedReports.length === 0 && (
                  <div className="mb-2 text-xs leading-[18px] text-muted-foreground">
                    No active dossiers — archived reports are hidden.
                  </div>
                )}
                <div className="report-tabs grid gap-2 p-0">
                  {sortedReports.map((r) => {
                    const isActive = r.id === selectedId;
                    const status = reportStatus(r.status);
                    return (
                      <button
                        key={r.id}
                        type="button"
                        aria-pressed={isActive}
                        className={`report-tab min-h-11 w-full cursor-pointer rounded-lg border p-3 text-left transition-colors ${
                          isActive
                            ? 'active border-primary bg-primary/10'
                            : 'border-border bg-card hover:border-ring/50 hover:bg-muted/40'
                        } ${r.status === 'ARCHIVED' ? 'opacity-70' : ''}`}
                        onClick={() => setSelectedId(r.id)}
                      >
                        <div className="truncate text-sm leading-[22px] font-semibold text-foreground">
                          {r.title}
                        </div>
                        <div className="mt-1 text-xs leading-[18px] text-muted-foreground">
                          {formatTimestamp(r.createdAt)}
                          {r.owner ? ` · ${r.owner}` : ''}
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          <Badge variant="secondary">v{r.version}</Badge>
                          <Badge variant="outline" className={status.className}>
                            {status.label}
                          </Badge>
                          {r.sensitivity && (
                            <Badge variant="secondary">{r.sensitivity}</Badge>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <dl className="report-metrics mt-3 grid grid-cols-3 gap-2 p-0">
                  <div className={METRIC_TILE}>
                    <dt className={METRIC_LABEL}>Words</dt>
                    <dd className={METRIC_VALUE}>
                      {selected ? wordCount.toLocaleString() : '—'}
                    </dd>
                  </div>
                  <div className={METRIC_TILE}>
                    <dt className={METRIC_LABEL}>Sections</dt>
                    <dd className={METRIC_VALUE}>{selected ? sectionCount : '—'}</dd>
                  </div>
                  <div className={METRIC_TILE}>
                    <dt className={METRIC_LABEL}>Version</dt>
                    <dd className={METRIC_VALUE}>{selected ? `v${selected.version}` : '—'}</dd>
                  </div>
                  <div className={METRIC_TILE}>
                    <dt className={METRIC_LABEL}>Generated</dt>
                    <dd className={METRIC_VALUE}>{formatRelative(selected?.createdAt)}</dd>
                  </div>
                  <div className={METRIC_TILE}>
                    <dt className={METRIC_LABEL}>Amended</dt>
                    <dd className={METRIC_VALUE}>
                      {selected?.amendedAt ? formatRelative(selected.amendedAt) : '—'}
                    </dd>
                  </div>
                  <div className={METRIC_TILE}>
                    <dt className={METRIC_LABEL}>Reports</dt>
                    <dd className={METRIC_VALUE}>{sortedReports.length}</dd>
                  </div>
                </dl>

                {selected && wordCount === 0 && (
                  <Alert variant="destructive" className="mt-2 py-1.5!">
                    <AlertDescription>
                      This report has no readable content. It may be truncated. Try Regenerate.
                    </AlertDescription>
                  </Alert>
                )}
              </aside>

              {/* ============== RIGHT: TOOLBAR + PREVIEW + CHAT ============== */}
              <div className="report-main grid min-w-0 max-w-full gap-3 overflow-x-hidden">
                <div className="report-toolbar flex min-w-0 max-w-full flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card/60 p-3">
                  <div className="min-w-0">
                    <div className="report-title truncate text-sm leading-[22px] font-semibold text-foreground" title={selected?.title ?? ''}>
                      {selected?.title ?? 'No report selected'}
                    </div>
                    <div className="report-sub mt-1 text-xs leading-[18px] text-muted-foreground">
                      {selected
                        ? `Version ${selected.version} · ${selected.dataScope ?? 'no scope'} · sandboxed preview`
                        : 'Pick a report from the left, or generate a new one.'}
                    </div>
                  </div>
                  <div className="actions flex min-w-0 max-w-full flex-wrap items-center gap-2">
                    {copyToast && (
                      <span className="text-xs text-muted-foreground">{copyToast}</span>
                    )}
                    <Button
                      variant="outline"
                      onClick={handleCopyLink}
                      disabled={!selected}
                    >
                      Copy Link
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => selected && setConfirmingRegenerate(true)}
                      disabled={!selected}
                      busy={regenerateMutation.isPending}
                      busyLabel="Regenerating…"
                    >
                      ↻ Regenerate
                    </Button>
                    <Button
                      variant="outline"
                      onClick={handleDownload}
                      disabled={!selected || !reportHtml}
                    >
                      Download
                    </Button>
                    <Button
                      variant="destructive"
                      onClick={handleDelete}
                      disabled={!selected}
                      busy={archiveMutation.isPending}
                    >
                      Delete
                    </Button>
                  </div>
                </div>

                <Card className="report-preview relative overflow-hidden bg-card">
                  <CardContent className="relative">
                    {selected ? (
                      <>
                        <ReportContentViewer
                          key={`${selected.id}-${selected.version}-${selected.amendedAt ?? ''}`}
                          content={reportHtml}
                          title={selected.title}
                        />
                        {isBusy && (
                          <div className="absolute inset-0 flex items-center justify-center bg-background/70 p-4 backdrop-blur-sm">
                            <Alert role="status" className="w-fit">
                              <AlertTitle className="text-sm leading-[22px]">
                                {amendMutation.isPending
                                  ? 'Amending report…'
                                  : regenerateMutation.isPending
                                  ? 'Regenerating report…'
                                  : 'Loading report…'}
                              </AlertTitle>
                            </Alert>
                          </div>
                        )}

                        {selected?.status === 'INCOMPLETE' && (
                          <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/85 p-4 backdrop-blur-sm">
                            <Alert variant="destructive" className="w-full max-w-sm">
                              <AlertTitle className="text-sm leading-[22px] font-semibold">
                                Report incomplete
                              </AlertTitle>
                              <AlertDescription>
                                LLM output was truncated before the report could finish. Click
                                Regenerate to retry.
                              </AlertDescription>
                              <div>
                                <Button
                                  className="mt-1"
                                  onClick={() => selected && setConfirmingRegenerate(true)}
                                  busy={regenerateMutation.isPending}
                                  busyLabel="Regenerating…"
                                >
                                  ↻ Regenerate
                                </Button>
                              </div>
                            </Alert>
                          </div>
                        )}

                        {selected?.status === 'MISSING' && (
                          <div className="absolute inset-0 z-10 flex items-center justify-center bg-background/85 p-4 backdrop-blur-sm">
                            <Alert className="w-full max-w-sm">
                              <AlertTitle className="text-sm leading-[22px] font-semibold">
                                Report file unavailable
                              </AlertTitle>
                              <AlertDescription>HTML file not found on disk.</AlertDescription>
                              <div>
                                <Button
                                  onClick={() => selected && setConfirmingRegenerate(true)}
                                  busy={regenerateMutation.isPending}
                                  busyLabel="Regenerating…"
                                >
                                  ↻ Regenerate
                                </Button>
                              </div>
                            </Alert>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="flex h-[560px] items-center justify-center text-sm leading-[22px] text-muted-foreground">
                        Select a report from the archive to preview.
                      </div>
                    )}
                  </CardContent>
                </Card>

                <div className="report-chat min-w-0 max-w-full rounded-lg border border-border bg-card/60 p-3">
                  <div className="row flex min-w-0 max-w-full flex-wrap items-end gap-2">
                    <Textarea
                      aria-label="Ask the agent to amend this report"
                      placeholder='Ask the agent to amend, e.g. "add a risk section", "reorder by impact", "highlight critical blockers"…'
                      className="min-h-11 min-w-0 flex-1 basis-[12rem]"
                      value={amendInstruction}
                      onChange={(e) => setAmendInstruction(e.target.value)}
                      disabled={!selected || amendMutation.isPending}
                    />
                    <Button
                      onClick={handleAmend}
                      disabled={!selected || !amendInstruction.trim()}
                      busy={amendMutation.isPending}
                      busyLabel="Asking…"
                    >
                      Ask Agent
                    </Button>
                  </div>
                  <div className="report-sub mt-2 text-xs leading-[18px] text-muted-foreground">
                    Chat amendments become new report versions and stay linked to the original prompt,
                    data scope, and run evidence.
                    {amendMutation.isError && (
                      <span className="ml-2 text-destructive">
                        · {apiErrorMessage(amendMutation.error,
                          'Amendment failed. Check LLM provider configuration.')}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </SectionCard>
      )}

      {/* ============== GENERATE REPORT MINI DIALOG ============== */}
      {showCreate && (
        <>
      <div
        className="mini-scrim open fixed inset-0 z-40 bg-black/50 backdrop-blur-sm"
        onClick={() => {
          if (!generateMutation.isPending) {
            setShowCreate(false);
            setCreateError(null);
          }
        }}
      />
      <div
        className="mini-dialog open fixed top-1/2 left-1/2 z-50 max-h-[85vh] w-[min(520px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl bg-card p-5 text-card-foreground ring-1 ring-foreground/10"
        role="dialog"
        aria-modal="true"
        aria-labelledby="generateReportTitle"
      >
        <h3 id="generateReportTitle" className="text-base leading-[22px] font-semibold text-foreground">Generate New Report</h3>
        <p className="mt-1 mb-3 text-sm leading-[22px] text-muted-foreground">
          Describe the briefing you want the agent to author. The output renders in a sandboxed iframe —
          no scripts, no exfiltration.
        </p>

        <div className={`flex flex-col gap-3 ${DIALOG_FIELD_OVERRIDES}`}>
          <Field id="report-title" label="Title *">
            {(control) => (
              <Input
                {...control}
                autoFocus
                className={DIALOG_CONTROL_CLASS}
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="e.g. Q1 Agent Performance Brief"
              />
            )}
          </Field>

          <Field id="report-topic" label="Topic / Prompt *">
            {(control) => (
              <Input
                {...control}
                className={DIALOG_CONTROL_CLASS}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="What should the report cover? Sections, tone, structure…"
              />
            )}
          </Field>

          <Field id="report-scope" label="Data scope">
            {(control) => (
              <Input
                {...control}
                className={DIALOG_CONTROL_CLASS}
                value={form.dataScope}
                onChange={(e) => setForm({ ...form, dataScope: e.target.value })}
                placeholder="e.g. runs:Q1, agents:coder*"
              />
            )}
          </Field>

          <Field id="report-owner" label="Owner">
            {(control) => (
              <Input
                {...control}
                className={DIALOG_CONTROL_CLASS}
                value={form.owner}
                onChange={(e) => setForm({ ...form, owner: e.target.value })}
                placeholder="e.g. alice"
              />
            )}
          </Field>

          <Field id="report-sensitivity" label="Sensitivity">
            {(control) => (
              <Select
                {...control}
                className={DIALOG_CONTROL_CLASS}
                value={form.sensitivity}
                onChange={(e) => setForm({ ...form, sensitivity: e.target.value })}
              >
                <option value="public">public</option>
                <option value="internal">internal</option>
                <option value="confidential">confidential</option>
                <option value="restricted">restricted</option>
              </Select>
            )}
          </Field>
        </div>

        {createError && (
          <Alert variant="destructive" className="mt-2.5 py-1.5!">
            <AlertDescription>{createError}</AlertDescription>
          </Alert>
        )}

        <div className="actions mt-4 flex justify-end gap-2">
          <Button
            variant="outline"
            onClick={() => {
              setShowCreate(false);
              setCreateError(null);
            }}
            disabled={generateMutation.isPending}
          >
            Cancel
          </Button>
          <Button
            onClick={handleGenerate}
            busy={generateMutation.isPending}
            busyLabel="✦ Composing…"
          >
            ✦ Generate
          </Button>
        </div>
      </div>
        </>
      )}

      <ConfirmDialog
        open={confirmingRegenerate && selected !== null}
        title="Regenerate this report?"
        message={
          <>
            Regenerate <strong>{selected?.title}</strong>? This calls the LLM again and replaces the
            current report content with a new version.
          </>
        }
        onConfirm={() => {
          if (!selected) return;
          const id = selected.id;
          setConfirmingRegenerate(false);
          regenerateMutation.mutate(id);
        }}
        onCancel={() => setConfirmingRegenerate(false)}
      />

      {/* Shared destructive-action confirmation (Task 10): the Delete control
          only opens this dialog, and the archive fires from onConfirm. */}
      <ConfirmDialog
        open={confirmingArchive && selected !== null}
        title="Delete this report?"
        message={
          <>
            Delete <strong>{selected?.title}</strong>? This archives the report — it leaves
            the workspace list and cannot be restored from here.
          </>
        }
        danger
        onConfirm={() => {
          if (!selected) return;
          const id = selected.id;
          // Closed immediately: onSuccess/onError re-clear (idempotent) so a
          // rejection can never strand the dialog open.
          setConfirmingArchive(false);
          archiveMutation.mutate(id);
        }}
        onCancel={() => setConfirmingArchive(false)}
      />
    </div>
  );
}

function extractError(err: unknown): string | null {
  if (err === null || err === undefined) {
    return null;
  }
  return apiErrorMessage(err, (err as Error)?.message ?? '') || null;
}

export default ReportsPage;
