import { useState } from 'react';
import { answerAsk } from '../api/approvals';
import { OPERATOR_REMEDY_COPY, crossSiteSessionMessage } from '../api/errorPresentation';
import {
  apiErrorMessage,
  applyOperatorHeaders,
  isCrossOriginRejection,
  isOperatorRejection,
} from '../api/operatorSession';
import type { PanelItem } from './ariaPanelState';
import { runRef } from '../utils/reference';
import { CopyReferenceButton } from './TechnicalReference';
import { Button } from './ui/button';
import { Card } from './ui/card';

export type AriaClarificationItem = Extract<PanelItem, { kind: 'clarification' }>;
/** The states an answer can produce; `pending` is the absence of one. */
export type ClarificationOutcome = Exclude<AriaClarificationItem['state'], 'pending'>;

/**
 * The backend answers 409 when the ask is no longer waiting for an answer — it
 * expired, the run was finalized, or a concurrent answer already won
 * (`ApprovalController.java:239-262`). That is not a transient failure and not
 * something a retry can fix; the approval card classifies it the same way.
 */
function isUnsettleableAsk(error: unknown): boolean {
  const status = (error as { response?: { status?: number } } | undefined)?.response?.status;
  return status === 409;
}

/**
 * A parked question rendered in the conversation (spec A3, F1). The question
 * ships as the ask's content; the answer goes through the existing
 * `/api/v1/approvals/{id}/answer` route, which wakes the WAITING_INPUT run that
 * is still holding this conversation's stream.
 */
export function AriaClarificationCard({
  item,
  onSettled,
}: {
  item: AriaClarificationItem;
  onSettled: (state: ClarificationOutcome, reason?: string) => void;
}) {
  const [answer, setAnswer] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const settled = item.state !== 'pending';
  const text = answer.trim();

  async function submit(): Promise<void> {
    if (settled || submitting || text === '') return;
    setSubmitting(true);
    setError(null);
    applyOperatorHeaders();
    try {
      await answerAsk(item.approvalId, { approved: true, answer: text });
      onSettled('answered');
    } catch (err) {
      if (isUnsettleableAsk(err)) {
        // The question can no longer be answered. T45 Item 2: say so with the
        // backend's own wording via the settled line, instead of promising that
        // the question is still waiting and inviting a retry that repeats the
        // 409 forever behind a locked composer.
        onSettled('expired', apiErrorMessage(err, 'This question is no longer waiting for an answer.'));
        return;
      }
      setError(
        isCrossOriginRejection(err)
          // Task 37: the cross-origin 403 is not an authority refusal; its remedy
          // is the trusted origin, not a grant.
          ? `${crossSiteSessionMessage('Answering this question')} Nothing was sent by the refused call.`
          : isOperatorRejection(err)
          // Same posture as the Review panels: say the refusal, say what the
          // operator can do about it, and say that nothing was sent. The remedy
          // is the shared copy (Task 35) — a reload cannot restore an operator
          // session, so this card must not suggest one.
          ? `Your operator session was refused this answer: ${apiErrorMessage(err, 'operator-only route')}. `
            + `Answering is operator-only. ${OPERATOR_REMEDY_COPY} Nothing was sent by the refused call.`
          : apiErrorMessage(err, 'The answer could not be sent — the question is still waiting; retry.'),
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card
      className={`ai-decision-card ask-card ai-decision-clarification ai-decision-${item.state} gap-2 rounded-lg border border-solid border-border bg-card p-0! text-sm leading-[22px] text-card-foreground ring-0! shadow-none [--card-spacing:0px]`}
    >
      <div className="flex flex-col gap-2 px-3 py-2">
      <div className="ai-decision-head flex items-start justify-between gap-2">
        <span className="ask-q ai-decision-question min-w-0 break-words text-sm leading-[22px] font-semibold text-card-foreground">{item.question}</span>
        <span className="ai-decision-tags flex flex-wrap gap-1">
          <span className="pill dim rounded border border-border bg-muted px-2 py-0.5 text-xs leading-[18px] text-muted-foreground">QUESTION</span>
        </span>
      </div>
      <div className="ask-meta ai-decision-meta text-xs leading-[18px] font-sans tracking-normal normal-case text-muted-foreground">
        Run · parked until you answer
        <CopyReferenceButton
          className="ml-2"
          reference={runRef(item.runId, 'run')}
        />
      </div>
      {settled ? (
        <div className="ai-decision-settled text-xs leading-[18px] font-sans tracking-normal normal-case text-muted-foreground">
          {item.state === 'answered' ? 'Answered' : 'Expired before an answer'}
          {item.reason !== undefined && item.reason !== '' ? ` — ${item.reason}` : ''}
        </div>
      ) : (
        <div className="ask-actions ai-decision-actions flex flex-wrap items-center gap-2">
          <textarea
            className="ai-clarify-input flex-1 min-w-0 resize-none rounded-md border border-input bg-background px-2.5 py-1.5 text-sm leading-[22px] text-foreground placeholder:text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            aria-label="Your answer"
            rows={2}
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            disabled={submitting}
            placeholder="Answer Aria…"
          />
          <Button
            type="button"
            size="sm"
            className="ai-decision-answer"
            onClick={() => { void submit(); }}
            disabled={text === '' || submitting}
          >
            {submitting ? 'Sending…' : 'Answer'}
          </Button>
        </div>
      )}
      {error !== null && <div role="alert" className="ai-decision-error error-text text-sm leading-[22px] text-destructive">{error}</div>}
      </div>
    </Card>
  );
}

export default AriaClarificationCard;
