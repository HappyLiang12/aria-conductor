import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
import { listRuns } from '../api/runs';
import { useDecisionQueue, type DecisionRow } from '../hooks/useDecisionQueue';
import { useAttentionQueue, type AttentionRow } from '../hooks/useAttentionQueue';
import { allAuthoritative } from '../utils/queryState';
import { Button } from '../components/ui/button';
import { Card, CardContent } from '../components/ui/card';

interface RowError {
  id: string;
  presented: PresentedError;
}

export const GETTING_STARTED_DISMISSED_KEY = 'aria.overview.getting-started-dismissed';

function readGettingStartedDismissed(): boolean {
  try {
    return window.localStorage.getItem(GETTING_STARTED_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

function persistGettingStartedDismissed(): void {
  try {
    window.localStorage.setItem(GETTING_STARTED_DISMISSED_KEY, '1');
  } catch {
    // Storage unavailable (private mode / quota): dismissal holds for this session.
  }
}

function GettingStartedCard({ onDismiss }: { onDismiss: () => void }) {
  return (
    <Card className="getting-started" data-testid="getting-started">
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2
              id="getting-started-title"
              className="text-[18px] leading-[26px] font-semibold text-foreground"
            >
              Getting started
            </h2>
            <p className="text-sm leading-[22px] text-muted-foreground">
              Three steps to your first run.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="Dismiss getting started"
            onClick={onDismiss}
          >
            Dismiss
          </Button>
        </div>
        <ol
          aria-labelledby="getting-started-title"
          className="grid list-decimal gap-2.5 pl-5 text-sm leading-[22px] sm:grid-cols-3"
        >
          <li className="min-w-0">
            <Link
              to="/aria"
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              Chat with Aria
            </Link>
            <p className="text-xs leading-[18px] text-muted-foreground">
              Ask a question or describe a task.
            </p>
          </li>
          <li className="min-w-0">
            <Link
              to="/crew"
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              Create an assistant
            </Link>
            <p className="text-xs leading-[18px] text-muted-foreground">
              Add an agent with a role and an AI engine.
            </p>
          </li>
          <li className="min-w-0">
            <Link
              to="/workflows"
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              Run a template workflow
            </Link>
            <p className="text-xs leading-[18px] text-muted-foreground">
              Start from a pre-built flow and watch it run.
            </p>
          </li>
        </ol>
      </CardContent>
    </Card>
  );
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
  const [searchParams, setSearchParams] = useSearchParams();
  const configureHandledRef = useRef(false);
  useEffect(() => {
    if (searchParams.get('configure') !== 'llm-providers') {
      configureHandledRef.current = false;
      return;
    }
    if (configureHandledRef.current) return;
    configureHandledRef.current = true;
    openConfigure('llm');
    const next = new URLSearchParams(searchParams);
    next.delete('configure');
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);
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
  const [gettingStartedDismissed, setGettingStartedDismissed] = useState(
    readGettingStartedDismissed,
  );
  // First-run onboarding only appears after the runs read confirms zero runs;
  // loading/error never flashes it as "empty".
  const { data: runs, isSuccess: runsLoaded } = useQuery({
    queryKey: ['runs-all'],
    queryFn: listRuns,
    refetchInterval: 30_000,
  });
  const showGettingStarted = !gettingStartedDismissed
    && runsLoaded
    && (runs?.length ?? 0) === 0;
  const dismissGettingStarted = () => {
    setGettingStartedDismissed(true);
    persistGettingStartedDismissed();
  };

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
              : 'overview-grid grid grid-cols-1! items-start gap-4 px-0 pt-0 pb-20 2xl:grid-cols-[minmax(0,1fr)_minmax(320px,380px)]!'
          }
        >
        <div className="overview-main flex min-w-0 flex-col gap-4" data-overview-column>
          {reviewId ? (
            <ReviewWorkspace itemId={reviewId} />
          ) : (
            <>
              {showGettingStarted && <GettingStartedCard onDismiss={dismissGettingStarted} />}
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
