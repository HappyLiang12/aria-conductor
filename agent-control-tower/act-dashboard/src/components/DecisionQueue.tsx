import { useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { ExternalLink } from 'lucide-react';
import type { DecisionRow } from '../hooks/useDecisionQueue';
import type { QueryPhase } from '../utils/queryState';
import type { PresentedError } from '../api/errorPresentation';
import type { WorkflowArtifact } from '../api/dynamicWorkflows';
import type { GateContext } from '../types';
import { getArtifact } from '../api/artifacts';
import { ErrorNotice } from './ErrorNotice';
import { ArtifactPreview } from './ArtifactPreview';
import { MarkdownViewer } from './MarkdownViewer';
import { StateNotice } from './StateNotice';
import { QueueSection } from './overview/QueueSection';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent } from './ui/card';
import { Textarea } from './ui/textarea';
import { Field } from './ui/field';
import { sanitizeTechnicalText } from '../utils/reference';
import { parseSelectOptions } from '../utils/selectOptions';
import { safeHttpUrl } from '../utils/safeHttpUrl';

export interface DecisionActionError {
  id: string;
  presented: PresentedError;
}

export interface DecisionQueueProps {
  rows: DecisionRow[];
  phase: QueryPhase;
  partial: boolean;
  count: number | null;
  reviewCount: number | null;
  retry: () => void;
  onActivate: (row: DecisionRow) => void;
  onDecide: (row: DecisionRow, approved: boolean, note?: string) => void;
  onAnswer: (row: DecisionRow, answer: string) => void;
  onOpenReviews?: () => void;
  busyIds?: ReadonlySet<string>;
  actionError?: DecisionActionError | null;
  collapsed: boolean;
}

const EMPTY_BUSY_IDS: ReadonlySet<string> = new Set();

function waited(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return 'waiting';
  const minutes = Math.max(0, Math.floor((Date.now() - then) / 60000));
  if (minutes < 1) return 'waiting just now';
  if (minutes < 60) return `waiting ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `waiting ${hours}h`;
  return `waiting ${Math.floor(hours / 24)}d`;
}

function expiryLabel(iso: string | null): string | null {
  if (!iso) return null;
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  const minutes = Math.ceil((then - Date.now()) / 60000);
  if (minutes <= 0) return 'expiring';
  if (minutes < 60) return `expires in ${minutes}m`;
  return `expires in ${Math.ceil(minutes / 60)}h`;
}

type RiskBadgeVariant = 'destructive' | 'secondary' | 'outline';

interface GateContextView {
  title: string | null;
  riskTier: string | null;
  summaryMarkdown: string | null;
  links: Array<{ label: string; url: string }>;
  metrics: Array<{ label: string; value: string }>;
  approveLabel: string;
  rejectLabel: string;
  approveEffect: string | null;
  rejectEffect: string | null;
}

function contextText(source: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/** Accepts the camelCase backend shape and snake_case aliases from older payloads. */
function normalizeGateContext(raw: GateContext | null | undefined): GateContextView | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const links = Array.isArray(source.links)
    ? source.links.flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const entry = item as Record<string, unknown>;
      const label = contextText(entry, 'label') ?? '';
      const url = contextText(entry, 'url', 'href') ?? '';
      if (!label && !url) return [];
      return [{ label: label || url, url }];
    })
    : [];
  const metrics = Array.isArray(source.metrics)
    ? source.metrics.flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const entry = item as Record<string, unknown>;
      const label = contextText(entry, 'label') ?? '';
      const value = contextText(entry, 'value') ?? '';
      if (!label && !value) return [];
      return [{ label, value }];
    })
    : [];
  const title = contextText(source, 'title');
  const riskTier = contextText(source, 'riskTier', 'risk_tier');
  const summaryMarkdown = contextText(source, 'summaryMarkdown', 'summary_markdown');
  const approveLabel = contextText(source, 'approveLabel', 'approve_label');
  const rejectLabel = contextText(source, 'rejectLabel', 'reject_label');
  const approveEffect = contextText(source, 'approveEffect', 'approve_effect');
  const rejectEffect = contextText(source, 'rejectEffect', 'reject_effect');
  if (
    !title && !riskTier && !summaryMarkdown && links.length === 0 && metrics.length === 0
    && !approveLabel && !rejectLabel && !approveEffect && !rejectEffect
  ) {
    return null;
  }
  return {
    title,
    riskTier,
    summaryMarkdown,
    links,
    metrics,
    approveLabel: approveLabel ?? 'Approve',
    rejectLabel: rejectLabel ?? 'Reject',
    approveEffect,
    rejectEffect,
  };
}

function riskOf(
  row: DecisionRow,
  gateRiskTier?: string | null,
): { label: string; variant: RiskBadgeVariant } {
  const tier = row.riskTier ?? gateRiskTier ?? null;
  switch (tier) {
    case 'DESTRUCTIVE':
      return { label: 'Dangerous', variant: 'destructive' };
    case 'PUSH':
      return { label: 'Writes', variant: 'secondary' };
    case 'WRITE_LOCAL':
      return { label: 'Writes locally', variant: 'secondary' };
    case 'READ':
      return { label: 'Read', variant: 'outline' };
    default:
      // An unrecognised tier is shown verbatim, never as a reassuring label.
      if (tier) return { label: tier, variant: 'outline' };
      if (row.approvalType === 'SPEC_REVIEW') return { label: 'Spec review', variant: 'secondary' };
      if (row.source === 'CLARIFICATION') return { label: 'Question', variant: 'secondary' };
      return { label: 'Approval', variant: 'outline' };
  }
}

function actionLabel(row: DecisionRow): string {
  if (row.isPermission) return 'Review permission';
  if (row.state === 'REVIEW') return 'Review';
  return 'Answer';
}

function reasonText(row: DecisionRow): string {
  // A native ask's reason is the backend registration correlation
  // ("Native permission request <requestId> from session <id> ..."), whose raw
  // request/session ids are technical references, not operator copy. The tool
  // and risk badge above already name what is being decided; the request id
  // stays behind the Copy request action on the review surfaces.
  if (row.isPermission) {
    return row.toolName
      ? `The tool ${row.toolName} needs your permission before it runs`
      : 'A tool needs your permission before it runs';
  }
  return sanitizeTechnicalText(row.reason);
}

/**
 * A workflow decision gate is a self-contained ask: it carries the rendered
 * context markdown, its artifacts and its own approve/reject options, so the
 * Kanban-card join that titles every other ask does not apply to it. The backend
 * stamps the gate's tool name `workflow:<definition-slug>:<node-id>` and puts the
 * operator copy in `contextMarkdown` (the source enum stays `LEGACY_GATE`).
 */
function isWorkflowGate(row: DecisionRow): boolean {
  return row.source === 'WORKFLOW_GATE'
    || Boolean(row.contextMarkdown?.trim())
    || Boolean(row.toolName?.startsWith('workflow:'));
}

function humanizeToken(token: string): string {
  const words = token.replace(/[-_]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : '';
}

function stripInlineMarkdown(text: string): string {
  return text.replace(/[`*_>[\]]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** The first heading (preferred) or first non-empty line of the gate copy, bounded. */
function markdownHeading(markdown: string | null | undefined): string | null {
  if (!markdown) return null;
  const lines = markdown.split(/\r?\n/);
  const bounded = (text: string) => (text.length > 90 ? `${text.slice(0, 87)}...` : text);
  for (const line of lines) {
    const heading = /^#{1,6}\s+(.+)$/.exec(line.trim());
    const text = heading ? stripInlineMarkdown(heading[1]) : '';
    if (text) return bounded(text);
  }
  for (const line of lines) {
    const text = stripInlineMarkdown(line.trim());
    if (text) return bounded(text);
  }
  return null;
}

/** `workflow:<slug>:<node-id>` -> "Workflow gate: Sales brief · Review". */
function workflowToolTitle(toolName: string | null): string | null {
  if (!toolName?.startsWith('workflow:')) return null;
  const parts = toolName
    .slice('workflow:'.length)
    .split(':')
    .map(humanizeToken)
    .filter(Boolean);
  return parts.length > 0 ? `Workflow gate: ${parts.join(' · ')}` : null;
}

/**
 * The row heading. A joined card's title wins; a workflow gate with no card
 * derives a human title from its own content, never "Untitled decision".
 */
function rowTitle(row: DecisionRow, gate: GateContextView | null): string {
  if (gate?.title) return gate.title;
  const cardTitle = row.title?.trim();
  if (cardTitle && cardTitle !== 'Untitled decision') return cardTitle;
  if (!isWorkflowGate(row)) return cardTitle || 'Untitled decision';
  return markdownHeading(row.contextMarkdown)
    ?? workflowToolTitle(row.toolName)
    ?? (row.reason && row.reason !== 'Decision requested' ? row.reason : null)
    ?? 'Workflow gate';
}

/** The V90 gate payload is a JSON array of workflow artifact ids; anything else is empty. */
function parseArtifactIds(json?: string | null): string[] {
  if (!json || !json.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) ? parsed.map((id) => String(id)) : [];
  } catch {
    return [];
  }
}

/**
 * Workflow decision gates attach the run's artifacts to the ask (V90). They are
 * fetched on first expand rather than on every queue poll, and rendered with the
 * shared ArtifactPreview the workflow inspector uses.
 */
function DecisionArtifacts({ artifactIds }: { artifactIds: string[] }) {
  const [open, setOpen] = useState(false);
  const [artifacts, setArtifacts] = useState<WorkflowArtifact[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || artifacts || error) return;
    let cancelled = false;
    Promise.all(artifactIds.map((id) => getArtifact(id)))
      .then((loaded) => {
        if (!cancelled) setArtifacts(loaded);
      })
      .catch(() => {
        if (!cancelled) setError('Could not load the attached artifacts.');
      });
    return () => {
      cancelled = true;
    };
  }, [open, artifacts, error, artifactIds]);

  return (
    <div className="flex flex-col gap-2" data-testid="decision-artifacts">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        {open ? 'Hide artifacts' : `Show ${artifactIds.length} artifact${artifactIds.length === 1 ? '' : 's'}`}
      </Button>
      {open && !artifacts && !error && (
        <span className="text-xs text-muted-foreground">Loading artifacts…</span>
      )}
      {error && <span role="alert" className="text-xs text-destructive">{error}</span>}
      {open && artifacts && (
        <div className="grid gap-2">
          {artifacts.map((artifact) => (
            <ArtifactPreview key={artifact.id} artifact={artifact} />
          ))}
        </div>
      )}
    </div>
  );
}

function Row({ row, busy, error, onActivate, onDecide, onAnswer }: {
  row: DecisionRow;
  busy: boolean;
  error: PresentedError | null;
  onActivate: (row: DecisionRow) => void;
  onDecide: (row: DecisionRow, approved: boolean, note?: string) => void;
  onAnswer: (row: DecisionRow, answer: string) => void;
}): ReactElement {
  const [answerOpen, setAnswerOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [selectedOption, setSelectedOption] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const taskless = row.taskId === null;
  const clarification = taskless && row.source === 'CLARIFICATION';
  const gate = useMemo(() => normalizeGateContext(row.gateContext), [row.gateContext]);
  // A workflow gate is self-contained (context + artifacts + its own options);
  // it is not a card-less legacy ask, so it never shows the "details
  // unavailable" fallback and derives its title from its own copy.
  const rich = isWorkflowGate(row) || Boolean(gate);
  const contextMarkdown = row.contextMarkdown?.trim() ? row.contextMarkdown : null;
  const summaryMarkdown = gate?.summaryMarkdown ?? contextMarkdown;
  // A native permission ask is decided once, never as a multi-option SELECT;
  // its `optionsJson` stays with the Approve/Deny surfaces.
  const selectOptions = row.isPermission ? [] : parseSelectOptions(row.optionsJson);
  const risk = riskOf(row, gate?.riskTier);
  const approveLabel = gate?.approveLabel || 'Approve';
  const rejectLabel = gate?.rejectLabel || 'Reject';
  const workflowRunLink = rich && row.runId
    ? `/workflows?runId=${encodeURIComponent(row.runId)}`
    : null;
  const expiry = expiryLabel(row.expiresAt);
  const artifactIds = useMemo(
    () => parseArtifactIds(row.artifactIdsJson),
    [row.artifactIdsJson],
  );
  const slotNote = row.blocksRunSlot
    ? `Holds a run slot — ${taskless ? 'task details unavailable — answer here.' : 'open the card to answer.'}`
    : null;

  const submitSelectedOption = () => {
    const option = selectedOption === null ? null : selectOptions[selectedOption];
    if (!option) return;
    onAnswer(row, option.key ?? option.label);
  };

  const submitDecision = (approved: boolean) => {
    const trimmed = note.trim();
    // Two-argument call when there is no note, so the existing decide contract
    // is unchanged for operators who do not leave feedback.
    if (trimmed) onDecide(row, approved, trimmed);
    else onDecide(row, approved);
  };

  return (
    <li
      className="decision-row min-w-0 list-none"
      data-risk={row.riskTier ?? undefined}
      data-testid={`decision-row-${row.id}`}
      aria-busy={busy || undefined}
    >
      <Card size="sm">
        <CardContent className="space-y-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <strong className="min-w-0 text-sm leading-[22px] font-semibold break-words text-card-foreground">
              {rowTitle(row, gate)}
            </strong>
            <Badge variant={risk.variant}>{risk.label}</Badge>
            {row.toolName && !rich && (
              <span className="font-mono text-xs text-muted-foreground">{row.toolName}</span>
            )}
          </div>
          {/* The full gate copy replaces the one-line reason when present; the
              short reason would only repeat its first line. */}
          {!summaryMarkdown && (
            <p className="line-clamp-2 text-[12px] leading-[18px] break-words text-muted-foreground">{reasonText(row)}</p>
          )}
          {summaryMarkdown && (
            <div
              className="max-h-72 overflow-y-auto rounded-md border border-border bg-muted/20 p-2.5"
              data-testid={`decision-context-${row.id}`}
            >
              <MarkdownViewer content={summaryMarkdown} />
            </div>
          )}
          {gate && gate.links.length > 0 && (
            <div className="flex flex-wrap gap-2" data-testid={`decision-links-${row.id}`}>
              {gate.links.map((link, index) => {
                const safeUrl = safeHttpUrl(link.url);
                return safeUrl ? (
                  <a
                    key={`${index}-${safeUrl}`}
                    href={safeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-border px-2.5 text-[13px] leading-5 font-medium text-foreground hover:bg-muted"
                  >
                    <ExternalLink aria-hidden="true" className="size-4" />
                    {link.label}
                  </a>
                ) : (
                  <span
                    key={`${index}-${link.label}`}
                    className="inline-flex h-8 items-center rounded-sm border border-border px-2.5 text-[13px] leading-5 text-muted-foreground"
                  >
                    {link.label}
                  </span>
                );
              })}
            </div>
          )}
          {gate && gate.metrics.length > 0 && (
            <dl className="m-0 flex flex-wrap gap-2" data-testid={`decision-metrics-${row.id}`}>
              {gate.metrics.map((metric, index) => (
                <div
                  key={`${index}-${metric.label}`}
                  className="flex min-w-0 flex-col rounded-md border border-border bg-muted/20 px-2.5 py-1"
                >
                  <dt className="text-[11px] leading-4 font-medium tracking-wide text-muted-foreground uppercase">
                    {metric.label}
                  </dt>
                  <dd className="m-0 text-xs leading-[18px] break-words text-card-foreground">
                    {metric.value || '—'}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12px] leading-[18px] text-muted-foreground">
            <span>{waited(row.requestedAt)}</span>
            {expiry && <span>{expiry}</span>}
            {slotNote && <span className="text-warning">{slotNote}</span>}
            {taskless && !clarification && !rich && (
              <span className="text-warning">Task details unavailable — decide here.</span>
            )}
            {workflowRunLink && (
              <a
                href={workflowRunLink}
                className="inline-flex items-center gap-1 text-link underline underline-offset-2"
                data-testid={`decision-run-link-${row.id}`}
              >
                Open workflow run
              </a>
            )}
          </div>
          {selectOptions.length > 0 && (
            <fieldset
              className="flex min-w-0 flex-col gap-2"
              data-testid={`decision-select-${row.id}`}
            >
              <legend className="text-[12px] leading-[18px] text-muted-foreground">
                Choose one
              </legend>
              {selectOptions.map((option, index) => (
                <label
                  key={`${index}-${option.key ?? option.label}`}
                  className="flex min-w-0 cursor-pointer items-start gap-2 rounded-md border border-border bg-muted/20 p-2"
                >
                  <input
                    type="radio"
                    className="mt-1 shrink-0"
                    name={`decision-select-${row.id}`}
                    value={index}
                    checked={selectedOption === index}
                    disabled={busy}
                    onChange={() => setSelectedOption(index)}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="text-sm leading-[22px] font-medium break-words text-card-foreground">
                        {option.label}
                      </span>
                      {option.recommended && <Badge variant="secondary">Recommended</Badge>}
                    </span>
                    {option.detail && (
                      <span className="mt-0.5 block text-xs leading-[18px] break-words text-muted-foreground">
                        {option.detail}
                      </span>
                    )}
                  </span>
                </label>
              ))}
              <Button
                type="button"
                size="sm"
                className="self-start"
                busy={busy}
                disabled={selectedOption === null}
                onClick={submitSelectedOption}
              >
                Submit choice
              </Button>
            </fieldset>
          )}
          {artifactIds.length > 0 && (
            <DecisionArtifacts artifactIds={artifactIds} />
          )}
          {gate && (gate.approveEffect || gate.rejectEffect) && (
            <div
              className="flex flex-col gap-1 rounded-md border border-border bg-muted/20 p-2.5 text-xs leading-[18px] text-muted-foreground"
              data-testid={`decision-effects-${row.id}`}
            >
              {gate.approveEffect && (
                <p className="m-0 break-words">
                  <span className="font-medium text-card-foreground">{approveLabel}:</span> {gate.approveEffect}
                </p>
              )}
              {gate.rejectEffect && (
                <p className="m-0 break-words">
                  <span className="font-medium text-card-foreground">{rejectLabel}:</span> {gate.rejectEffect}
                </p>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-end gap-2">
            {!taskless && (
              <Button type="button" variant="outline" size="sm" busy={busy} onClick={() => onActivate(row)}>
                {actionLabel(row)}
              </Button>
            )}
            {taskless && !clarification && (
              <>
                <div className="w-full">
                  <Field label="Note (optional)">
                    {(control) => (
                      <Textarea
                        {...control}
                        className="min-h-0"
                        value={note}
                        rows={2}
                        disabled={busy}
                        placeholder="Context for the run (sent with the decision)…"
                        onChange={(event) => setNote(event.target.value)}
                      />
                    )}
                  </Field>
                </div>
                <Button type="button" size="sm" busy={busy} onClick={() => submitDecision(true)}>
                  {approveLabel}
                </Button>
                <Button type="button" variant="destructive" size="sm" busy={busy} onClick={() => submitDecision(false)}>
                  {rejectLabel}
                </Button>
              </>
            )}
            {clarification && !answerOpen && (
              <Button type="button" variant="outline" size="sm" busy={busy} onClick={() => setAnswerOpen(true)}>
                Answer
              </Button>
            )}
            {clarification && answerOpen && (
              <div className="flex w-full flex-col gap-2">
                <Field label="Answer">
                  {(control) => (
                    <Textarea
                      {...control}
                      className="min-h-0"
                      value={draft}
                      rows={2}
                      disabled={busy}
                      onChange={(event) => setDraft(event.target.value)}
                    />
                  )}
                </Field>
                <Button
                  type="button"
                  size="sm"
                  className="self-start"
                  disabled={busy || draft.trim().length === 0}
                  onClick={() => onAnswer(row, draft.trim())}
                >
                  Answer &amp; continue
                </Button>
              </div>
            )}
          </div>
          {/* Task 37 / Item 6: these decide/answer routes are operator-only, and
              `presentError` already marks the refusal. Rendering the bare text left
              the operator with "Decision failed." and no remedy; the shared notice
              replaces it and names the action that was refused. A non-refusal keeps
              the ordinary error path. */}
          {error && (
            <ErrorNotice presented={error} />
          )}
        </CardContent>
      </Card>
    </li>
  );
}

/**
 * The operator's decision surface. Rows are only asks that block work, ordered
 * dangerous-first; post-run REVIEW_REQUEST asks block nothing and collapse to a
 * single count that links to the board's REVIEW column.
 */
export function DecisionQueue({
  rows,
  phase,
  partial,
  count,
  reviewCount,
  retry,
  onActivate,
  onDecide,
  onAnswer,
  onOpenReviews,
  busyIds = EMPTY_BUSY_IDS,
  actionError = null,
  collapsed,
}: DecisionQueueProps): ReactElement {
  const reviews = reviewCount ?? 0;

  return (
    <QueueSection
      className="decision-queue"
      countClassName="decision-queue__count"
      countAriaLabel={`${count ?? 'unknown'} decisions waiting`}
      title="Needs your decision"
      collapsedLabel="No decisions waiting"
      count={count}
      collapsed={collapsed}
      collapsedAction={onOpenReviews && (
        <Button type="button" variant={reviews > 0 ? 'default' : 'outline'} size="sm" onClick={onOpenReviews}>
          Open review board
        </Button>
      )}
      testId="decision-queue"
    >
      {phase === 'loading' && <StateNotice kind="loading" title="Loading decisions…" />}
      {phase === 'error' && (
        <StateNotice
          kind="error"
          title="Decision queue unavailable"
          message="The pending approvals could not be loaded."
          actionLabel="Retry"
          onAction={retry}
        />
      )}
      {(phase === 'stale' || partial) && phase !== 'error' && (
        <StateNotice
          kind="stale"
          title="Refresh failed — showing last known decisions"
          actionLabel="Retry"
          onAction={retry}
        />
      )}
      {phase === 'success' && !partial && rows.length === 0 && reviews === 0 && (
        <StateNotice kind="empty" title="No decisions waiting" />
      )}

      {rows.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {rows.map((row) => (
            <Row
              key={row.id}
              row={row}
              busy={busyIds.has(row.id)}
              error={actionError?.id === row.id ? actionError.presented : null}
              onActivate={onActivate}
              onDecide={onDecide}
              onAnswer={onAnswer}
            />
          ))}
        </ul>
      )}

      {reviewCount !== null && reviewCount > 0 && (
        <div
          className="flex items-center gap-3 border-t pt-3 text-xs text-muted-foreground"
          data-testid="decision-reviews"
        >
          <span>
            {reviewCount} run{reviewCount === 1 ? '' : 's'} awaiting review
          </span>
          {onOpenReviews && (
            <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={onOpenReviews}>
              Open review board
            </Button>
          )}
        </div>
      )}
    </QueueSection>
  );
}

export default DecisionQueue;
