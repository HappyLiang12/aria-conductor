import { useEffect, useState } from 'react';
import { getConversationActiveRun, type ConversationActiveApproval } from '@/api/ariaConversations';
import { onApprovalSettled } from '@/utils/approvalSignals';
import { ApprovalToolUI } from './ApprovalToolUI';

const RETRY_DELAY_MS = 350;
const MAX_RETRIES = 8;

function argsOf(approval: ConversationActiveApproval): Record<string, unknown> {
  return {
    approvalId: approval.approvalId,
    ...(approval.toolName ? { toolName: approval.toolName } : {}),
    ...(approval.riskTier ? { riskTier: approval.riskTier } : {}),
    ...(approval.expiresAt ? { expiresAt: approval.expiresAt } : {}),
    ...(approval.optionsJson ? { optionsJson: approval.optionsJson } : {}),
  };
}

/**
 * After a decision commits, the run may already be asking its next question.
 * The original stream can be closed by then, so the page would show only a toast
 * until a reload rehydrated the ask. Poll the run's own read briefly and paint
 * the next ask on the same page.
 */
export function PendingApprovalWatcher({
  conversationId,
  excludeApprovalIds = [],
}: {
  conversationId: string | null;
  /** Asks the thread already paints; the watcher must not paint them again. */
  excludeApprovalIds?: readonly string[];
}) {
  const [approvals, setApprovals] = useState<ConversationActiveApproval[]>([]);

  useEffect(() => {
    setApprovals([]);
    if (!conversationId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const refresh = async (attempt: number) => {
      const run = await getConversationActiveRun(conversationId).catch(() => null);
      if (cancelled) return;
      const pending = run?.approvals ?? [];
      if (pending.length > 0) {
        setApprovals(pending);
        return;
      }
      if (attempt < MAX_RETRIES) {
        timer = setTimeout(() => void refresh(attempt + 1), RETRY_DELAY_MS);
      }
    };

    const off = onApprovalSettled(() => void refresh(0));
    return () => {
      cancelled = true;
      off();
      if (timer) clearTimeout(timer);
    };
  }, [conversationId]);

  const excluded = new Set(excludeApprovalIds);
  const visible = approvals
    .filter((approval) => !excluded.has(approval.approvalId))
    .filter((approval, index, all) =>
      all.findIndex((candidate) => candidate.approvalId === approval.approvalId) === index,
    );
  if (visible.length === 0) return null;

  return (
    <div className="mx-auto mb-3 w-full max-w-[760px] space-y-2" data-testid="next-pending-approvals">
      {visible.map((approval) => (
        <ApprovalToolUI
          key={approval.approvalId}
          type="tool-call"
          args={argsOf(approval) as never}
          toolName="__approval"
          toolCallId={`live-approval-${approval.approvalId}`}
          argsText=""
          status={{ type: 'complete' }}
          addResult={() => {}}
          resume={() => {}}
          respondToApproval={async () => {}}
        />
      ))}
    </div>
  );
}
