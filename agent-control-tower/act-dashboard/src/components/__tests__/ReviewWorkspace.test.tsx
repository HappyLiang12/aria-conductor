import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ReviewWorkspace } from '../ReviewWorkspace';
import { DrawerProvider, useDrawerContext } from '../DrawerContext';
import type { Approval, KanbanItem, Run } from '../../types';

vi.mock('../../api/kanban', () => ({
  getKanbanItem: vi.fn(),
  transitionKanbanItem: vi.fn(),
}));
vi.mock('../../api/approvals', () => ({
  listAsksByKanbanItem: vi.fn(),
  answerAsk: vi.fn(),
  approveApproval: vi.fn(),
  rejectApproval: vi.fn(),
}));
vi.mock('../../api/runs', () => ({
  getRun: vi.fn(),
}));

import { getKanbanItem } from '../../api/kanban';
import { listAsksByKanbanItem } from '../../api/approvals';
import { getRun } from '../../api/runs';

const mockedGetKanbanItem = vi.mocked(getKanbanItem);
const mockedListAsks = vi.mocked(listAsksByKanbanItem);
const mockedGetRun = vi.mocked(getRun);

function mkItem(over: Partial<KanbanItem> = {}): KanbanItem {
  return {
    id: 'task-1',
    title: 'Spec task',
    description: 'Write the spec',
    status: 'REVIEW',
    priority: 'MEDIUM',
    assignee: null,
    labels: null,
    linkedRunId: null,
    linkedAgentId: null,
    createdAt: '2026-09-08T00:00:00Z',
    updatedAt: '2026-09-08T00:00:00Z',
    ...over,
  };
}

function mkAsk(over: Partial<Approval> = {}): Approval {
  return {
    id: 'a1',
    runId: 'run-1',
    toolCallId: null,
    status: 'PENDING',
    reason: '',
    requestedAt: '2026-09-08T00:00:00Z',
    decidedAt: null,
    expiresAt: '2026-09-08T01:00:00Z',
    kanbanItemId: 'task-1',
    ...over,
  };
}

function mkRun(over: Partial<Run> = {}): Run {
  return {
    id: 'run-7',
    agentId: 'a-1',
    status: 'COMPLETED',
    promptSeed: 'Deliver the spec',
    maxIterations: 15,
    totalTokensUsed: 1234,
    iterationCount: 4,
    errorMessage: null,
    finalOutput: 'Delivered the spec deliverable',
    createdAt: '2026-09-08T00:00:00Z',
    completedAt: '2026-09-08T00:10:00Z',
    ...over,
  };
}

/** Mirrors OverviewPage's gating: the workspace mounts only while a target is set. */
function Harness() {
  const { state, openReviewMode } = useDrawerContext();
  return (
    <div>
      {state.reviewTargetId && <ReviewWorkspace itemId={state.reviewTargetId} />}
      <span data-testid="review-target">{state.reviewTargetId ?? ''}</span>
      <span data-testid="task-open">{String(state.taskDrawer.open)}</span>
      <span data-testid="task-item">{state.taskDrawer.itemId ?? ''}</span>
      <button data-testid="open-review" onClick={() => openReviewMode('task-1')} />
    </div>
  );
}

function renderWorkspace(seedItems?: KanbanItem[]) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  if (seedItems) qc.setQueryData(['kanban-items'], seedItems);
  const utils = render(
    <MemoryRouter>
      <QueryClientProvider client={qc}>
        <DrawerProvider>
          <Harness />
        </DrawerProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return { ...utils, qc };
}

async function openReview() {
  const user = userEvent.setup();
  await user.click(screen.getByTestId('open-review'));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedGetKanbanItem.mockResolvedValue(mkItem());
  mockedListAsks.mockResolvedValue([]);
  mockedGetRun.mockResolvedValue(mkRun());
});

describe('ReviewWorkspace (in-place expand, spec 10.3)', () => {
  it('renders the markdown spec pane and the decision rail with asks', async () => {
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'a1', askType: 'REVIEW_REQUEST', content: 'run completed - review the output' }),
    ]);
    const { container } = renderWorkspace();
    await openReview();

    const ws = await screen.findByTestId('review-workspace');
    expect(ws).not.toBeNull();
    // Header carries the card identity without printing its technical id.
    expect(screen.getByText('TASK')).toBeInTheDocument();
    expect(screen.queryByText(/TASK-1/)).not.toBeInTheDocument();
    expect(screen.getByText('Spec task')).toBeInTheDocument();
    expect(screen.getByText(/NEEDS YOUR DECISION/)).toBeInTheDocument();
    // Decision card: the rail keeps the decision controls.
    const rail = container.querySelector('.rf-decisions') as HTMLElement;
    expect(within(rail).getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(within(rail).getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(within(rail).getByRole('button', { name: /request changes/i })).toBeInTheDocument();
    // The spec pane shows the first pending ask's content over the description.
    const spec = container.querySelector('.rf-spec .spec-review-markdown') as HTMLElement;
    expect(spec.textContent).toContain('run completed');
  });

  it('spec rail shows the linked run status and output (D4)', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7' }));
    mockedGetRun.mockResolvedValue(mkRun({ finalOutput: 'Reviewed deliverable output' }));
    renderWorkspace();
    await openReview();
    await screen.findByText('Spec task');

    const runSection = document.querySelector('.run-result') as HTMLElement;
    expect(runSection).not.toBeNull();
    // Scoped to the run section: the rail's result view also renders a COMPLETED
    // outcome chip alongside the raw status pill.
    expect(await within(runSection).findByText('COMPLETED')).toBeInTheDocument();
    expect(mockedGetRun).toHaveBeenCalledWith('run-7');
    const output = document.querySelector('.run-result .spec-review-markdown') as HTMLElement;
    expect(output).not.toBeNull();
    expect(output.textContent).toContain('Reviewed deliverable output');
  });

  it('spec rail has no run section when the card has no linked run (D4)', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: null }));
    renderWorkspace();
    await openReview();
    await screen.findByText('Spec task');

    expect(document.querySelector('.run-result')).toBeNull();
    expect(mockedGetRun).not.toHaveBeenCalled();
  });

  it('header nav opens the linked agent live activity stream (D7)', async () => {
    const user = userEvent.setup();
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedAgentId: 'a-9' }));
    const received: Array<Record<string, unknown>> = [];
    const listener = (e: Event) => received.push((e as CustomEvent).detail);
    window.addEventListener('act:open-agent-drawer', listener);
    try {
      renderWorkspace();
      await openReview();
      await screen.findByText('Spec task');

      await user.click(screen.getByLabelText('Open live activity'));

      expect(received).toHaveLength(1);
      expect(received[0]).toEqual({ agentId: 'a-9' });
    } finally {
      window.removeEventListener('act:open-agent-drawer', listener);
    }
  });

  it('header nav hides the live activity entry without a linked agent (D7)', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedAgentId: null }));
    renderWorkspace();
    await openReview();
    await screen.findByText('Spec task');

    expect(screen.queryByLabelText('Open live activity')).not.toBeInTheDocument();
  });

  it('shows a read-only result rail when the card has no asks (no decision controls)', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ runOutcome: 'COMPLETED' }));
    mockedListAsks.mockResolvedValue([]);
    renderWorkspace();
    await openReview();

    expect(await screen.findByText(/Run completed/)).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Result summary' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Decision panel' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deny' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /request changes/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/NEEDS YOUR DECISION/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No pending asks/)).not.toBeInTheDocument();
  });

  it('renders the repair action from the linked run surface, not the message text', async () => {
    // No legacy text matcher matches this wording; only errorSurface can.
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7' }));
    mockedGetRun.mockResolvedValue(mkRun({
      status: 'FAILED',
      finalOutput: null,
      errorMessage: 'The operator credential for this core is missing.',
      errorSurface: 'LLM_PROVIDERS',
      errorCode: 'RUNTIME_CREDENTIAL_NOT_CONFIGURED',
    }));
    renderWorkspace();
    await openReview();
    await screen.findByText('Spec task');

    expect(await screen.findByText('The operator credential for this core is missing.'))
      .toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Configure → LLM Providers' }))
      .toBeInTheDocument();
  });

  it('renders the outcome chip from the fetched linked run when the payload has no runOutcome (Task 7)', async () => {
    // GET /kanban/items/{id} is not enriched (listing-only, T1): the rail derives
    // the chip from the run it already fetches instead of claiming nothing.
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7' }));
    mockedGetRun.mockResolvedValue(mkRun({ status: 'FAILED', finalOutput: null, errorMessage: 'boom' }));
    renderWorkspace();
    await openReview();
    await screen.findByText('Spec task');

    // Scoped to the decision rail: the spec pane's run section also renders the
    // raw FAILED status pill.
    const rail = document.querySelector('.rf-decisions') as HTMLElement;
    expect(rail).not.toBeNull();
    expect(await within(rail).findByText('FAILED')).toHaveClass('pill', 'risk');
    expect(within(rail).getByText('Run failed — rework or accept')).toBeInTheDocument();
  });

  it('Collapse returns to the drawer on the same card', async () => {
    const user = userEvent.setup();
    renderWorkspace();
    await openReview();
    await screen.findByTestId('review-workspace');
    expect(screen.getByTestId('task-open').textContent).toBe('false');

    await user.click(screen.getByRole('button', { name: /collapse/i }));
    expect(screen.getByTestId('review-target').textContent).toBe('');
    expect(screen.getByTestId('task-open').textContent).toBe('true');
    expect(screen.getByTestId('task-item').textContent).toBe('task-1');
    expect(screen.queryByTestId('review-workspace')).toBeNull();
  });

  it('does not render a decision or result rail while the asks query is in flight', async () => {
    // Mirrors the drawer's guard: until the asks query succeeds, the empty
    // pendingAsks array is NOT evidence that the card has no asks — the rail
    // must stay empty rather than flash the result view during load.
    let resolveAsks!: (asks: Approval[]) => void;
    mockedGetKanbanItem.mockResolvedValue(mkItem({ pendingAskCount: 1, runOutcome: 'COMPLETED' }));
    mockedListAsks.mockImplementation(
      () => new Promise<Approval[]>((res) => { resolveAsks = res; }),
    );
    renderWorkspace();
    await openReview();
    // Wait past the loading shell: the item is rendered, asks still pending.
    await screen.findByText('Spec task');
    expect(screen.queryByText(/Run completed/)).not.toBeInTheDocument();
    expect(screen.queryByText(/NEEDS YOUR DECISION/)).not.toBeInTheDocument();

    // Asks resolve with a decision: NOW the decision panel may appear.
    await act(async () => {
      resolveAsks([mkAsk({ id: 'a1', askType: 'APPROVAL', content: 'ship it' })]);
    });
    expect(await screen.findByText(/NEEDS YOUR DECISION/)).toBeInTheDocument();
  });

  it('renders an error shell with a Collapse button when the item query fails', async () => {
    const user = userEvent.setup();
    mockedGetKanbanItem.mockRejectedValue(new Error('404'));
    renderWorkspace();
    await openReview();

    // A dead-end spinner is not acceptable: the operator needs the message
    // AND a way back to the board/drawer.
    expect(
      await screen.findByText('Failed to load task. It may have been deleted.'),
    ).toBeInTheDocument();
    const collapse = screen.getByRole('button', { name: /collapse/i });
    expect(collapse).toBeInTheDocument();

    await user.click(collapse);
    expect(screen.getByTestId('review-target').textContent).toBe('');
    expect(screen.getByTestId('task-open').textContent).toBe('true');
    expect(screen.queryByTestId('review-workspace')).toBeNull();
  });

  it('Escape collapses the workspace and reopens the drawer on the same card', async () => {
    renderWorkspace();
    await openReview();
    await screen.findByText('Spec task');

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    await waitFor(() => expect(screen.getByTestId('review-target').textContent).toBe(''));
    expect(screen.getByTestId('task-open').textContent).toBe('true');
    expect(screen.getByTestId('task-item').textContent).toBe('task-1');
    expect(screen.queryByTestId('review-workspace')).toBeNull();
  });

  it('Escape while typing in a workspace textarea does not discard the draft', async () => {
    const user = userEvent.setup();
    // An open ask renders the decision panel (a result card has no editable
    // field); its feedback box is the draft Escape must not discard.
    mockedGetKanbanItem.mockResolvedValue(mkItem({ pendingAskCount: 1 }));
    mockedListAsks.mockResolvedValue([mkAsk({ id: 'a1', askType: 'APPROVAL', content: 'ship it' })]);
    renderWorkspace();
    await openReview();
    await screen.findByText('Spec task');
    const feedback = await screen.findByLabelText('Request-changes feedback');
    await user.type(feedback, 'keep my draft');

    // Escape pressed while the draft textarea has focus: the event target is
    // the textarea, and both the workspace and the draft must survive.
    await act(async () => {
      feedback.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(screen.getByTestId('review-target').textContent).toBe('task-1');
    expect(screen.getByTestId('review-workspace')).not.toBeNull();
    expect((feedback as HTMLTextAreaElement).value).toBe('keep my draft');

    // Escape from the body (target = window) still collapses to the drawer.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    await waitFor(() => expect(screen.getByTestId('review-target').textContent).toBe(''));
    expect(screen.queryByTestId('review-workspace')).toBeNull();
  });

  it('focuses the card heading when the workspace opens (keyboard entry point)', async () => {
    renderWorkspace();
    await openReview();
    const heading = await screen.findByRole('heading', { name: 'Spec task' });
    await waitFor(() => expect(heading).toHaveFocus());
  });

  it('delivers the heading focus in the opening commit and never steals it back', async () => {
    // Hosted CI failed the draft test above because the focus was deferred to a
    // requestAnimationFrame: on a slow runner the frame landed after user-event
    // had focused the feedback textarea, so keystrokes went to the heading and
    // the draft stayed empty. Hold every frame callback unrun: focus must be in
    // place without any frame, and flushing a late frame must not steal a caret
    // that is already in the draft.
    const frames: FrameRequestCallback[] = [];
    const rafSpy = vi
      .spyOn(window, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        frames.push(cb);
        return frames.length;
      });
    try {
      // An open ask keeps an editable decision draft in the rail.
      mockedGetKanbanItem.mockResolvedValue(mkItem({ pendingAskCount: 1 }));
      mockedListAsks.mockResolvedValue([mkAsk({ id: 'a1', askType: 'APPROVAL', content: 'ship it' })]);
      renderWorkspace();
      await openReview();
      const heading = await screen.findByRole('heading', { name: 'Spec task' });
      expect(heading).toHaveFocus();

      const feedback = await screen.findByLabelText('Request-changes feedback');
      feedback.focus();
      frames.splice(0).forEach((cb) => cb(0));
      expect(feedback).toHaveFocus();
    } finally {
      rafSpy.mockRestore();
    }
  });

  it('restores the opener when the workspace collapses (Task 7)', async () => {
    const user = userEvent.setup();
    renderWorkspace();
    const trigger = screen.getByTestId('open-review');
    trigger.focus();
    await user.click(trigger);
    await screen.findByText('Spec task');

    await user.click(screen.getByRole('button', { name: /collapse/i }));

    // The Expand control lives in the drawer, which stays mounted in the app;
    // here the harness's trigger stands in for it.
    expect(trigger).toHaveFocus();
  });

  it('auto-exits when the card leaves REVIEW (refetch returns a non-REVIEW status)', async () => {
    mockedGetKanbanItem
      .mockResolvedValueOnce(mkItem())
      .mockResolvedValue(mkItem({ status: 'DONE' }));
    const { qc } = renderWorkspace();
    await openReview();
    // Wait for the item itself to load (the loading shell shares the testid).
    await screen.findByText('Spec task');
    expect(screen.getByTestId('review-target').textContent).toBe('task-1');

    // The post-decision invalidation refetches the item: it now reads DONE and
    // the workspace must leave review mode on its own. The cache update lands
    // via a passive effect, so wait for the state change.
    await act(async () => {
      await qc.refetchQueries({ queryKey: ['kanban'] });
    });
    await waitFor(() => expect(screen.getByTestId('review-target').textContent).toBe(''));
    expect(screen.queryByTestId('review-workspace')).toBeNull();
  });

  it('next navigates to the following REVIEW sibling in place (drawer stays collapsed)', async () => {
    const user = userEvent.setup();
    mockedGetKanbanItem.mockImplementation(async (id: string) =>
      id === 'task-2' ? mkItem({ id: 'task-2', title: 'Second review' }) : mkItem(),
    );
    renderWorkspace([
      mkItem(),
      mkItem({ id: 'task-2', title: 'Second review' }),
      mkItem({ id: 'task-3', status: 'TODO' }),
    ]);
    await openReview();
    await screen.findByText('Spec task');

    // task-1 is the first REVIEW sibling: prev disabled, next targets task-2.
    expect(screen.getByRole('button', { name: /prev/i })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: /next/i }));

    await waitFor(() => expect(mockedGetKanbanItem).toHaveBeenCalledWith('task-2'));
    expect(await screen.findByText('Second review')).toBeInTheDocument();
    // Still inside the workspace: the target moved, the drawer stays collapsed.
    expect(screen.getByTestId('review-target').textContent).toBe('task-2');
    expect(screen.getByTestId('task-open').textContent).toBe('false');
  });

  it('prev navigates back to the preceding REVIEW sibling', async () => {
    const user = userEvent.setup();
    mockedGetKanbanItem.mockImplementation(async (id: string) =>
      id === 'task-2' ? mkItem({ id: 'task-2', title: 'Second review' }) : mkItem(),
    );
    renderWorkspace([
      mkItem(),
      mkItem({ id: 'task-2', title: 'Second review' }),
    ]);
    await openReview();
    await screen.findByText('Spec task');
    await user.click(screen.getByRole('button', { name: /next/i }));
    expect(await screen.findByText('Second review')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /next/i })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: /prev/i }));
    expect(await screen.findByText('Spec task')).toBeInTheDocument();
    expect(screen.getByTestId('review-target').textContent).toBe('task-1');
    expect(screen.getByTestId('task-open').textContent).toBe('false');
  });
});

// ---------------------------------------------------------------------------
// F9 (SDD hardening): the workspace's run rail must not paint an unreported
// usage as zero tokens.
// ---------------------------------------------------------------------------

describe('ReviewWorkspace linked run usage (F9)', () => {
  it('renders "usage not reported" when the run carries no token count', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7' }));
    mockedGetRun.mockResolvedValue(mkRun({ totalTokensUsed: null }));
    renderWorkspace();
    await openReview();

    const runSection = (await screen.findByText('Run Result')).closest('.run-result') as HTMLElement;
    expect(await within(runSection).findByText('usage not reported')).toBeInTheDocument();
    expect(within(runSection).queryByText(/^0 tokens$/)).not.toBeInTheDocument();
  });

  it('still shows a reported zero as a real count', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7' }));
    mockedGetRun.mockResolvedValue(mkRun({ totalTokensUsed: 0 }));
    renderWorkspace();
    await openReview();

    const runSection = (await screen.findByText('Run Result')).closest('.run-result') as HTMLElement;
    expect(await within(runSection).findByText('0 tokens')).toBeInTheDocument();
    expect(within(runSection).queryByText('usage not reported')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// F24 (SDD hardening): the workspace's meta pill badges REVIEW only while an
// ask is open.
// ---------------------------------------------------------------------------

describe('ReviewWorkspace REVIEW badge vs open asks (F24)', () => {
  it('does not badge REVIEW as an ask for a finished card and never claims a sign-off step', async () => {
    mockedGetKanbanItem.mockResolvedValue(
      mkItem({ status: 'REVIEW', pendingAskCount: 0, runOutcome: 'COMPLETED' }),
    );
    renderWorkspace();
    await openReview();

    // D3: manual sign-off is gone — the card reads plainly as Review.
    expect(await screen.findByText('REVIEW')).toBeInTheDocument();
    expect(screen.queryByText('Awaiting sign-off')).not.toBeInTheDocument();
    // The run outcome still describes the card, without any decision control.
    expect(await screen.findByText('Run completed — result')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deny' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /request changes/i })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Task 07 (C migration): the readable review body, the correct record per task
// and keyboard ownership. Geometry is asserted as emitted class names; painted
// values are a browser/coordinator gate.
// ---------------------------------------------------------------------------

describe('ReviewWorkspace C reading scale (Task 07)', () => {
  it('renders the card title at 18/26 and the panes at the C body scale', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7' }));
    renderWorkspace();
    await openReview();

    const heading = await screen.findByRole('heading', { name: 'Spec task' });
    expect(heading).toHaveClass('text-[18px]', 'leading-[26px]');
    expect(heading).not.toHaveClass('truncate');

    const spec = document.querySelector('.rf-spec') as HTMLElement;
    expect(spec).toHaveClass('p-4', 'rounded-md');

    const meta = document.querySelector('.rf-meta') as HTMLElement;
    expect(meta).toHaveClass('text-xs', 'leading-[18px]');

    const reader = document.querySelector('.rf-spec .spec-review-markdown') as HTMLElement;
    expect(reader).toHaveClass('text-sm', 'leading-[22px]');

    // Every header/decision control is a native button so the 44px touch rule
    // (button/[role=button]) can reach it.
    const workspace = screen.getByTestId('review-workspace');
    const native = workspace.querySelectorAll('button');
    const anyRole = workspace.querySelectorAll('button, [role="button"]');
    expect(native.length).toBeGreaterThan(0);
    expect(anyRole).toHaveLength(native.length);
  });

  it('wraps a long card title instead of truncating it', async () => {
    const longTitle =
      'Reconcile the quarterly partner export for every archived region before the audit closes';
    mockedGetKanbanItem.mockResolvedValue(mkItem({ title: longTitle }));
    renderWorkspace();
    await openReview();

    const heading = await screen.findByRole('heading', { name: longTitle });
    expect(heading).toHaveClass('line-clamp-2', 'break-words');
    expect(heading.textContent).toBe(longTitle);
  });
});

describe('ReviewWorkspace different-task evidence (Task 07)', () => {
  it('shows the next card’s own description and run output, never the previous card’s', async () => {
    const user = userEvent.setup();
    mockedGetKanbanItem.mockImplementation(async (id: string) =>
      id === 'task-2'
        ? mkItem({
            id: 'task-2',
            title: 'Second review',
            description: 'Second description',
            linkedRunId: 'run-8',
          })
        : mkItem({ linkedRunId: 'run-7' }),
    );
    mockedGetRun.mockImplementation(async (id: string) =>
      id === 'run-8'
        ? mkRun({ id: 'run-8', finalOutput: 'Second run output' })
        : mkRun({ id: 'run-7', finalOutput: 'First run output' }),
    );
    renderWorkspace([mkItem(), mkItem({ id: 'task-2', title: 'Second review' })]);
    await openReview();
    await screen.findByText('Spec task');
    expect(await screen.findByText('First run output')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /next/i }));

    expect(await screen.findByText('Second review')).toBeInTheDocument();
    expect(await screen.findByText('Second description')).toBeInTheDocument();
    expect(await screen.findByText('Second run output')).toBeInTheDocument();
    expect(mockedGetRun).toHaveBeenLastCalledWith('run-8');
    // No leak of the first record's evidence or its decision rail.
    expect(screen.queryByText('First run output')).not.toBeInTheDocument();
    expect(screen.queryByText('Write the spec')).not.toBeInTheDocument();
    expect(screen.getByTestId('task-open').textContent).toBe('false');
  });

  it('moves focus to the next card’s heading while the drawer stays collapsed', async () => {
    const user = userEvent.setup();
    mockedGetKanbanItem.mockImplementation(async (id: string) =>
      id === 'task-2' ? mkItem({ id: 'task-2', title: 'Second review' }) : mkItem(),
    );
    renderWorkspace([mkItem(), mkItem({ id: 'task-2', title: 'Second review' })]);
    await openReview();
    await screen.findByText('Spec task');

    await user.click(screen.getByRole('button', { name: /next/i }));

    const heading = await screen.findByRole('heading', { name: 'Second review' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByTestId('task-open').textContent).toBe('false');
  });
});

describe('ReviewWorkspace draft-safe Escape (Task 07)', () => {
  it('Escape while answering a clarification keeps the workspace and the draft', async () => {
    const user = userEvent.setup();
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'c1', askType: 'QUESTION', content: 'Which database?', source: 'CLARIFICATION' }),
    ]);
    renderWorkspace();
    await openReview();
    await screen.findByText('Spec task');

    const answer = await screen.findByLabelText('Answer: Which database?');
    await user.type(answer, 'postgres');
    act(() => {
      answer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    expect(screen.getByTestId('review-target').textContent).toBe('task-1');
    expect(screen.getByTestId('review-workspace')).not.toBeNull();
    expect((answer as HTMLTextAreaElement).value).toBe('postgres');
  });
});
