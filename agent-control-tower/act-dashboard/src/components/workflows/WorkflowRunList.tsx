import { GitBranch } from 'lucide-react';
import { cn } from 'cn';
import type { WorkflowRun, WorkflowRunStatus } from '../../api/dynamicWorkflows';
import type { QueryPhase } from '../../utils/queryState';
import { StateNotice } from '../StateNotice';
import { StatusBadge } from '../StatusBadge';
import { Select } from '../ui/select';
import { formatTimestamp } from '../../utils/formatTime';

export interface WorkflowRunListProps {
  runs: WorkflowRun[];
  phase: QueryPhase;
  status: WorkflowRunStatus | 'ALL';
  onStatusChange: (status: WorkflowRunStatus | 'ALL') => void;
  selectedRunId: string | null;
  onSelect: (runId: string) => void;
  onRetry: () => void;
}

const STATUSES: Array<WorkflowRunStatus | 'ALL'> = [
  'ALL',
  'RUNNING',
  'WAITING_DECISION',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
];

function formatCreatedAt(iso: string): string {
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? iso : formatTimestamp(iso);
}

/** The run ledger, newest first; a row click drives the inspector. */
export function WorkflowRunList({
  runs,
  phase,
  status,
  onStatusChange,
  selectedRunId,
  onSelect,
  onRetry,
}: WorkflowRunListProps) {
  return (
    <div className="flex flex-col gap-3">
      <label className="flex w-fit flex-col gap-1 text-xs text-muted-foreground">
        Run status
        <Select
          value={status}
          aria-label="Filter runs by status"
          onChange={(event) => onStatusChange(event.target.value as WorkflowRunStatus | 'ALL')}
        >
          {STATUSES.map((value) => (
            <option key={value} value={value}>{value}</option>
          ))}
        </Select>
      </label>

      {phase === 'loading' && <StateNotice kind="loading" title="Loading workflow runs…" />}
      {phase === 'error' && (
        <StateNotice
          kind="error"
          title="Workflow runs unavailable"
          message="The run ledger could not be loaded."
          actionLabel="Retry"
          onAction={onRetry}
        />
      )}
      {phase === 'stale' && (
        <StateNotice
          kind="stale"
          title="Refresh failed — showing the last known runs"
          actionLabel="Retry"
          onAction={onRetry}
        />
      )}
      {phase === 'success' && runs.length === 0 && (
        <StateNotice kind="empty" title="No workflow runs yet" />
      )}

      {runs.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0" data-testid="workflow-run-list">
          {runs.map((run) => {
            const selected = run.id === selectedRunId;
            return (
              <li key={run.id}>
                <button
                  type="button"
                  onClick={() => onSelect(run.id)}
                  aria-pressed={selected}
                  data-testid={`workflow-run-row-${run.id}`}
                  className={cn(
                    'flex w-full flex-col gap-1 rounded-md border border-border bg-card p-2.5 text-left transition-colors duration-[180ms] ease-out hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:outline-none',
                    selected && 'border-primary/60 bg-primary/5 ring-1 ring-primary/40',
                  )}
                >
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate text-[13px] leading-5 font-semibold text-card-foreground" title={run.title}>
                      {run.title}
                    </span>
                    <StatusBadge status={run.status} size="sm" />
                  </span>
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    <span className="font-mono">{run.definitionSlug}@{run.definitionVersion}</span>
                    <span>{formatCreatedAt(run.createdAt)}</span>
                    {run.parentRunId && (
                      <span className="inline-flex items-center gap-1">
                        <GitBranch aria-hidden="true" className="size-3" />
                        forked
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default WorkflowRunList;
