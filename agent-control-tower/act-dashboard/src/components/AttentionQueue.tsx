import { useId, useState, type ReactElement } from 'react';
import type { AttentionRow } from '../hooks/useAttentionQueue';
import type { AttentionIssue } from '../utils/errorSignature';
import { issueCountLabel } from '../utils/errorSignature';
import type { QueryPhase } from '../utils/queryState';
import type { PresentedError } from '../api/errorPresentation';
import { ErrorNotice } from './ErrorNotice';
import { StateNotice } from './StateNotice';
import { QueueSection } from './overview/QueueSection';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent } from './ui/card';

export interface AttentionActionError {
  id: string;
  presented: PresentedError;
}

export interface AttentionQueueProps {
  rows: AttentionRow[];
  /** One entry per root cause; each owns the rows behind it. */
  groups: AttentionIssue[];
  phase: QueryPhase;
  partial: boolean;
  count: number | null;
  retry: () => void;
  onOpenTask: (row: AttentionRow) => void;
  onRetryPickup: (row: AttentionRow) => void;
  onOpenConfigure: () => void;
  busyId?: string | null;
  actionError?: AttentionActionError | null;
  collapsed: boolean;
}

function Actions({ row, busy, onOpenTask, onRetryPickup, onOpenConfigure }: {
  row: AttentionRow;
  busy: boolean;
  onOpenTask: (row: AttentionRow) => void;
  onRetryPickup: (row: AttentionRow) => void;
  onOpenConfigure: () => void;
}): ReactElement {
  if (row.kind === 'provider') {
    return (
      <Button type="button" variant="outline" size="sm" onClick={onOpenConfigure}>
        Open Configure
      </Button>
    );
  }
  return (
    <>
      {row.taskId && (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => onOpenTask(row)}>
          Open task
        </Button>
      )}
      {row.kind === 'pickup' && row.taskId && (
        <Button type="button" size="sm" disabled={busy} onClick={() => onRetryPickup(row)}>
          Retry pickup (starts 1 run)
        </Button>
      )}
    </>
  );
}

/** "Nov 25" for the last time an issue was seen; never a raw timestamp. */
function lastSeenLabel(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/**
 * Turn a backend/transport failure string into one plain-English sentence so
 * operators do not have to parse raw HTTP/JSON/diagnostic text. Already-plain
 * messages pass through unchanged.
 */
export function plainErrorSummary(text: string | null | undefined): string {
  const raw = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return 'Something went wrong.';
  if (/\bhttp\s*5\d{2}\b|\b5\d{2}\s+(?:bad gateway|service unavailable|gateway timeout)\b|\bbad gateway\b|\bservice unavailable\b|\bgateway time-?out\b|\bupstream\b/i.test(raw)) {
    return 'The AI service is temporarily unavailable. Try again shortly.';
  }
  if (/\btimed?\s?out\b|\btimeout\b|\bdeadline exceeded\b|\betimedout\b/i.test(raw)) {
    return 'The run timed out before it could finish.';
  }
  if (/\bterm_[a-z0-9_-]+\b/i.test(raw)) {
    return 'A referenced term could not be found.';
  }
  if (/^\s*[\[{]|\bunexpected token\b|\bjson\b|"(?:error|message)"\s*:/i.test(raw)) {
    return 'The AI service returned an unexpected response.';
  }
  if (/\beconnrefused\b|\bconnection refused\b|\bfetch failed\b|\bnetwork error\b|\bunreachable\b|\benotfound\b|\bconnection reset\b/i.test(raw)) {
    return 'The AI service could not be reached. Check that it is running.';
  }
  if (/\b401\b|\b403\b|\bunauthorized\b|\bforbidden\b|\bcredential\b|\bapi key\b/i.test(raw)) {
    return 'The AI service rejected the saved credentials.';
  }
  return raw.length > 200 ? `${raw.slice(0, 197)}...` : raw;
}

/** Raw failure text behind a closed-by-default disclosure, when it differs from the summary. */
function TechnicalDetails({ raw, summary }: { raw: string; summary: string }): ReactElement | null {
  const clean = raw.trim();
  if (clean === '' || clean === summary) return null;
  return (
    <details className="attention-technical" data-testid="attention-technical-details">
      <summary className="cursor-pointer text-xs leading-[18px] text-muted-foreground">
        Technical details
      </summary>
      <p className="mt-1 min-w-0 text-xs leading-[18px] break-words wrap-anywhere text-muted-foreground">
        {clean}
      </p>
    </details>
  );
}

function rowCard(row: AttentionRow, props: {
  busyId: string | null;
  actionError: AttentionActionError | null;
  onOpenTask: (row: AttentionRow) => void;
  onRetryPickup: (row: AttentionRow) => void;
  onOpenConfigure: () => void;
}): ReactElement {
  const { busyId, actionError, onOpenTask, onRetryPickup, onOpenConfigure } = props;
  const summary = plainErrorSummary(row.reason);
  return (
    <li
      className="attention-row list-none min-w-0 border-0! bg-transparent! p-0!"
      key={row.id}
      data-testid={`attention-row-${row.id}`}
      aria-busy={busyId === row.id || undefined}
    >
      <Card size="sm">
        <CardContent className="space-y-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <strong className="min-w-0 text-sm font-semibold break-words text-card-foreground">
              {row.title}
            </strong>
            <Badge variant="outline">{row.kind}</Badge>
            {row.cardStatus && <Badge variant="secondary">{row.cardStatus}</Badge>}
          </div>
          <p className="text-xs break-words text-muted-foreground">{summary}</p>
          <TechnicalDetails raw={row.reason} summary={summary} />
          <div className="flex flex-wrap items-end gap-2">
            <Actions
              row={row}
              busy={busyId === row.id}
              onOpenTask={onOpenTask}
              onRetryPickup={onRetryPickup}
              onOpenConfigure={onOpenConfigure}
            />
          </div>
          {actionError?.id === row.id && <ErrorNotice presented={actionError.presented} />}
        </CardContent>
      </Card>
    </li>
  );
}

/**
 * One issue row: the root cause, how many runs it swallowed and when it was
 * last seen. Expanding lists the affected rows with their per-row actions —
 * still named by task/goal, never by id.
 */
function IssueCard({ group, props }: {
  group: AttentionIssue;
  props: {
    busyId: string | null;
    actionError: AttentionActionError | null;
    onOpenTask: (row: AttentionRow) => void;
    onRetryPickup: (row: AttentionRow) => void;
    onOpenConfigure: () => void;
  };
}): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const countLabel = issueCountLabel(group.kind, group.count);
  const last = lastSeenLabel(group.lastSeen);
  const samples = group.samples.filter((sample) => sample !== group.label);
  // Categories already have a friendly label; an unclassified signature may be
  // raw HTTP/JSON/term text, so it gets the plain-English summary too.
  const summary = group.category === 'other' ? plainErrorSummary(group.label) : group.label;

  return (
    <li
      className="attention-issue list-none border-0! bg-transparent! p-0!"
      data-testid="attention-issue"
      data-kind={group.kind}
      data-category={group.category}
    >
      <Card size="sm">
        <CardContent className="space-y-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <strong className="min-w-0 text-sm font-semibold break-words text-card-foreground">
              {summary}
            </strong>
            <Badge variant="secondary">{countLabel}</Badge>
            {last && <span className="text-xs text-muted-foreground">· last {last}</span>}
          </div>
          {samples.length > 0 && (
            <p className="text-xs break-words text-muted-foreground">
              Affected: {samples.join(' · ')}
            </p>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={expanded}
              aria-controls={bodyId}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? 'Hide' : 'Show'} {countLabel}
            </Button>
          </div>
          {expanded && (
            <ul id={bodyId} className="m-0 flex list-none flex-col gap-2 p-0">
              {group.rows.map((row) => rowCard(row, props))}
            </ul>
          )}
        </CardContent>
      </Card>
    </li>
  );
}

/** "Needs attention" groups symptoms under their root cause; no batch action. */
export function AttentionQueue({
  rows,
  groups,
  phase,
  partial,
  count,
  retry,
  onOpenTask,
  onRetryPickup,
  onOpenConfigure,
  busyId = null,
  actionError = null,
  collapsed,
}: AttentionQueueProps): ReactElement {
  const [historyOpen, setHistoryOpen] = useState(false);
  const activeGroups = groups.filter((group) => !group.stale);
  const staleGroups = groups.filter((group) => group.stale);
  const rowProps = { busyId, actionError, onOpenTask, onRetryPickup, onOpenConfigure };

  return (
    <QueueSection
      className="attention-queue"
      countClassName="attention-queue__count"
      countAriaLabel={`${count ?? 'unknown'} issues need attention`}
      title="Needs attention"
      accent="recovery"
      collapsedLabel="Nothing needs attention"
      count={count}
      collapsed={collapsed}
      testId="attention-queue"
    >
      {phase === 'loading' && <StateNotice kind="loading" title="Loading attention items…" />}
      {phase === 'error' && (
        <StateNotice
          kind="error"
          title="Attention queue unavailable"
          message="The recovery sources could not be loaded."
          actionLabel="Retry"
          onAction={retry}
        />
      )}
      {(phase === 'stale' || partial) && phase !== 'error' && (
        <StateNotice
          kind="stale"
          title="Refresh failed — showing last known attention items"
          actionLabel="Retry"
          onAction={retry}
        />
      )}
      {phase === 'success' && !partial && rows.length === 0 && (
        <StateNotice kind="empty" title="Nothing needs attention" />
      )}
      {phase === 'success' && !partial && rows.length > 0 && activeGroups.length === 0 && (
        <StateNotice kind="empty" title="No active issues" message="Older issues are under History." />
      )}

      {activeGroups.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {activeGroups.map((group) => (
            <IssueCard key={group.key} group={group} props={rowProps} />
          ))}
        </ul>
      )}

      {staleGroups.length > 0 && (
        <div className="attention-history flex flex-col gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="justify-start"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((value) => !value)}
          >
            {historyOpen ? 'Hide' : 'Show'} history ({staleGroups.length} older issue
            {staleGroups.length === 1 ? '' : 's'})
          </Button>
          {historyOpen && (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {staleGroups.map((group) => (
                <IssueCard key={group.key} group={group} props={rowProps} />
              ))}
            </ul>
          )}
        </div>
      )}
    </QueueSection>
  );
}

export default AttentionQueue;
