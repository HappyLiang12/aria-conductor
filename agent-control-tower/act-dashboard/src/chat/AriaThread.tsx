import { useMemo, type ReactNode } from 'react';
import type { ThreadMessageLike } from '@assistant-ui/react';
import type { ConversationActiveRun } from '../api/ariaConversations';
import { Thread, type ThreadComponents } from '../components/assistant-ui/elements/thread.aui';

/** The page owns the composer (slash commands, stop semantics), so the thread keeps only the transcript. */
const NoComposer = () => null;

/**
 * The decisions a reloaded conversation's in-flight run is still waiting on, as
 * assistant-ui seed messages (H1).
 *
 * The timeline records settled turns only, so a page opened mid-run drew no
 * card at all while the run sat on a PENDING approval. The same reserved tool
 * calls the stream adapter emits (`__approval`, `__question`) are seeded from
 * the backend's own ask, so the existing decision cards render and settle
 * through the same decide API — no second card implementation.
 */
export function activeApprovalSeeds(run: ConversationActiveRun | null): ThreadMessageLike[] {
  if (!run || run.approvals.length === 0) return [];
  const parts = run.approvals.map((approval) => {
    if (approval.askType === 'QUESTION' || approval.source === 'CLARIFICATION') {
      return {
        type: 'tool-call' as const,
        toolCallId: `rehydrated-question-${approval.approvalId}`,
        toolName: '__question',
        args: {
          approvalId: approval.approvalId,
          question: approval.content ?? '',
          ...(approval.contextMd ? { contextMd: approval.contextMd } : {}),
        },
        argsText: '',
      };
    }
    return {
      type: 'tool-call' as const,
      toolCallId: `rehydrated-approval-${approval.approvalId}`,
      toolName: '__approval',
      args: {
        approvalId: approval.approvalId,
        // The card falls back to the ask it fetches, so an absent field is
        // omitted instead of serialized as null.
        ...(approval.toolName ? { toolName: approval.toolName } : {}),
        ...(approval.riskTier ? { riskTier: approval.riskTier } : {}),
        ...(approval.expiresAt ? { expiresAt: approval.expiresAt } : {}),
        ...(approval.optionsJson ? { optionsJson: approval.optionsJson } : {}),
      },
      argsText: '',
    };
  });
  return [{
    id: `rehydrated-decisions-${run.runId}`,
    role: 'assistant',
    content: parts,
    createdAt: new Date(),
    status: { type: 'complete', reason: 'stop' } as const,
  }];
}

/**
 * The Aria transcript (Task 7). The generated assistant-ui thread owns the
 * message list, the streaming assistant message, the decision tool cards and
 * their part groups; the page keeps the composer and the empty state.
 *
 * `indicator` renders in place of the default pending dot while the run is live
 * — the page passes the live ProgressTimeline there.
 */
export function AriaThread({ indicator }: { indicator?: ReactNode }) {
  const components = useMemo<ThreadComponents>(() => ({
    Composer: NoComposer,
    Indicator: indicator ? () => <>{indicator}</> : undefined,
  }), [indicator]);

  return (
    // The transcript is the live region the pre-rebuild page had: a streaming
    // answer is appended, so it is announced without stealing focus.
    <div className="mc-stack" aria-live="polite" aria-relevant="additions">
      <Thread components={components} />
    </div>
  );
}

export default AriaThread;
