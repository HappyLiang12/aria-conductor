import { cn } from 'cn';
import { Badge } from './ui/badge';

interface StatusBadgeProps {
  status: string;
  size?: 'sm' | 'md';
}

export type StatusTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

/**
 * C07: the one status label/tone authority. The stored enum values do not
 * change — APIs, comparisons and data reducers keep `RUNNING`, `WAITING_INPUT`
 * and friends — only the presented sentence-case label and semantic tone are
 * mapped here. Anything unreported is `Unknown`/neutral, never a raw fallback.
 */
export const STATUS_PRESENTATION: Readonly<
  Record<string, { label: string; tone: StatusTone }>
> = {
  // Agent health
  HEALTHY: { label: 'Healthy', tone: 'success' },
  NOT_CHECKED: { label: 'Not checked', tone: 'neutral' },
  DEGRADED: { label: 'Degraded', tone: 'warning' },
  UNHEALTHY: { label: 'Unhealthy', tone: 'danger' },
  RETIRED: { label: 'Retired', tone: 'neutral' },
  // Run status
  PENDING: { label: 'Pending', tone: 'info' },
  INITIALIZING: { label: 'Initializing', tone: 'info' },
  RUNNING: { label: 'Running', tone: 'info' },
  EXECUTING: { label: 'Executing', tone: 'info' },
  PAUSED: { label: 'Paused', tone: 'warning' },
  WAITING_INPUT: { label: 'Waiting for input', tone: 'warning' },
  WAITING_DECISION: { label: 'Waiting for decision', tone: 'warning' },
  COMPLETED: { label: 'Completed', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
  ABORTED: { label: 'Aborted', tone: 'danger' },
  SKIPPED: { label: 'Skipped', tone: 'neutral' },
  // Workflow definition lifecycle
  ACTIVE: { label: 'Active', tone: 'success' },
  ARCHIVED: { label: 'Archived', tone: 'neutral' },
  // Approval
  APPROVED: { label: 'Approved', tone: 'success' },
  DENIED: { label: 'Denied', tone: 'danger' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
  // Knowledge
  DRAFT: { label: 'Draft', tone: 'neutral' },
  REJECTED: { label: 'Rejected', tone: 'danger' },
  // Decision lessons
  CANDIDATE: { label: 'Candidate', tone: 'warning' },
  VERIFIED: { label: 'Verified', tone: 'success' },
  DISMISSED: { label: 'Dismissed', tone: 'neutral' },
};

const TONE_CLASS: Record<StatusTone, string> = {
  // C3.2 status roles: each tone consumes the semantic surface + text tokens.
  success: 'status-tone-success border-success bg-success-surface text-success',
  warning: 'status-tone-warning border-warning bg-warning-surface text-warning',
  danger: 'status-tone-danger border-destructive bg-destructive-surface text-destructive',
  info: 'status-tone-info border-primary/40 bg-primary/10 text-primary',
  neutral: 'status-tone-neutral border-border bg-muted text-muted-foreground',
};

/**
 * Run/agent/approval status badge: a readable label plus one semantic tone.
 *
 * C3.3: metadata/badge type is 12/18; C3.4: badge radius 4px, not a pill. The
 * `status-badge status-badge-<size>` hooks stay because page/E2E contracts and
 * the size tests pin them (the legacy hook paint is retired in F3).
 */
export function StatusBadge({ status, size = 'md' }: StatusBadgeProps) {
  const presented = STATUS_PRESENTATION[status] ?? { label: 'Unknown', tone: 'neutral' };
  return (
    <Badge
      variant="outline"
      data-tone={presented.tone}
      className={cn(
        'status-badge rounded-sm border px-2 py-0.5 text-xs leading-[18px] font-medium',
        `status-badge-${size}`,
        TONE_CLASS[presented.tone],
      )}
    >
      {presented.label}
    </Badge>
  );
}
