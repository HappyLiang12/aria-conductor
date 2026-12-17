import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import ExecutiveSummary from '../components/ExecutiveSummary';
import KanbanBoard from '../components/KanbanBoard';
import AgentTeam from '../components/AgentTeam';
import ActivityTimeline from '../components/ActivityTimeline';
import MorningBriefing from '../components/MorningBriefing';
import { DecisionQueue } from '../components/DecisionQueue';
import { AttentionQueue } from '../components/AttentionQueue';
import { ReviewWorkspace } from '../components/ReviewWorkspace';
import { PageFrame } from '../components/layout/PageFrame';
import { PageHeader } from '../components/layout/PageHeader';
import { useDrawerContext } from '../components/DrawerContext';
import { approveApproval, answerAsk, rejectApproval } from '../api/approvals';
import { transitionKanbanItem } from '../api/kanban';
import { openConfigure, presentError, type PresentedError } from '../api/errorPresentation';
import { useDecisionQueue, type DecisionRow } from '../hooks/useDecisionQueue';
import { useAttentionQueue, type AttentionRow } from '../hooks/useAttentionQueue';
import { allAuthoritative } from '../utils/queryState';

interface RowError {
  id: string;
  presented: PresentedError;
}

/**
 * Decision-first Overview: what waits on the operator first, then the board.
 * A section collapses only after every contributing source succeeded and both
 * authoritative counts are zero; partial/stale/error never become "all clear".
 */
export default function OverviewPage() {
  const queryClient = useQueryClient();
  const { state, openTaskDrawer, openReviewMode } = useDrawerContext();
  const reviewId = state.reviewTargetId;
  // Hover and focus are tracked separately: leaving with the pointer while an
  // inline answer still has focus must not let a poll re-sort the rows.
  const [queueHover, setQueueHover] = useState(false);
  const [queueFocus, setQueueFocus] = useState(false);
  const [decisionError, setDecisionError] = useState<RowError | null>(null);
  // One set, not one id: two different rows may be decided concurrently, and a
  // shared useMutation instance cannot express that with its own isPending.
  const [decisionBusyIds, setDecisionBusyIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [attentionBusyId, setAttentionBusyId] = useState<string | null>(null);
  const [attentionError, setAttentionError] = useState<RowError | null>(null);

  const locked = Boolean(reviewId) || state.taskDrawer.open || queueHover || queueFocus;
  const decision = useDecisionQueue({ locked });
  const attention = useAttentionQueue({ locked });

  const invalidateDecision = () => {
    void queryClient.invalidateQueries({ queryKey: ['approvals'] });
    void queryClient.invalidateQueries({ queryKey: ['kanban-items'] });
    void queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
  };

  const markDecisionBusy = (id: string, busy: boolean) => {
    setDecisionBusyIds((prev) => {
      const next = new Set(prev);
      if (busy) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const decideMutation = useMutation({
    mutationFn: async ({ row, approved, note }: { row: DecisionRow; approved: boolean; note?: string }) =>
      approved ? approveApproval(row.approvalId, note) : rejectApproval(row.approvalId, note),
  });

  const answerMutation = useMutation({
    mutationFn: async ({ row, answer }: { row: DecisionRow; answer: string }) =>
      answerAsk(row.approvalId, { answer, approved: true }),
  });

  const runDecision = (row: DecisionRow, approved: boolean, note?: string) => {
    setDecisionError(null);
    markDecisionBusy(row.id, true);
    decideMutation.mutate(
      { row, approved, note },
      {
        onSuccess: invalidateDecision,
        onError: (error) => {
          setDecisionError({ id: row.id, presented: presentError(error, 'Decision failed.') });
        },
        onSettled: () => markDecisionBusy(row.id, false),
      },
    );
  };

  const runAnswer = (row: DecisionRow, answer: string) => {
    setDecisionError(null);
    markDecisionBusy(row.id, true);
    answerMutation.mutate(
      { row, answer },
      {
        onSuccess: invalidateDecision,
        onError: (error) => {
          setDecisionError({ id: row.id, presented: presentError(error, 'Answer failed.') });
        },
        onSettled: () => markDecisionBusy(row.id, false),
      },
    );
  };

  const retryPickupMutation = useMutation({
    mutationFn: async (row: AttentionRow) => {
      if (!row.taskId) throw new Error('Task details unavailable');
      return transitionKanbanItem(row.taskId, { status: 'IN_PROGRESS' });
    },
    onMutate: (row) => {
      setAttentionBusyId(row.id);
      setAttentionError(null);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['kanban-items'] });
      void queryClient.invalidateQueries({ queryKey: ['kanban'] });
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
      void queryClient.invalidateQueries({ queryKey: ['runs-all'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
    onError: (error, row) => {
      setAttentionError({ id: row.id, presented: presentError(error, 'Pickup retry was refused.') });
    },
    onSettled: () => setAttentionBusyId(null),
  });

  const allClear =
    !decision.partial
    && !attention.partial
    && allAuthoritative([decision.phase, attention.phase])
    && decision.count === 0
    && decision.reviewCount === 0
    && attention.count === 0
    // A stale-only history still stays reachable: collapse only when there is
    // nothing at all to expand.
    && (attention.groups?.length ?? 0) === 0;

  const openReviewBoard = () => {
    const target = document.querySelector('[data-testid="lane-REVIEW"]')
      ?? document.querySelector('[data-testid="kanban-board"]');
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleActivate = (row: DecisionRow) => {
    if (!row.taskId) return;
    if (row.state === 'REVIEW') openReviewMode(row.taskId);
    else openTaskDrawer(row.taskId);
  };

  return (
    <PageFrame>
      <div className="view-zone space-y-4" data-view="overview">
        <PageHeader
          title="Overview"
          description="Decisions first — what waits on you, then the board."
        />
        <div
          data-testid="overview-grid"
          className={
            // SHELL-F10: `pb-20` must stay effective. A `p-0!` reset on the same
            // element outranks it (important beats a longhand utility), so the
            // padding is spelled out without any important shorthand.
            reviewId
              ? 'overview-grid overview-grid--review grid grid-cols-1! items-start gap-4 px-0 pt-0 pb-20'
              : 'overview-grid grid grid-cols-1! items-start gap-4 px-0 pt-0 pb-20 min-[1100px]:grid-cols-[minmax(0,1fr)_minmax(320px,380px)]!'
          }
        >
        <div className="overview-main flex min-w-0 flex-col gap-4" data-overview-column>
          {reviewId ? (
            <ReviewWorkspace itemId={reviewId} />
          ) : (
            <>
              <div
                className="overview-queues flex min-w-0 flex-col gap-4"
                onMouseEnter={() => setQueueHover(true)}
                onMouseLeave={() => setQueueHover(false)}
                onFocusCapture={() => setQueueFocus(true)}
                onBlurCapture={(e) => {
                  const next = e.relatedTarget;
                  if (!(next instanceof Node) || !e.currentTarget.contains(next)) {
                    setQueueFocus(false);
                  }
                }}
              >
                <DecisionQueue
                  rows={decision.rows}
                  phase={decision.phase}
                  partial={decision.partial}
                  count={decision.count}
                  reviewCount={decision.reviewCount}
                  retry={decision.retry}
                  onActivate={handleActivate}
                  onDecide={runDecision}
                  onAnswer={runAnswer}
                  onOpenReviews={openReviewBoard}
                  busyIds={decisionBusyIds}
                  actionError={decisionError}
                  collapsed={allClear}
                />
                <AttentionQueue
                  rows={attention.rows}
                  groups={attention.groups ?? []}
                  phase={attention.phase}
                  partial={attention.partial}
                  count={attention.count}
                  retry={attention.retry}
                  onOpenTask={(row) => { if (row.taskId) openTaskDrawer(row.taskId); }}
                  onRetryPickup={(row) => retryPickupMutation.mutate(row)}
                  onOpenConfigure={() => openConfigure('runtime')}
                  busyId={attentionBusyId}
                  actionError={attentionError}
                  collapsed={allClear}
                />
              </div>
              <KanbanBoard />
              <ExecutiveSummary />
            </>
          )}
        </div>
        {!reviewId && (
          <div className="overview-support flex min-w-0 flex-col gap-4" data-overview-column>
            <AgentTeam />
            <ActivityTimeline />
            <MorningBriefing />
          </div>
        )}
      </div>
      {reviewId && (
        <div className="expanded-strip overview-strip grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <AgentTeam />
          <ActivityTimeline />
          <MorningBriefing />
        </div>
      )}
      </div>
    </PageFrame>
  );
}
