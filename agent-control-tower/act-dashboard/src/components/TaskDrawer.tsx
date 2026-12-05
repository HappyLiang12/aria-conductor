import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  getKanbanItem,
  transitionKanbanItem,
  updateKanbanItem,
} from '../api/kanban';
import { listAsksByKanbanItem } from '../api/approvals';
import { listAgents } from '../api/agents';
import { getRun } from '../api/runs';
import { presentError } from '../api/errorPresentation';
import ErrorNotice, { RunErrorNotice } from './ErrorNotice';
import { useDrawerContext, dispatchOpenAgentDrawer } from './DrawerContext';
import { DecisionPanel, ReviewResultView, RunOutcomeChip, runOutcomeFromStatus } from './ReviewPanels';
import { MarkdownViewer } from './MarkdownViewer';
import { ConfirmDialog } from './ConfirmDialog';
import { Button } from './ui/button';
import { Card, CardContent } from './ui/card';
import { formatTimestamp } from '../utils/formatTime';
import { tokenUsageText } from '../utils/tokenUsage';
import { reviewNeedsHuman } from '../utils/reviewState';
import { agentRef, runRef } from '../utils/reference';
import { CopyReferenceButton } from './TechnicalReference';
import { ApprovalModeControl } from './approval/ApprovalModeControl';
import { ApprovalModeBadge } from './approval/ApprovalModeBadge';
import { ApprovalPolicyLabel, policyApprovalMode } from './approval/ApprovalPolicyLabel';
import type { ApprovalMode, KanbanItem, KanbanPriority, KanbanStatus } from '../types';

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                   */
/* -------------------------------------------------------------------------- */

const STATUS_LABEL: Record<KanbanStatus, string> = {
  BACKLOG: 'Backlog',
  TODO: 'To Do',
  IN_PROGRESS: 'In Progress',
  REVIEW: 'Review',
  DONE: 'Done',
  BLOCKED: 'Blocked',
  CANCELLED: 'Cancelled',
};

const PRIORITY_TONE: Record<KanbanPriority, string> = {
  LOW: 'pill ok',
  MEDIUM: 'pill',
  HIGH: 'pill warn',
  CRITICAL: 'pill danger',
};

// Mirror of the backend ALLOWED_TRANSITIONS — drives the drawer's transition
// buttons only (drop-target legality lives in KanbanBoard's LEGAL_DROPS).
// BLOCKED is retired; CANCELLED/DONE are reachable only via footer actions.
const TRANSITIONS: Record<KanbanStatus, KanbanStatus[]> = {
  BACKLOG: ['TODO', 'CANCELLED'],
  TODO: ['IN_PROGRESS', 'BACKLOG', 'CANCELLED'],
  IN_PROGRESS: ['TODO', 'BACKLOG', 'REVIEW', 'DONE', 'CANCELLED'],
  REVIEW: ['IN_PROGRESS', 'TODO', 'DONE', 'CANCELLED'],
  // Defect D3: a finished card can be sent back for redo (Backlog or Todo).
  DONE: ['BACKLOG', 'TODO'],
  CANCELLED: [],
  BLOCKED: [],
};

interface ParsedLabels {
  acceptance: string[];
  artifacts: string[];
  raw: string[];
}

function parseLabels(item: KanbanItem | undefined): ParsedLabels {
  const empty: ParsedLabels = { acceptance: [], artifacts: [], raw: [] };
  if (!item?.labels) return empty;

  // Best-effort parser: labels may be JSON, comma-list, or plain text.
  const labels = item.labels.trim();
  if (labels.startsWith('{') || labels.startsWith('[')) {
    try {
      const parsed = JSON.parse(labels);
      if (Array.isArray(parsed)) {
        return { ...empty, raw: parsed.map(String) };
      }
      return {
        acceptance: Array.isArray(parsed.acceptance) ? parsed.acceptance.map(String) : [],
        artifacts: Array.isArray(parsed.artifacts) ? parsed.artifacts.map(String) : [],
        raw: Array.isArray(parsed.raw) ? parsed.raw : [],
      };
    } catch {
      /* fall through */
    }
  }
  return { ...empty, raw: labels.split(',').map((s) => s.trim()).filter(Boolean) };
}

/* -------------------------------------------------------------------------- */
/*  TaskDrawer                                                                */
/* -------------------------------------------------------------------------- */

export function TaskDrawer() {
  const { state, closeTaskDrawer, openReviewMode } = useDrawerContext();
  const { open, itemId } = state.taskDrawer;
  const queryClient = useQueryClient();

  // Spec 10.3: Expand swaps the drawer for the in-place ReviewWorkspace, which
  // only exists inside the Overview layout ('/'). The drawer itself mounts on
  // every route, so on any other route the affordance must not render —
  // expanding there would create a workspace with nowhere to land.
  const onOverview = useLocation().pathname === '/';

  const [confirmingReject, setConfirmingReject] = useState(false);
  // FULL is confirmation-gated on every start surface, including this edit.
  const [pendingFullMode, setPendingFullMode] = useState(false);

  // Task 7 focus contract: opening moves focus to the card heading (the first
  // thing worth reading), closing returns it to the opener; if the opener is
  // gone, the close control is the fallback. The opener is captured before the
  // programmatic focus so a dialog-like open cannot capture its own heading.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const closeRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body) {
      openerRef.current = active;
    }
    const raf = requestAnimationFrame(() => {
      const heading = headingRef.current;
      if (!heading) return;
      // The frame is deferred, so an operator (or a slow CI runner's test) can
      // reach a field inside the open drawer before it lands. Focusing the
      // heading then would pull the caret out mid-draft and send the rest of
      // the typing nowhere, so the frame yields to an already-focused control.
      const drawer = heading.closest('.drawer.open');
      const active = document.activeElement;
      if (
        drawer
        && active instanceof HTMLElement
        && active !== drawer
        && active !== heading
        && drawer.contains(active)
      ) {
        return;
      }
      heading.focus();
    });
    return () => {
      cancelAnimationFrame(raf);
      const opener = openerRef.current;
      openerRef.current = null;
      const target = opener?.isConnected ? opener : closeRef.current;
      // React restores focus to the element that was focused when the commit
      // began (the heading) after running mutation effects, which would undo a
      // synchronous restore here. One microtask later the opener wins.
      queueMicrotask(() => {
        if (target?.isConnected) target.focus();
      });
    };
  }, [open]);

  // The dialog is a sibling of the drawer (fixed positioning needs to escape
  // the drawer's transform). Closing the drawer must therefore drop the gate
  // explicitly, or it would re-open over the next card.
  useEffect(() => {
    if (!open) {
      setConfirmingReject(false);
      setPendingFullMode(false);
    }
  }, [open]);

  // Focus starts inside the drawer now, and DrawerContext deliberately ignores
  // Escape that originates inside it. Keep Escape working for the drawer itself
  // without stealing the key from a draft or from a dialog stacked on top.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const drawer = document.querySelector('.drawer.open');
      const target = e.target instanceof Node ? e.target : null;
      if (!drawer || !target || !drawer.contains(target)) return;
      if (document.querySelector('.modal-overlay, .modal.open')) return;
      if (
        target instanceof Element &&
        target.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        return;
      }
      closeTaskDrawer();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, closeTaskDrawer]);

  const taskQuery = useQuery({
    queryKey: ['kanban', 'item', itemId],
    queryFn: () => getKanbanItem(itemId as string),
    enabled: open && Boolean(itemId),
    retry: false,
  });

  const item = taskQuery.data;

  // HITL asks attached to this card — fetched whenever the drawer is open,
  // because asks may sit on any column (mid-run gate approvals included).
  const asksQuery = useQuery({
    queryKey: ['kanban', 'asks', itemId],
    queryFn: () => listAsksByKanbanItem(itemId as string),
    enabled: open && Boolean(itemId),
  });
  const pendingAsks = (asksQuery.data ?? []).filter((a) => a.status === 'PENDING');

  // Asks the dashboard run-mode policy settled for this card's run. Only the
  // recorded marker qualifies, so an operator decision never picks up this
  // label — its wording stays exactly as it was.
  const policySettledAsks = (asksQuery.data ?? []).filter(
    (ask) => policyApprovalMode(ask.reason) !== null,
  );

  // Defect D4: the card's linked run is fetched on demand so the drawer can show
  // the run's actual work output (status, effort, tokens, result) instead of an
  // inert truncated id. Disabled when the card has no run link.
  const runQuery = useQuery({
    queryKey: ['runs', 'detail', item?.linkedRunId],
    queryFn: () => getRun(item?.linkedRunId as string),
    enabled: open && Boolean(item?.linkedRunId),
    retry: false,
  });
  const linkedRun = runQuery.data;

  // The agent row names the assignee; the id itself stays in the Copy action.
  const agentsQuery = useQuery({
    queryKey: ['agents'],
    queryFn: listAgents,
    enabled: open && Boolean(item?.linkedAgentId),
  });
  const linkedAgent = (agentsQuery.data ?? []).find((agent) => agent.id === item?.linkedAgentId);

  // Task 7: the linked run's outcome for the REVIEW chip. The single-item
  // payload (GET /kanban/items/{id}) does not carry runOutcome — the T1
  // enrichment is listing-only — so a missing value derives from the run the
  // drawer already fetches.
  const runOutcome = item?.runOutcome ?? runOutcomeFromStatus(linkedRun?.status);

  const transitionMutation = useMutation({
    mutationFn: ({
      id,
      status,
      feedback,
    }: {
      id: string;
      status: KanbanStatus;
      feedback?: string;
    }) => transitionKanbanItem(id, { status, feedback }),
    onSuccess: (data) => {
      queryClient.setQueryData(['kanban', 'item', data.id], data);
      queryClient.invalidateQueries({ queryKey: ['kanban'] });
    },
  });

  // Card-level authority the next dispatch inherits. Once the card carries a
  // linked run the mode is frozen (dispatch copied it), so this mutation is
  // only reachable while `linkedRunId` is absent.
  const approvalMutation = useMutation({
    mutationFn: (mode: ApprovalMode) =>
      updateKanbanItem(item?.id as string, { approvalMode: mode }),
    onSuccess: (data) => {
      // The PUT answers with the bare entity: it carries no listing enrichment
      // (`pendingAskCount`, `runOutcome`). Replacing the cached GET payload with
      // it would erase the open-ask count and re-enable Approve on a card whose
      // run is still waiting on a decision, so merge — keeping the enriched
      // fields unless the response actually supplies them.
      queryClient.setQueryData<KanbanItem>(['kanban', 'item', data.id], (current) => ({
        ...current,
        ...data,
        pendingAskCount: data.pendingAskCount ?? current?.pendingAskCount,
        runOutcome: data.runOutcome ?? current?.runOutcome,
      }));
      queryClient.invalidateQueries({ queryKey: ['kanban-items'] });
      queryClient.invalidateQueries({ queryKey: ['kanban'] });
    },
  });

  const dispatched = Boolean(item?.linkedRunId);
  // The linked run's recorded authority wins once it is fetched: the card must
  // never claim a mode the dispatched run does not actually have.
  const effectiveApprovalMode: ApprovalMode =
    linkedRun?.approvalMode ?? item?.approvalMode ?? 'ASK';

  const parsed = useMemo(() => parseLabels(item), [item]);

  // Acceptance criteria come from the card's own labels; a card without any
  // gets an empty state, never a fabricated checklist.
  const acceptance = parsed.acceptance.map((text) => ({ text, done: false }));

  const handleTransition = (status: KanbanStatus) => {
    if (!item) return;
    transitionMutation.mutate({ id: item.id, status });
  };

  const handleApprovalModeChange = (mode: ApprovalMode) => {
    if (!item || item.linkedRunId) return;
    approvalMutation.mutate(mode);
  };

  const handleApprove = () => handleTransition('DONE');
  const handleReject = () => handleTransition('CANCELLED');

  // Only the confirmation's Confirm reaches the reject transition (Task 10).
  const confirmReject = () => {
    setConfirmingReject(false);
    handleReject();
  };

  const validTransitions = item ? TRANSITIONS[item.status] : [];

  // Design (decision-forward review): a REVIEW card with no open ask is a
  // result, not a decision — humans decide only cards that carry an ask. The
  // drawer keeps the result/details but offers no Approve/Reject footer (the
  // lane folds these cards under results and the body renders a read-only view).
  const resultCard = item ? item.status === 'REVIEW' && !reviewNeedsHuman(item) : false;

  return (
    <>
      {open && (
        <div
          className="task-drawer-backdrop"
          onClick={closeTaskDrawer}
          aria-hidden="true"
          role="presentation"
        />
      )}
      {/* Wave 2 D3: the drawer keeps its inline shell. `.drawer.open`,
          DrawerContext's Escape guard, the opening heading focus and the
          opener restore are contracts a Base UI popup would replace, so the
          shell wears the sheet token surfaces (`data-slot="sheet-*"`) instead
          of mounting one — the design's revisit clause allows this. */}
      <aside
        className={`drawer${open ? ' open' : ''} fixed inset-y-0 right-0 z-[100] flex w-[min(460px,94vw)] flex-col border-l border-border bg-card text-card-foreground shadow-2xl transition-transform`}
        data-slot="sheet-content"
        aria-hidden={!open}
        aria-label="Task details drawer"
      >
        <header
          className="flex items-center gap-2.5 border-b border-border px-4 py-3"
          data-slot="sheet-header"
        >
          <div className="min-w-0 flex-1">
            <div className="id text-[11px] tracking-wider text-muted-foreground uppercase">
              TASK
            </div>
            <h3 ref={headingRef} tabIndex={-1} className="truncate text-[15px] font-semibold text-foreground">
              {item?.title ?? (taskQuery.isLoading ? 'Loading…' : 'Select a task')}
            </h3>
          </div>
          {/* Defect D7: entry point into the linked agent's Live Activity
              Stream — only meaningful when the card carries an agent. */}
          {item?.linkedAgentId && (
            <Button
              variant="outline"
              size="sm"
              className="btn"
              aria-label="Open live activity"
              onClick={() => dispatchOpenAgentDrawer(item.linkedAgentId as string)}
            >
              ▶ Live activity
            </Button>
          )}
          {onOverview && item?.status === 'REVIEW' && (
            <Button
              variant="outline"
              size="sm"
              className="btn"
              onClick={() => item && openReviewMode(item.id)}
              aria-label="Expand review"
            >
              ⤢ Expand
            </Button>
          )}
          <div
            ref={closeRef}
            className="close ml-auto cursor-pointer rounded-md px-2 py-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={closeTaskDrawer}
            role="button"
            tabIndex={-1}
            aria-label="Close"
          >
            ✕
          </div>
        </header>

        <div className="body min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
          {taskQuery.isLoading && (
            <div className="loading-spinner py-5">
              <div className="spinner" />
              <span>Loading task…</span>
            </div>
          )}

          {taskQuery.isError && !taskQuery.isLoading && (
            <div className="evidence-error rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              Failed to load task. It may have been deleted.
            </div>
          )}

          {item && (
            <>
              {/* Review decision zone: the first thing an operator sees on a
                  card that is waiting on them — on any column (spec 10.1).
                  While the in-place ReviewWorkspace is open the drawer is
                  closed entirely, so no zone gate is needed here. Keyed by
                  card so answer drafts reset on sibling navigation. */}
              {item.status === 'REVIEW'
                && pendingAsks.length > 0
                && runOutcome != null
                && runOutcome !== 'UNKNOWN' && (
                // Task 7: ask-ful REVIEW cards render the DecisionPanel instead
                // of the result view (which carries its own chip), so the
                // linked run's outcome chip must render here — a failed run
                // must not read as a normal review while asks are decided.
                <div className="dz-title">
                  <RunOutcomeChip outcome={runOutcome} />
                </div>
              )}
              {asksQuery.isError && (
                <ErrorNotice
                  presented={presentError(asksQuery.error, "Failed to load this task's asks.")}
                />
              )}
              {pendingAsks.length > 0 && (
                <DecisionPanel key={item.id} item={item} pendingAsks={pendingAsks} />
              )}
              {item.status === 'REVIEW' && asksQuery.isSuccess && pendingAsks.length === 0 && (
                <ReviewResultView item={item} runOutcome={runOutcome} />
              )}

              {/* Status row */}
              <div className="section-h text-[11px] tracking-wider text-muted-foreground uppercase">
                Status
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {/* D3: manual sign-off is gone. A finished card parked in
                    REVIEW is still REVIEW; no sign-off step is claimed. F24
                    still keeps the ask signal exclusive to reviewNeedsHuman. */}
                <span
                  className={reviewNeedsHuman(item) ? 'pill warn' : 'pill'}
                >
                  {STATUS_LABEL[item.status]}
                </span>
                <span className={PRIORITY_TONE[item.priority]}>{item.priority}</span>
                {item.assignee && (
                  <span className="text-[11.5px] text-muted-foreground">
                    · @{item.assignee}
                  </span>
                )}
                <span className="ml-auto text-[11px] text-muted-foreground">
                  Updated {formatTimestamp(item.updatedAt)}
                </span>
              </div>

              {/* Approval authority a dispatch from this card inherits. The
                  edit is only offered before a run exists: a dispatched run's
                  mode is frozen, and changing the card afterwards would let
                  the card silently claim an authority the run never had. */}
              <div className="section-h text-[11px] tracking-wider text-muted-foreground uppercase">
                Approval
              </div>
              <div
                className="approval-mode-row flex flex-wrap items-center gap-2"
                data-testid="task-approval-mode"
              >
                {dispatched ? (
                  <>
                    <ApprovalModeBadge mode={effectiveApprovalMode} />
                    <span className="text-[11.5px] text-muted-foreground">
                      Locked to the run dispatched from this card.
                    </span>
                  </>
                ) : (
                  <ApprovalModeControl
                    value={item.approvalMode}
                    onChange={handleApprovalModeChange}
                    onFullRequest={() => setPendingFullMode(true)}
                    disabled={approvalMutation.isPending}
                  />
                )}
                {approvalMutation.isPending && (
                  <span className="text-[11px] text-muted-foreground">Saving…</span>
                )}
              </div>
              {/* Read-only: asks this card's run had settled by the run-mode
                  policy, labelled with the mode that settled them. An operator
                  decision records a different reason and is not listed here. */}
              {policySettledAsks.length > 0 && (
                <div
                  className="policy-settled-asks flex flex-col gap-1"
                  data-testid="task-policy-settled"
                >
                  {policySettledAsks.map((ask) => (
                    <div
                      key={ask.id}
                      className="flex flex-wrap items-center gap-2 text-[11.5px] text-muted-foreground"
                    >
                      <ApprovalPolicyLabel reason={ask.reason} />
                      <span className="cell-mono">{ask.toolName ?? 'tool'}</span>
                      <span>settled by the run’s mode, not by you.</span>
                    </div>
                  ))}
                </div>
              )}
              {approvalMutation.error && (
                <ErrorNotice
                  presented={presentError(
                    approvalMutation.error,
                    'The approval mode could not be saved.',
                  )}
                />
              )}

              {/* Description */}
              <div className="section-h text-[11px] tracking-wider text-muted-foreground uppercase">
                Description
              </div>
              <div className="rounded-lg border border-border bg-muted/20 px-2.5 py-2 text-[12.5px] leading-relaxed text-muted-foreground whitespace-pre-wrap">
                {item.description?.trim() ? item.description : 'No description provided.'}
              </div>

              {/* Acceptance Criteria */}
              <div className="section-h text-[11px] tracking-wider text-muted-foreground uppercase">
                Acceptance Criteria
              </div>
              <div className="ac">
                {acceptance.length === 0 && (
                  <div className="px-0.5 py-1 text-[11.5px] text-muted-foreground">
                    No acceptance criteria on this card.
                  </div>
                )}
                {acceptance.map((row, idx) => (
                  <div
                    key={idx}
                    className={`row flex items-start gap-2 rounded-md border border-border bg-muted/20 px-2 py-1.5 text-xs ${row.done ? 'ok' : 'todo'}`}
                  >
                    <span className="check">{row.done ? '✓' : '○'}</span>
                    <div>{row.text}</div>
                  </div>
                ))}
              </div>

              {/* Artifacts */}
              <div className="section-h text-[11px] tracking-wider text-muted-foreground uppercase">
                Artifacts
              </div>
              <div className="artifacts grid gap-1.5">
                {parsed.artifacts.length === 0 && !item.linkedRunId && (
                  <div className="artifact flex items-center gap-2 rounded-lg border border-border bg-muted/20 px-2.5 py-1.5 text-xs text-muted-foreground">
                    <span className="ic">∅</span> No artifacts linked yet.
                  </div>
                )}
                {item.linkedRunId && (
                  <div className="artifact flex items-center gap-2 rounded-lg border border-border bg-muted/20 px-2.5 py-1.5 text-xs">
                    <span className="ic">▶</span>
                    Run{linkedRun ? ` · ${linkedRun.status.toLowerCase()}` : ''}
                    <CopyReferenceButton
                      className="ml-auto"
                      reference={runRef(item.linkedRunId, 'run')}
                    />
                  </div>
                )}
                {item.linkedAgentId && (
                  <div className="artifact flex items-center gap-2 rounded-lg border border-border bg-muted/20 px-2.5 py-1.5 text-xs">
                    <span className="ic">★</span>
                    Agent · {linkedAgent?.name ?? 'Unknown agent'}
                    <CopyReferenceButton
                      className="ml-auto"
                      reference={agentRef(item.linkedAgentId, 'agent')}
                    />
                  </div>
                )}
                {parsed.artifacts.map((a, idx) => (
                  <div
                    key={idx}
                    className="artifact flex items-center gap-2 rounded-lg border border-border bg-muted/20 px-2.5 py-1.5 text-xs"
                  >
                    <span className="ic">📄</span>
                    {a}
                  </div>
                ))}
              </div>

              {/* Linked run result (D4): the card detail must expose what the
                  run actually produced, not just its id in Artifacts. */}
              {item.linkedRunId && (
                <Card size="sm" className="run-result">
                  <CardContent className="grid gap-1.5">
                    <div className="section-h text-[11px] tracking-wider text-muted-foreground uppercase">
                      Run Result
                    </div>
                    {runQuery.isLoading && (
                      <div className="px-0.5 py-1 text-[11.5px] text-muted-foreground">
                        Loading run…
                      </div>
                    )}
                    {runQuery.isError && !runQuery.isLoading && (
                      <div className="evidence-error rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                        Failed to load the linked run.
                      </div>
                    )}
                    {linkedRun && (
                      <>
                        <div className="run-meta flex flex-wrap items-center gap-2">
                          <span className="pill">{linkedRun.status}</span>
                          <span className="cell-mono text-[11.5px] text-muted-foreground">
                            Iter {linkedRun.iterationCount}
                          </span>
                          <span className="cell-mono text-[11.5px] text-muted-foreground">
                            {tokenUsageText(linkedRun.totalTokensUsed)}
                          </span>
                          <span className="cell-mono text-[11.5px] text-muted-foreground">
                            {linkedRun.completedAt
                              ? formatTimestamp(linkedRun.completedAt)
                              : 'not finished'}
                          </span>
                        </div>
                        {linkedRun.errorMessage && (
                          <div className="evidence-error mt-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-xs">
                            <RunErrorNotice
                              message={linkedRun.errorMessage}
                              surface={linkedRun.errorSurface}
                              code={linkedRun.errorCode}
                            />
                          </div>
                        )}
                        {linkedRun.finalOutput && (
                          <div className="artifact-result rounded-lg border border-success/20 bg-success/10 p-2.5 text-xs">
                            <MarkdownViewer content={linkedRun.finalOutput} />
                          </div>
                        )}
                      </>
                    )}
                  </CardContent>
                </Card>
              )}

              {transitionMutation.error && (
                <ErrorNotice
                  className="evidence-error"
                  presented={presentError(transitionMutation.error, 'The transition was refused.')}
                />
              )}

              {/* Result cards are read-only: a no-ask REVIEW card exposes no
                  mutation from the drawer (footer decisions are gated too).
                  Sending a result back for rework is a board action — drag or
                  the REVIEW column's batch rework — so hiding the drawer's
                  transition row leaves no dead end. Decision cards keep it. */}
              {validTransitions.length > 1 && !resultCard && (
                <>
                  <div className="section-h text-[11px] tracking-wider text-muted-foreground uppercase">
                    Transition To
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {validTransitions
                      .filter((s) => s !== 'DONE' && s !== 'CANCELLED')
                      .map((s) => (
                        <Button
                          key={s}
                          variant="outline"
                          size="sm"
                          className="btn"
                          disabled={transitionMutation.isPending}
                          onClick={() => handleTransition(s)}
                        >
                          → {STATUS_LABEL[s]}
                        </Button>
                      ))}
                  </div>
                </>
              )}
            </>
          )}
        </div>

        <footer
          className="flex gap-2 border-t border-border bg-muted/20 px-4 py-3.5"
          data-slot="sheet-footer"
        >
          {/* A REVIEW result card (no open ask) renders no decision controls;
              Close stays so the operator can always leave the drawer. */}
          {!resultCard && (
            <>
              <Button
                variant="default"
                className="btn primary flex-1"
                title={item?.pendingAskCount
                  ? `Decide the ${item.pendingAskCount} pending ask${item.pendingAskCount === 1 ? '' : 's'} first`
                  : undefined}
                disabled={
                  !item
                  || transitionMutation.isPending
                  || !validTransitions.includes('DONE')
                  // Bulk Done is refused while asks are pending (the linked run is still
                  // alive): the asks above are what the operator has to settle first.
                  || !!item.pendingAskCount
                }
                onClick={handleApprove}
              >
                Approve
              </Button>
              <Button
                variant="destructive"
                className="btn danger flex-1"
                disabled={!item || transitionMutation.isPending || !validTransitions.includes('CANCELLED')}
                onClick={() => setConfirmingReject(true)}
              >
                Reject
              </Button>
            </>
          )}
          <Button variant="outline" className="btn flex-1" onClick={closeTaskDrawer}>
            Close
          </Button>
        </footer>
      </aside>

      <ConfirmDialog
        open={open && pendingFullMode}
        danger
        title="Use Full approval mode for this card?"
        message="The run dispatched from this card will take every tool action without asking, including destructive and host-file operations. Only clarification, question and review checkpoints will still stop for you."
        onConfirm={() => {
          setPendingFullMode(false);
          handleApprovalModeChange('FULL');
        }}
        onCancel={() => setPendingFullMode(false)}
      />

      {/* Shared destructive-action confirmation (Task 10). Rendered outside the
          transformed drawer so the fixed overlay covers the viewport. */}
      <ConfirmDialog
        open={open && confirmingReject}
        title="Reject task — confirmation required"
        message={
          <>
            This rejects {item ? `“${item.title}”` : 'this task'} and cancels the work in progress on
            it. It leaves the board as cancelled; only the housekeeping sweep removes it.
          </>
        }
        danger
        onConfirm={confirmReject}
        onCancel={() => setConfirmingReject(false)}
      />
    </>
  );
}

export default TaskDrawer;
