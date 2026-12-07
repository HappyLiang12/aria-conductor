import { useState } from 'react';
import { decideApproval } from '../api/approvals';
import { OPERATOR_REMEDY_COPY, crossSiteSessionMessage } from '../api/errorPresentation';
import {
  apiErrorMessage,
  applyOperatorHeaders,
  isCrossOriginRejection,
  isOperatorRejection,
} from '../api/operatorSession';
import type { PanelItem } from './ariaPanelState';
import { argumentView } from '../utils/approvalArguments';
import { announceApprovalSettled } from '../utils/approvalSignals';
import { runRef } from '../utils/reference';
import { CopyReferenceButton } from './TechnicalReference';
import { ApprovalPolicyLabel, policyApprovalMode } from './approval/ApprovalPolicyLabel';
import { Button } from './ui/button';
import { Card } from './ui/card';

type AriaApprovalItem = Extract<PanelItem, { kind: 'approval' }>;
/** The states a decision can produce; `pending` is the absence of one. */
type ApprovalOutcome = Exclude<AriaApprovalItem['state'], 'pending'>;

/**
 * The backend answers 409 when the ask is no longer PENDING (it expired, the
 * run was cancelled, or the decision was already taken elsewhere). That is not
 * a transient failure and not something a retry can fix.
 */
function isUnsettleableAsk(error: unknown): boolean {
  const status = (error as { response?: { status?: number } } | undefined)?.response?.status;
  return status === 409;
}

/**
 * A governed tool ask rendered in the conversation (spec A3, F1): the operator
 * decides in place and the parked turn resumes on its still-open stream, so
 * there is no timeout to wait out and no page switch to the Review Queue.
 *
 * `decideApproval` is operator-only, so the local session's CSRF token is
 * applied first — without it the backend fails closed (401/403). A refusal is
 * reported where the operator can act on it, never retried silently.
 */
/**
 * The meta line under the tool name. A settled card already HAS its decision,
 * so it must not ask for one (F-LC1): the live bar showed "ALLOWED ONCE" above
 * "this tool needs your decision before it runs". Each settled state says what
 * happened instead, and only a genuinely pending ask carries the instruction.
 */
function metaCopy(state: AriaApprovalItem['state']): string {
  switch (state) {
    case 'approved':
      return 'you allowed this ask once';
    case 'denied':
      return 'you denied this ask';
    case 'expired':
      return 'the window to decide has closed';
    case 'pending':
      return 'this tool needs your decision before it runs';
  }
}

export function AriaApprovalCard({
  item,
  onSettled,
}: {
  item: AriaApprovalItem;
  onSettled: (state: ApprovalOutcome, reason?: string) => void;
}) {
  const [submitting, setSubmitting] = useState<'allow' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settled = item.state !== 'pending';
  // An APPROVED ask may have been settled by the dashboard run-mode policy: its
  // recorded reason carries the marker. Such a card must say "auto-approved by
  // its mode", never claim the operator allowed it.
  const policyMode = item.state === 'approved' ? policyApprovalMode(item.reason) : null;
  const argument = item.args !== undefined ? argumentView(item.args) : { summary: '', detail: '' };
  const summary = argument.summary;
  // The backend serves `toolPolicy: null` for a tool the catalog does not
  // classify (ApprovalDetail), so the type's optionality is not enough: only a
  // real policy name may be rendered as a reviewed authority.
  const toolPolicy = typeof item.toolPolicy === 'string' && item.toolPolicy !== '' ? item.toolPolicy : null;

  async function decide(approved: boolean): Promise<void> {
    if (submitting !== null || settled) return;
    setSubmitting(approved ? 'allow' : 'deny');
    setError(null);
    applyOperatorHeaders();
    try {
      await decideApproval(item.approvalId, { approved });
      announceApprovalSettled();
      onSettled(approved ? 'approved' : 'denied');
    } catch (err) {
      if (isUnsettleableAsk(err)) {
        // The ask can no longer be decided. Say so with the backend's own
        // wording via the settled line instead of claiming it is still pending.
        onSettled('expired', apiErrorMessage(err, 'This ask is no longer pending.'));
        return;
      }
      setError(
        isCrossOriginRejection(err)
          // Task 37: a 403 carrying the cross-origin marker is not an authority
          // refusal — the request came from a page the backend does not trust, so
          // "the operator must grant access" would answer the wrong question.
          ? `${crossSiteSessionMessage('Approving this ask')} Nothing was decided by the refused call.`
          : isOperatorRejection(err)
          // Same posture as the Review panels: say the refusal, say what the
          // operator can do about it, and say that nothing was decided. The
          // remedy is the shared copy (Task 35) — a reload cannot restore an
          // operator session, so this card must not suggest one.
          ? `Your operator session was refused this decision: ${apiErrorMessage(err, 'operator-only route')}. `
            + `Approvals are operator-only. ${OPERATOR_REMEDY_COPY} Nothing was decided by the refused call.`
          : apiErrorMessage(err, 'The decision could not be recorded — the ask is still pending; retry.'),
      );
    } finally {
      setSubmitting(null);
    }
  }

  return (
    <Card
      className={`ai-decision-card ask-card ai-decision-approval ai-decision-${item.state} gap-2 rounded-lg border border-solid border-border bg-card p-0! text-sm leading-[22px] text-card-foreground ring-0! shadow-none [--card-spacing:0px]`}
    >
      <div className="flex flex-col gap-2 px-3 py-2">
      <div className="ai-decision-head flex items-start justify-between gap-2">
        <span className="ask-q ai-decision-tool m-0"><code className="break-all font-mono text-[13px] leading-5 font-semibold text-primary">{item.toolName}</code></span>
        <span className="ai-decision-tags flex flex-wrap gap-1">
          {item.riskTier !== undefined && <span className="pill risk rounded border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-xs leading-[18px] text-destructive">{item.riskTier}</span>}
          {/* Spec :504-505: a tool the catalog does not classify still resolves to
              READ for backward compatibility, but the card must say it is
              unclassified rather than let a bare tier imply it was reviewed. */}
          {toolPolicy !== null
            ? <span className="pill dim rounded border border-border bg-muted px-2 py-0.5 text-xs leading-[18px] text-muted-foreground">{toolPolicy}</span>
            : <span className="pill dim ai-decision-unclassified rounded border border-border bg-muted px-2 py-0.5 text-xs leading-[18px] text-muted-foreground">unclassified</span>}
        </span>
      </div>
      <div className="ask-meta ai-decision-meta text-xs leading-[18px] font-sans tracking-normal normal-case text-muted-foreground">
        Run · {policyMode !== null ? 'settled by the run’s approval mode' : metaCopy(item.state)}
        <CopyReferenceButton
          className="ml-2"
          reference={runRef(item.runId, 'run')}
        />
      </div>
      {summary !== '' ? (
        <pre
          className="ask-args ai-decision-args mt-1 max-h-[180px] overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-background p-2 font-mono text-[12px] leading-[18px] text-muted-foreground"
          title={argument.detail !== '' ? argument.detail : undefined}
        >
          {summary}
        </pre>
      ) : item.argsStatus === 'unavailable' ? (
        // Not "no arguments": the read failed. Say so, so the operator knows the
        // card is showing them less than the ask carries.
        <div className="ask-meta ai-decision-meta ai-decision-args-unavailable text-xs leading-[18px] tracking-normal normal-case text-muted-foreground">
          The arguments could not be read, so this ask is shown by tool name only.
        </div>
      ) : item.argsStatus === 'reading' ? (
        <div className="ask-meta ai-decision-meta ai-decision-args-reading text-xs leading-[18px] tracking-normal normal-case text-muted-foreground">Reading the arguments…</div>
      ) : null}
      {settled ? (
        policyMode !== null ? (
          <div className="ai-decision-settled ai-decision-policy-settled flex flex-wrap items-center gap-1.5 text-xs leading-[18px] font-sans tracking-normal normal-case text-muted-foreground">
            <ApprovalPolicyLabel reason={item.reason} />
            <span>settled by the run’s mode, not by you.</span>
          </div>
        ) : (
          <div className="ai-decision-settled text-xs leading-[18px] font-sans tracking-normal normal-case text-muted-foreground">
            {item.state === 'approved' ? 'Allowed once' : item.state === 'denied' ? 'Denied' : 'Expired before a decision'}
            {item.reason !== undefined && item.reason !== '' ? ` — ${item.reason}` : ''}
          </div>
        )
      ) : (
        <div className="ask-actions ai-decision-actions flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            className="ai-decision-allow"
            onClick={() => { void decide(true); }}
            disabled={submitting !== null}
          >
            {submitting === 'allow' ? 'Allowing…' : 'Allow once'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ai-decision-deny"
            onClick={() => { void decide(false); }}
            disabled={submitting !== null}
          >
            Deny
          </Button>
        </div>
      )}
      {error !== null && <div role="alert" className="ai-decision-error error-text text-sm leading-[22px] text-destructive">{error}</div>}
      </div>
    </Card>
  );
}

export default AriaApprovalCard;
