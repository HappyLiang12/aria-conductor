import { cn } from 'cn';
import type { ApprovalMode } from '../../types';
import { Badge } from '../ui/badge';

const LABEL: Record<ApprovalMode, string> = {
  ASK: 'Ask',
  AUTO: 'Auto',
  FULL: 'Full',
};

const TONE: Record<ApprovalMode, string> = {
  ASK: 'border-border bg-muted text-muted-foreground',
  AUTO: 'border-primary/30 bg-primary/10 text-primary',
  FULL: 'border-destructive/30 bg-destructive/10 text-destructive',
};

const HINT: Record<ApprovalMode, string> = {
  ASK: 'Approval mode: Ask — every tool action waits for approval.',
  AUTO: 'Approval mode: Auto — routine tool actions run, risky ones ask.',
  FULL: 'Approval mode: Full — all tool actions run; human checkpoints remain.',
};

/**
 * Read-only approval-mode label for run rows and kanban cards. A `NULL`/absent
 * stored mode is `ASK` (the backend's documented default), so an older payload
 * never renders a blank label.
 */
export function ApprovalModeBadge({
  mode,
  className,
}: {
  mode?: ApprovalMode | null;
  className?: string;
}) {
  const resolved: ApprovalMode = mode ?? 'ASK';
  return (
    <Badge
      variant="outline"
      data-approval-mode={resolved}
      title={HINT[resolved]}
      className={cn('text-[10.5px] font-semibold', TONE[resolved], className)}
    >
      {LABEL[resolved]}
    </Badge>
  );
}

export default ApprovalModeBadge;
