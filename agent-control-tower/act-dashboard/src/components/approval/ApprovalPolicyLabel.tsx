import { cn } from 'cn';
import { Badge } from '../ui/badge';

/** The two modes the dashboard run-mode policy settles a tool ask under. */
export type PolicySettledMode = 'AUTO' | 'FULL';

/**
 * Read the mode out of the dashboard policy's settle marker:
 * `auto-approved by approvalMode=AUTO|FULL (policy=dashboard.approval-mode) tool=<name>`.
 *
 * Only that exact marker is recognised. An operator decision, the live-socket
 * marker (`policy=live.approval-mode`, lowercase mode) or any other free-form
 * reason returns `null` — the UI never guesses a mode from arbitrary text.
 */
export function policyApprovalMode(reason: string | null | undefined): PolicySettledMode | null {
  const match = /approvalMode=(AUTO|FULL) \(policy=dashboard\.approval-mode\)/.exec(reason ?? '');
  return match ? (match[1] as PolicySettledMode) : null;
}

const HINT: Record<PolicySettledMode, string> = {
  AUTO: 'Auto-approved by the run’s AUTO mode — not by an operator.',
  FULL: 'Auto-approved by the run’s FULL mode — not by an operator.',
};

/**
 * Read-only label for an ask the dashboard run-mode policy settled. Renders
 * nothing for an operator decision or an unrecognised reason, so today's
 * wording for a human decision is never touched. The mode is already in the
 * marker, so this stays neutral instead of re-deriving `ApprovalModeBadge`
 * tones (the mode itself is a fact, not a live selector).
 */
export function ApprovalPolicyLabel({
  reason,
  className,
}: {
  reason?: string | null;
  className?: string;
}) {
  const mode = policyApprovalMode(reason);
  if (mode === null) return null;
  return (
    <Badge
      variant="outline"
      data-policy-approval-mode={mode}
      title={HINT[mode]}
      className={cn('text-[10.5px] font-semibold', className)}
    >
      Auto-approved · {mode}
    </Badge>
  );
}

export default ApprovalPolicyLabel;
