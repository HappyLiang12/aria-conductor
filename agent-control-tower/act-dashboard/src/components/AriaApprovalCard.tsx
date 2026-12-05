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
    <div className={`ai-decision-card ask-card ai-decision-approval ai-decision-${item.state}`}>
      <div className="ai-decision-head">
        <span className="ask-q ai-decision-tool"><code>{item.toolName}</code></span>
        <span className="ai-decision-tags">
          {item.riskTier !== undefined && <span className="pill risk">{item.riskTier}</span>}
          {/* Spec :504-505: a tool the catalog does not classify still resolves to
              READ for backward compatibility, but the card must say it is
              unclassified rather than let a bare tier imply it was reviewed. */}
          {toolPolicy !== null
            ? <span className="pill dim">{toolPolicy}</span>
            : <span className="pill dim ai-decision-unclassified">unclassified</span>}
        </span>
      </div>
      <div className="ask-meta ai-decision-meta">
        Run · {policyMode !== null ? 'settled by the run’s approval mode' : metaCopy(item.state)}
        <CopyReferenceButton
          className="ml-2"
          reference={runRef(item.runId, 'run')}
        />
      </div>
      {summary !== '' ? (
        <pre
          className="ask-args ai-decision-args"
          title={argument.detail !== '' ? argument.detail : undefined}
        >
          {summary}
        </pre>
      ) : item.argsStatus === 'unavailable' ? (
        // Not "no arguments": the read failed. Say so, so the operator knows the
        // card is showing them less than the ask carries.
        <div className="ask-meta ai-decision-meta ai-decision-args-unavailable">
          The arguments could not be read, so this ask is shown by tool name only.
        </div>
      ) : item.argsStatus === 'reading' ? (
        <div className="ask-meta ai-decision-meta ai-decision-args-reading">Reading the arguments…</div>
      ) : null}
      {settled ? (
        policyMode !== null ? (
          <div className="ai-decision-settled ai-decision-policy-settled flex flex-wrap items-center gap-1.5">
            <ApprovalPolicyLabel reason={item.reason} />
            <span>settled by the run’s mode, not by you.</span>
          </div>
        ) : (
          <div className="ai-decision-settled">
            {item.state === 'approved' ? 'Allowed once' : item.state === 'denied' ? 'Denied' : 'Expired before a decision'}
            {item.reason !== undefined && item.reason !== '' ? ` — ${item.reason}` : ''}
          </div>
        )
      ) : (
        <div className="ask-actions ai-decision-actions">
          <button
            type="button"
            className="btn btn-primary ai-decision-allow"
            onClick={() => { void decide(true); }}
            disabled={submitting !== null}
          >
            {submitting === 'allow' ? 'Allowing…' : 'Allow once'}
          </button>
          <button
            type="button"
            className="btn btn-ghost ai-decision-deny"
            onClick={() => { void decide(false); }}
            disabled={submitting !== null}
          >
            Deny
          </button>
        </div>
      )}
      {error !== null && <div role="alert" className="ai-decision-error error-text">{error}</div>}
    </div>
  );
}

export default AriaApprovalCard;
