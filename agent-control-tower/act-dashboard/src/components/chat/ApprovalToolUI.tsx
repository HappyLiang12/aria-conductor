import { useEffect, useMemo, useRef, useState } from 'react';
import type { ToolCallMessagePartComponent } from '@assistant-ui/react';
import { decideApproval, getApproval } from '@/api/approvals';
import { applyOperatorHeaders } from '@/api/operatorSession';
import type { Approval } from '@/types';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { argumentView } from '@/utils/approvalArguments';
import { announceApprovalSettled } from '@/utils/approvalSignals';
import { ApprovalPolicyLabel } from '@/components/approval/ApprovalPolicyLabel';
import { decisionErrorMessage, isUnsettleableAsk } from './decisionToolkit';

/**
 * Arguments of the reserved `__approval` tool call (spec Task 6 maps the SSE
 * `approval_required` frame into this shape). `toolName` is the tool the
 * *governed* call is about — the reserved tool this card renders is
 * `__approval` itself; the collision with the part's own `toolName` prop is
 * intentional.
 */
export interface ApprovalArgs {
  approvalId: string;
  toolName: string;
  riskTier?: string;
  toolPolicy?: string;
  expiresAt?: string;
  /**
   * The decision set the core offered, verbatim (`PermissionOption` rows:
   * `{ optionId, choice: "ALLOW_ONCE" | "DENY" }`, or ACP-shaped
   * `{ id, kind, label }`). Absent or unreadable → Allow/Deny fallback. An
   * option wider than one call (`allow_always`, allow-for-session) is not
   * rendered: the decide API records one allow-once or one denial and has no
   * session grant to give (H3).
   */
  optionsJson?: string;
}

/** One decision the core offered, with the boolean this card can post for it. */
interface OfferedOption {
  /** What the button says — the decision it records, never a wider promise. */
  label: string;
  /** Only the two decisions `decideApproval` can record are offered. */
  approved: boolean;
  /** The core's own wording when `label` had to be repainted (N2). */
  coreLabel?: string;
}

/** Words that mean "authorize this one call". */
const ALLOW_WORDS = new Set([
  'allow',
  'allowed',
  'approve',
  'approved',
  'accept',
  'accepted',
  'confirm',
  'once',
  'proceed',
  'yes',
  'ok',
]);

/** Words that mean "authorize nothing". */
const REJECT_WORDS = new Set([
  'reject',
  'rejected',
  'deny',
  'denied',
  'cancel',
  'cancelled',
  'canceled',
  'abort',
  'dismiss',
  'decline',
  'declined',
  'refuse',
  'no',
]);

function words(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  return value.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function humanize(id: string): string {
  const text = id.replace(/[_-]+/g, ' ').trim();
  return text === '' ? id : text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The boolean decision an offered option stands for, or `null` when it stands
 * for none.
 *
 * A rejection word wins over an allow word (`reject_once` carries both). An
 * option that widens scope (`allow_always`, allow-for-session) and one that
 * negates (“not …”) resolve to `null`: `decideApproval` only accepts
 * `{ approved: boolean }` and records one allow-once decision, so a
 * session-wide grant cannot be honoured here, and claiming it could is exactly
 * the kind of dishonest affordance this card exists to avoid.
 */
function decisionOf(option: Record<string, unknown>): boolean | null {
  const tokens = [
    ...words(option.kind),
    ...words(option.choice),
    ...words(option.optionId),
    ...words(option.id),
  ];
  if (tokens.includes('always') || tokens.includes('not')) return null;
  if (tokens.some((token) => REJECT_WORDS.has(token))) return false;
  if (tokens.some((token) => ALLOW_WORDS.has(token))) return true;
  return null;
}

function labelOf(option: Record<string, unknown>, index: number): string {
  for (const key of ['label', 'name', 'optionId', 'id'] as const) {
    const value = option[key];
    if (typeof value === 'string' && value.trim() !== '') {
      return key === 'label' || key === 'name' ? value : humanize(value);
    }
  }
  return `Option ${index + 1}`;
}

/**
 * Words that read as "cancel the run" rather than "deny this ask".
 *
 * The core names its refusal `Cancel`; painted verbatim above a live run, that
 * button looks like the Stop control (N2: an operator expected the run to be
 * cancelled, but pressing it denied the ask). Stop on the composer owns the
 * run; this card only ever settles the ask.
 */
const RUN_CANCEL_WORDS = new Set(['cancel', 'cancelled', 'canceled', 'abort', 'dismiss', 'stop']);

/** The label to paint for a decision: a run-cancel word on a denial reads `Deny`. */
function paintLabel(label: string, approved: boolean): string {
  if (approved) return label;
  return words(label).some((token) => RUN_CANCEL_WORDS.has(token)) ? 'Deny' : label;
}

/**
 * The offered options the operator can actually settle, or an empty list.
 *
 * An option `decideApproval` cannot express (a session-wide "always" grant, a
 * negation) is not painted at all: the decide API records one allow-once or one
 * denial, so rendering such a button would promise an authority the backend
 * does not have (H3). When nothing decidable is left, the Allow/Deny fallback
 * stands in — the same two decisions the API does support.
 */
function parseOptions(optionsJson: string | undefined): OfferedOption[] {
  if (!optionsJson) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(optionsJson);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry, index) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return [];
    const option = entry as Record<string, unknown>;
    const approved = decisionOf(option);
    if (approved === null) return [];
    const coreLabel = labelOf(option, index);
    const label = paintLabel(coreLabel, approved);
    return [{ label, approved, ...(label === coreLabel ? {} : { coreLabel }) }];
  });
}

function nonEmpty(value: string | undefined | null): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

export const ApprovalToolUI: ToolCallMessagePartComponent<ApprovalArgs> = ({ args }) => {
  const [state, setState] = useState<'pending' | 'submitting' | 'allowed' | 'denied' | 'error' | 'expired'>('pending');
  const [error, setError] = useState<string | null>(null);
  /** Why a 409 settled the ask; the backend's own wording. */
  const [settleReason, setSettleReason] = useState<string | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [detailState, setDetailState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const offered = useMemo(() => parseOptions(args.optionsJson), [args.optionsJson]);

  // The SSE frame names the ask but carries neither its arguments nor its
  // policy (spec A2), so the card reads the ask it names — the same read the
  // legacy AriaApprovalCard performed. A failed read is reported, not guessed.
  useEffect(() => {
    let alive = true;
    setDetailState('loading');
    void getApproval(args.approvalId)
      .then((detail) => {
        if (!alive) return;
        setApproval(detail);
        setDetailState('ready');
      })
      .catch(() => {
        if (alive) setDetailState('unavailable');
      });
    return () => { alive = false; };
  }, [args.approvalId]);
  /**
   * Synchronous in-flight guard: a double-click can dispatch two clicks before
   * React re-renders, and the backend rejects the second overlapping decision
   * with a 409 — which would replace the landed receipt with an error card.
   * The ref settles that race; `state === 'submitting'` keeps the controls
   * disabled for the user.
   */
  const inFlight = useRef(false);

  async function decide(approved: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setState('submitting');
    try {
      // The decision endpoint is operator-only and refuses the cookie-authenticated
      // mutation without the session's CSRF header.
      applyOperatorHeaders();
      await decideApproval(args.approvalId, { approved });
      announceApprovalSettled();
      setError(null);
      setState(approved ? 'allowed' : 'denied');
    } catch (failure) {
      if (isUnsettleableAsk(failure)) {
        // The ask can no longer be decided: show the backend's wording as a
        // receipt, never as a still-pending error the operator could retry.
        setSettleReason(decisionErrorMessage(
          failure,
          'Deciding this ask',
          'This ask is no longer pending.',
        ));
        setState('expired');
        return;
      }
      setError(decisionErrorMessage(
        failure,
        'Approving this ask',
        'The decision could not be recorded — the ask is still pending; retry.',
      ));
      setState('error');
    } finally {
      inFlight.current = false;
    }
  }

  const toolName = nonEmpty(args.toolName) ?? nonEmpty(approval?.toolName) ?? 'tool';
  // The frame may omit the tier/policy; the ask fetched on mount supplies them.
  const riskTier = nonEmpty(approval?.riskTier) ?? nonEmpty(args.riskTier);
  const toolPolicy = nonEmpty(approval?.toolPolicy) ?? nonEmpty(args.toolPolicy);
  const expiresAt = args.expiresAt ?? approval?.expiresAt ?? undefined;
  const argsText = argumentView(approval?.arguments ?? '').summary;

  if (state === 'allowed' || state === 'denied') {
    return (
      <p className="text-sm leading-[22px] text-muted-foreground">
        {state === 'allowed' ? 'Allowed' : 'Denied'} · {toolName}
      </p>
    );
  }
  if (state === 'expired') {
    return (
      <p role="status" className="text-sm leading-[22px] text-muted-foreground">
        Expired or decided elsewhere · {toolName}
        {settleReason ? ` — ${settleReason}` : ''}
      </p>
    );
  }

  return (
    <div className="my-2 rounded-lg border border-border bg-card p-4 text-sm leading-[22px]">
      <div className="flex flex-wrap items-center gap-2">
        {/* An absent tier is unclassified — never the invented REVIEW default. */}
        <Badge variant={riskTier === 'DESTRUCTIVE' ? 'destructive' : 'secondary'}>
          {riskTier ?? 'unclassified'}
        </Badge>
        <span className="font-medium">Approve {toolName}?</span>
        {toolPolicy && <Badge variant="outline">{toolPolicy}</Badge>}
        {/* Read-only: an ask the dashboard run-mode policy already settled shows
            its mode. An operator decision (or any other reason) renders
            nothing here, so the card's wording and controls are unchanged. */}
        <ApprovalPolicyLabel reason={approval?.reason} />
      </div>
      {expiresAt && (
        <p className="mt-1 text-xs leading-[18px] text-muted-foreground">
          Expires {new Date(expiresAt).toLocaleTimeString()}
        </p>
      )}
      {argsText !== '' ? (
        <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-muted/40 p-2 text-xs leading-[18px] whitespace-pre-wrap text-foreground">
          {argsText}
        </pre>
      ) : detailState === 'loading' ? (
        <p className="mt-2 text-xs leading-[18px] text-muted-foreground">Reading the arguments…</p>
      ) : detailState === 'unavailable' ? (
        <p className="mt-2 text-xs leading-[18px] text-muted-foreground">
          The arguments could not be read, so this ask is shown by tool name only.
        </p>
      ) : null}
      {error && (
        <p role="alert" className="mt-2 text-sm leading-[22px] text-destructive">
          {error}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {offered.length > 0 ? (
          offered.map((option, index) => (
            <Button
              key={`${index}-${option.label}`}
              size="sm"
              variant={option.approved ? 'default' : 'outline'}
              disabled={state === 'submitting'}
              title={
                option.coreLabel
                  ? `Denies this ask; the run keeps going — the core offered it as “${option.coreLabel}”.`
                  : undefined
              }
              onClick={() => void decide(option.approved)}
            >
              {option.label}
            </Button>
          ))
        ) : (
          <>
            <Button size="sm" disabled={state === 'submitting'} onClick={() => void decide(true)}>
              Allow
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={state === 'submitting'}
              onClick={() => void decide(false)}
            >
              Deny
            </Button>
          </>
        )}
      </div>
    </div>
  );
};
