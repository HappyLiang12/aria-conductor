import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { TaskDrawer } from '../TaskDrawer';
import { DrawerProvider, TASK_DRAWER_EVENT, useDrawerContext } from '../DrawerContext';
import { formatTimestamp } from '../../utils/formatTime';
import type { Approval, KanbanItem, Run } from '../../types';

vi.mock('../../api/kanban', () => ({
  getKanbanItem: vi.fn(),
  transitionKanbanItem: vi.fn(),
}));
vi.mock('../../api/approvals', () => ({
  listAsksByKanbanItem: vi.fn(),
  listAsksByRun: vi.fn(),
  answerAsk: vi.fn(),
  approveApproval: vi.fn(),
  rejectApproval: vi.fn(),
}));
vi.mock('../../api/runs', () => ({
  getRun: vi.fn(),
}));

import { getKanbanItem, transitionKanbanItem } from '../../api/kanban';
import {
  listAsksByKanbanItem,
  listAsksByRun,
  answerAsk,
  approveApproval,
  rejectApproval,
} from '../../api/approvals';
import { getRun } from '../../api/runs';

const mockedGetKanbanItem = vi.mocked(getKanbanItem);
const mockedTransition = vi.mocked(transitionKanbanItem);
const mockedListAsks = vi.mocked(listAsksByKanbanItem);
const mockedListRunAsks = vi.mocked(listAsksByRun);
const mockedAnswerAsk = vi.mocked(answerAsk);
const mockedApproveApproval = vi.mocked(approveApproval);
const mockedRejectApproval = vi.mocked(rejectApproval);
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

function renderDrawer(opts: { pathname?: string } = {}) {
  const { pathname = '/' } = opts;
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const utils = render(
    <QueryClientProvider client={qc}>
      <DrawerProvider>
        {/* TaskDrawer mounts inside the app Router via Layout and reads the
            route for the overview-only Expand affordance (spec 10.3). */}
        <MemoryRouter initialEntries={[pathname]}>
          <TaskDrawer />
          <StateProbe />
        </MemoryRouter>
      </DrawerProvider>
    </QueryClientProvider>,
  );
  return { ...utils, qc };
}

/** Exposes DrawerContext state so tests can assert the in-place review target. */
function StateProbe() {
  const { state } = useDrawerContext();
  return (
    <div>
      <span data-testid="task-open">{String(state.taskDrawer.open)}</span>
      <span data-testid="review-target">{state.reviewTargetId ?? ''}</span>
    </div>
  );
}

/** The canonical open path: DrawerContext listens for the window event. */
function openTaskDrawerEvent(itemId = 'task-1') {
  act(() => {
    window.dispatchEvent(new CustomEvent(TASK_DRAWER_EVENT, { detail: { itemId } }));
  });
}

function decisionZone(): HTMLElement {
  return document.querySelector('.decision-zone') as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedGetKanbanItem.mockResolvedValue(mkItem());
  mockedTransition.mockImplementation(
    async (id, req) => ({ ...mkItem({ id }), ...req }),
  );
  mockedListAsks.mockResolvedValue([]);
  mockedListRunAsks.mockResolvedValue([]);
  mockedAnswerAsk.mockResolvedValue(mkAsk());
  mockedApproveApproval.mockResolvedValue({ approvalId: 'a1', approved: true, status: 'processed' });
  mockedRejectApproval.mockResolvedValue({ approvalId: 'a1', approved: false, status: 'processed' });
  mockedGetRun.mockResolvedValue(mkRun());
});

// Defect D4: a card that carries a linked run must surface that run's work
// output (status, effort, tokens, completion time, final output / error) in the
// drawer instead of an inert truncated id under Artifacts.
describe('TaskDrawer linked run result (D4)', () => {
  it('render_taskDrawer_showsLinkedRunResult', async () => {
    const completedAt = '2026-09-08T00:10:00Z';
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7' }));
    mockedGetRun.mockResolvedValue(
      mkRun({ finalOutput: 'Delivered the spec deliverable', completedAt }),
    );
    renderDrawer();
    openTaskDrawerEvent();

    expect(await screen.findByText('Run Result')).toBeInTheDocument();
    const runSection = document.querySelector('.run-result') as HTMLElement;
    expect(runSection).not.toBeNull();
    // The run query resolves asynchronously: wait for the status pill, scoped to
    // the run section — the result view also renders a COMPLETED outcome chip.
    expect(await within(runSection).findByText('COMPLETED')).toBeInTheDocument();
    expect(mockedGetRun).toHaveBeenCalledWith('run-7');
    // Status pill + effort counters + completion time, scoped to the run
    // section so the drawer's own "Updated <date>" line cannot satisfy them.
    expect(within(runSection).getByText('COMPLETED')).toBeInTheDocument();
    expect(within(runSection).getByText(/iter 4/i)).toBeInTheDocument();
    expect(within(runSection).getByText(/1,?234/)).toBeInTheDocument();
    // Completion time must be rendered through the canonical formatter. Asserting
    // the formatted value (not a year regex) keeps this date-independent: the
    // formatter emits a bare HH:mm when the fixture falls on "today", so any
    // literal like /2026/ would fail on that one calendar day. The format itself
    // is covered by utils/__tests__/formatTime.test.ts; this pins the wiring.
    expect(within(runSection).getByText(formatTimestamp(completedAt))).toBeInTheDocument();
    // Meta fields are separated by a middle dot, never run together.
    expect(runSection.querySelector('.run-result')?.textContent ?? runSection.textContent)
      .toContain('COMPLETED · Iter 4');
    // The run output is rendered through MarkdownViewer, not as raw text.
    const output = runSection.querySelector('.spec-review-markdown') as HTMLElement;
    expect(output).not.toBeNull();
    expect(output.textContent).toContain('Delivered the spec deliverable');
    // The existing Artifacts entry stays, now named by the run's outcome with
    // the id behind a Copy reference action.
    expect(screen.getByText(/Run ·/)).toBeInTheDocument();
    expect(screen.queryByText(/run-7/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy reference for run/i })).toBeInTheDocument();
  });

  it('render_taskDrawer_showsLinkedRunError', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7' }));
    mockedGetRun.mockResolvedValue(
      mkRun({ status: 'FAILED', finalOutput: null, errorMessage: 'tool call blew up' }),
    );
    renderDrawer();
    openTaskDrawerEvent();

    expect(await screen.findByText('tool call blew up')).toBeInTheDocument();
  });

  it('render_taskDrawer_usesTheServedSurfaceForTheRepairAction', async () => {
    // The wording avoids every legacy text matcher: only the persisted surface
    // can produce the Configure action here.
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7' }));
    mockedGetRun.mockResolvedValue(
      mkRun({
        status: 'FAILED',
        finalOutput: null,
        errorMessage: 'The operator credential for this core is missing.',
        errorSurface: 'LLM_PROVIDERS',
        errorCode: 'RUNTIME_CREDENTIAL_NOT_CONFIGURED',
      }),
    );
    renderDrawer();
    openTaskDrawerEvent();

    expect(await screen.findByText('The operator credential for this core is missing.'))
      .toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Configure → LLM Providers' }))
      .toBeInTheDocument();
  });

  it('render_taskDrawer_withoutRunId_doesNotFetchRun', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: null }));
    renderDrawer();
    openTaskDrawerEvent();

    await screen.findByText('Spec task');
    expect(mockedGetRun).not.toHaveBeenCalled();
    expect(screen.queryByText('Run Result')).not.toBeInTheDocument();
  });
});

// Defect D7: the card detail must offer an entry point into the agent's Live
// Activity Stream (DrawerContext listens for the window event).
describe('TaskDrawer live activity entry (D7)', () => {
  it('dispatch_taskDrawer_openAgentDrawer', async () => {
    const user = userEvent.setup();
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedAgentId: 'a-9' }));
    const received: Array<Record<string, unknown>> = [];
    const listener = (e: Event) => received.push((e as CustomEvent).detail);
    window.addEventListener('act:open-agent-drawer', listener);
    try {
      renderDrawer();
      openTaskDrawerEvent();
      await screen.findByText('Spec task');

      await user.click(screen.getByLabelText('Open live activity'));

      // DrawerContext reads detail.agentId — the event must carry the linked agent.
      expect(received).toHaveLength(1);
      expect(received[0]).toEqual({ agentId: 'a-9' });
    } finally {
      window.removeEventListener('act:open-agent-drawer', listener);
    }
  });

  it('hides the live activity entry when no agent is linked', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedAgentId: null }));
    renderDrawer();
    openTaskDrawerEvent();

    await screen.findByText('Spec task');
    expect(screen.queryByLabelText('Open live activity')).not.toBeInTheDocument();
  });
});

describe('TaskDrawer review decision zone', () => {
  it('shows the decision zone for a REVIEW card with pending asks', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ pendingAskCount: 2 }));
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'a1', askType: 'APPROVAL', content: 'spec v2', contextMd: 'why this matters' }),
      mkAsk({ id: 'a2', askType: 'QUESTION', content: 'UTF-8 or BOM?' }),
    ]);
    renderDrawer();
    openTaskDrawerEvent();

    expect(await screen.findByText(/NEEDS YOUR DECISION/)).toBeInTheDocument();
    expect(screen.getByText(/spec v2/)).toBeInTheDocument();
    expect(screen.getByText(/UTF-8 or BOM\?/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /expand/i })).toBeInTheDocument();
    // Decision drawer: the panel keeps Approve/Deny and Request changes.
    const zone = document.querySelector('.decision-zone') as HTMLElement;
    expect(within(zone).getAllByRole('button', { name: 'Approve' }).length).toBeGreaterThan(0);
    expect(within(zone).getAllByRole('button', { name: 'Deny' }).length).toBeGreaterThan(0);
    expect(within(zone).getByRole('button', { name: /request changes/i })).toBeInTheDocument();
    // A decision card keeps the manual transition row (rework while deciding).
    expect(screen.getByText('Transition To')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /In Progress/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /To Do/ })).toBeInTheDocument();
  });

  it('shows the decision zone on an IN_PROGRESS card when it has pending asks', async () => {
    mockedGetKanbanItem.mockResolvedValue({ ...mkItem(), status: 'IN_PROGRESS', pendingAskCount: 1 });
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'a9', askType: 'APPROVAL', content: 'gate approval mid-run', status: 'PENDING' }),
    ]);
    renderDrawer();
    openTaskDrawerEvent();

    expect(await screen.findByText(/NEEDS YOUR DECISION/)).toBeInTheDocument();
  });

  it('renders the linked run outcome chip on an ask-ful REVIEW card (Task 7)', async () => {
    // Ask-ful REVIEW cards render DecisionPanel instead of the result view:
    // the outcome chip must still be visible or a FAILED run reads as a normal review.
    mockedGetKanbanItem.mockResolvedValue(mkItem({ pendingAskCount: 1, runOutcome: 'FAILED' }));
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'a1', askType: 'REVIEW_REQUEST', content: 'review the deliverable' }),
    ]);
    renderDrawer();
    openTaskDrawerEvent();

    await screen.findByText(/NEEDS YOUR DECISION/);
    expect(screen.getByText('FAILED')).toHaveClass('pill', 'risk');
    expect(screen.queryByText(/Run completed/i)).not.toBeInTheDocument();
  });

  it('derives the chip from the linked run when the item payload has no runOutcome (Task 7)', async () => {
    // GET /kanban/items/{id} is not enriched (the T1 enrichment is listing-only),
    // so the drawer falls back to the run it already fetches.
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7', pendingAskCount: 1 }));
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'a1', askType: 'REVIEW_REQUEST', content: 'review the deliverable' }),
    ]);
    mockedGetRun.mockResolvedValue(mkRun({ status: 'FAILED', finalOutput: null, errorMessage: 'boom' }));
    renderDrawer();
    openTaskDrawerEvent();

    await screen.findByText(/NEEDS YOUR DECISION/);
    // Scoped to the chip row above the panel: the run-result section below also
    // renders the raw FAILED status pill. The row appears once the run lands.
    const chipRow = await waitFor(() => {
      const el = document.querySelector('.drawer .body > .dz-title') as HTMLElement;
      expect(el).not.toBeNull();
      return el;
    });
    expect(within(chipRow).getByText('FAILED')).toHaveClass('pill', 'risk');
  });

  it('shows no decision zone for a non-REVIEW card', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ status: 'TODO' }));
    renderDrawer();
    openTaskDrawerEvent();

    await screen.findByText('Spec task');
    expect(screen.queryByText(/NEEDS YOUR DECISION/)).not.toBeInTheDocument();
    expect(document.querySelector('.decision-zone')).toBeNull();
    expect(screen.queryByRole('button', { name: /expand/i })).not.toBeInTheDocument();
  });

  it('Expand collapses the drawer and sets the in-place review target (spec 10.3)', async () => {
    const user = userEvent.setup();
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'a1', askType: 'APPROVAL', content: 'spec v2' }),
    ]);
    renderDrawer();
    openTaskDrawerEvent();

    await screen.findByText(/NEEDS YOUR DECISION/);
    expect(screen.getByTestId('review-target').textContent).toBe('');

    await user.click(screen.getByRole('button', { name: /expand/i }));
    // The drawer hands over to the in-place ReviewWorkspace: it closes itself
    // and the context records which card is under review.
    expect(screen.getByTestId('task-open').textContent).toBe('false');
    expect(screen.getByTestId('review-target').textContent).toBe('task-1');
  });

  it('Expand affordance renders on the overview route (spec 10.3)', async () => {
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'a1', askType: 'APPROVAL', content: 'spec v2' }),
    ]);
    renderDrawer({ pathname: '/' });
    openTaskDrawerEvent();

    await screen.findByText(/NEEDS YOUR DECISION/);
    expect(screen.getByRole('button', { name: /expand/i })).toBeInTheDocument();
  });

  it('Expand affordance is hidden off the overview route (spec 10.3)', async () => {
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'a1', askType: 'APPROVAL', content: 'spec v2' }),
    ]);
    // The ReviewWorkspace renders in-flow inside the Overview layout only; on
    // any other route Expand would create a stranded workspace, so the
    // affordance must not render there (hidden, not disabled).
    renderDrawer({ pathname: '/runs' });
    openTaskDrawerEvent();

    await screen.findByText(/NEEDS YOUR DECISION/);
    expect(screen.queryByRole('button', { name: /expand/i })).not.toBeInTheDocument();
  });

  it('Approve on an APPROVAL ask calls approveApproval (gate semantics), not answerAsk', async () => {
    const user = userEvent.setup();
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'a1', askType: 'APPROVAL', content: 'ship it' }),
    ]);
    renderDrawer();
    openTaskDrawerEvent();

    const zone = await screen.findByText(/NEEDS YOUR DECISION/);
    const askCard = zone.closest('.decision-zone')!.querySelector('.ask-card') as HTMLElement;
    await user.click(within(askCard).getByRole('button', { name: 'Approve' }));

    await waitFor(() =>
      expect(mockedApproveApproval).toHaveBeenCalledWith('a1', undefined),
    );
    expect(mockedAnswerAsk).not.toHaveBeenCalled();
    expect(mockedRejectApproval).not.toHaveBeenCalled();
  });

  it('keeps the footer approve disabled while the card still has pending asks', async () => {
    // The footer approve is a bulk Done: while asks are pending it would be
    // refused by the linked-run guard and decide nothing, so it is disabled and
    // names the asks the operator has to settle in the decision panel above.
    mockedGetKanbanItem.mockResolvedValue(mkItem({ pendingAskCount: 2 }));
    mockedListAsks.mockResolvedValue([]);
    renderDrawer();
    openTaskDrawerEvent();

    // Wait for the card itself: the footer renders before the query resolves.
    expect(await screen.findByText('Spec task')).toBeInTheDocument();
    const footer = document.querySelector('.drawer footer') as HTMLElement;
    const approve = within(footer).getByRole('button', { name: 'Approve' });
    expect(approve).toBeDisabled();
    expect(approve).toHaveAttribute('title', 'Decide the 2 pending asks first');
  });

  it('Approve on a QUESTION ask answers it with the typed answer', async () => {
    const user = userEvent.setup();
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'a2', askType: 'QUESTION', content: 'UTF-8 or BOM?' }),
    ]);
    renderDrawer();
    openTaskDrawerEvent();

    const zone = await screen.findByText(/NEEDS YOUR DECISION/);
    const askCard = zone.closest('.decision-zone')!.querySelector('.ask-card') as HTMLElement;
    await user.type(within(askCard).getByLabelText('Answer: UTF-8 or BOM?'), 'text');
    await user.click(within(askCard).getByRole('button', { name: 'Approve' }));

    await waitFor(() =>
      expect(mockedAnswerAsk).toHaveBeenCalledWith('a2', { approved: true, answer: 'text' }),
    );
    expect(mockedApproveApproval).not.toHaveBeenCalled();
  });

  it('a late opening-focus frame does not steal focus from the answer field', async () => {
    // The heading focus is deferred to a requestAnimationFrame. On a slow runner
    // that frame landed after the operator had started typing, pulling the caret
    // to the heading so only part of the draft reached the mutation (CI observed
    // "te" for "text" and "fi" for "fix the flaky test"). Capture the frame,
    // type first, then fire it: focus and the draft must survive intact.
    const frames: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    try {
      const user = userEvent.setup();
      mockedListAsks.mockResolvedValue([
        mkAsk({ id: 'a2', askType: 'QUESTION', content: 'UTF-8 or BOM?' }),
      ]);
      renderDrawer();
      openTaskDrawerEvent();

      const zone = await screen.findByText(/NEEDS YOUR DECISION/);
      const askCard = zone.closest('.decision-zone')!.querySelector('.ask-card') as HTMLElement;
      const answer = within(askCard).getByLabelText('Answer: UTF-8 or BOM?') as HTMLTextAreaElement;
      await user.type(answer, 'text');

      expect(frames.length).toBeGreaterThan(0);
      act(() => frames.forEach((cb) => cb(0)));

      expect(answer).toHaveFocus();
      expect(screen.getByRole('heading', { name: 'Spec task' })).not.toHaveFocus();

      await user.type(answer, ' more');
      await user.click(within(askCard).getByRole('button', { name: 'Approve' }));
      await waitFor(() =>
        expect(mockedAnswerAsk).toHaveBeenCalledWith('a2', {
          approved: true,
          answer: 'text more',
        }),
      );
    } finally {
      rafSpy.mockRestore();
    }
  });

  it('Deny on an APPROVAL ask calls rejectApproval', async () => {
    const user = userEvent.setup();
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'a1', askType: 'APPROVAL', content: 'ship it' }),
    ]);
    renderDrawer();
    openTaskDrawerEvent();

    const zone = await screen.findByText(/NEEDS YOUR DECISION/);
    const askCard = zone.closest('.decision-zone')!.querySelector('.ask-card') as HTMLElement;
    await user.click(within(askCard).getByRole('button', { name: 'Deny' }));

    await waitFor(() =>
      expect(mockedRejectApproval).toHaveBeenCalledWith('a1', undefined),
    );
    expect(mockedAnswerAsk).not.toHaveBeenCalled();
  });

  it('Approve all resolves every pending ask by its type', async () => {
    const user = userEvent.setup();
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'a1', askType: 'APPROVAL', content: 'ship it' }),
      mkAsk({ id: 'a2', askType: 'QUESTION', content: 'UTF-8 or BOM?' }),
    ]);
    renderDrawer();
    openTaskDrawerEvent();

    await screen.findByText(/NEEDS YOUR DECISION/);
    await user.click(screen.getByRole('button', { name: /approve all/i }));

    await waitFor(() =>
      expect(mockedApproveApproval).toHaveBeenCalledWith('a1', undefined),
    );
    await waitFor(() =>
      expect(mockedAnswerAsk).toHaveBeenCalledWith(
        'a2',
        expect.objectContaining({ approved: true }),
      ),
    );
    expect(mockedRejectApproval).not.toHaveBeenCalled();
  });

  it('result drawer shows details but no Approve/Deny/Request-changes controls', async () => {
    // A REVIEW card without an open ask is a result: it keeps its run
    // result/details and offers no decision control anywhere in the drawer.
    mockedGetKanbanItem.mockResolvedValue(
      mkItem({ status: 'REVIEW', pendingAskCount: 0, linkedRunId: 'run-7', runOutcome: 'COMPLETED' }),
    );
    mockedListAsks.mockResolvedValue([]);
    renderDrawer();
    openTaskDrawerEvent();

    expect(await screen.findByText('Run Result')).toBeInTheDocument();
    expect(await screen.findByText('Run completed — result')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deny' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /request changes/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Request-changes feedback')).not.toBeInTheDocument();
    // Read-only means no mutation from the drawer, transitions included: a
    // result is reworked/approved from the board (drag or batch), not here.
    expect(screen.queryByText('Transition To')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /In Progress/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /To Do/ })).not.toBeInTheDocument();

    const footer = document.querySelector('.drawer footer') as HTMLElement;
    expect(within(footer).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(within(footer).queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
    expect(within(footer).getByRole('button', { name: 'Close' })).toBeInTheDocument();
  });

  it('decision zone waits for the asks query before rendering (no flash)', async () => {
    let resolveAsks!: (asks: Approval[]) => void;
    mockedGetKanbanItem.mockResolvedValue(mkItem({ status: 'REVIEW', pendingAskCount: 1 }));
    mockedListAsks.mockReturnValue(new Promise<Approval[]>((res) => { resolveAsks = res; }));
    renderDrawer();
    openTaskDrawerEvent();

    // Item is loaded but asks are still in flight: an empty pendingAsks array
    // is not evidence that the card is a result, so no decision zone may flash.
    await screen.findByText('Spec task');
    expect(document.querySelector('.decision-zone')).toBeNull();

    act(() => resolveAsks([mkAsk({ id: 'a1', askType: 'APPROVAL', content: 'ship it' })]));
    expect(await screen.findByText(/NEEDS YOUR DECISION/)).toBeInTheDocument();
  });
});

// Task 7 (review fix): the read-only policy-settled list must show only the asks
// the dashboard run-mode policy settled, labelled with the mode that settled
// them. An operator decision records a different reason and must never be
// mislabelled as auto-approved.
describe('TaskDrawer policy-settled asks', () => {
  it('lists only the policy-settled ask as auto-approved by its mode', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7', status: 'IN_PROGRESS' }));
    mockedListAsks.mockResolvedValue([
      mkAsk({
        id: 'policy-1',
        status: 'APPROVED',
        toolName: 'bash',
        reason: 'auto-approved by approvalMode=AUTO (policy=dashboard.approval-mode) tool=bash',
      }),
      mkAsk({
        id: 'operator-1',
        status: 'APPROVED',
        toolName: 'write_file',
        reason: 'looks safe',
      }),
    ]);
    renderDrawer();
    openTaskDrawerEvent();

    const settled = await screen.findByTestId('task-policy-settled');
    expect(within(settled).getAllByText(/auto-approved · auto/i)).toHaveLength(1);
    expect(within(settled).getByText('bash')).toBeInTheDocument();
    // The operator decision is not listed at all — no mode, no auto-approved claim.
    expect(within(settled).queryByText('write_file')).not.toBeInTheDocument();
    expect(within(settled).getAllByText(/auto-approved/i)).toHaveLength(1);
  });

  it('finds a policy-settled ask by the linked run when no card link was written', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7', status: 'IN_PROGRESS' }));
    // The policy settle can win before the review-card mirror, so the approval
    // keeps kanbanItemId=null and the card-scoped query cannot see it.
    mockedListAsks.mockResolvedValue([]);
    mockedListRunAsks.mockResolvedValue([
      mkAsk({
        id: 'policy-run-only',
        runId: 'run-7',
        kanbanItemId: null,
        status: 'APPROVED',
        toolName: 'bash',
        reason: 'auto-approved by approvalMode=FULL (policy=dashboard.approval-mode) tool=bash',
      }),
    ]);
    renderDrawer();
    openTaskDrawerEvent();

    const settled = await screen.findByTestId('task-policy-settled');
    expect(within(settled).getByText(/auto-approved · full/i)).toBeInTheDocument();
    expect(within(settled).getByText('bash')).toBeInTheDocument();
    expect(mockedListRunAsks).toHaveBeenCalledWith('run-7');
  });

  it('labels a FULL-mode settle with its own mode', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7', status: 'IN_PROGRESS' }));
    mockedListAsks.mockResolvedValue([
      mkAsk({
        id: 'policy-1',
        status: 'APPROVED',
        toolName: 'bash',
        reason: 'auto-approved by approvalMode=FULL (policy=dashboard.approval-mode) tool=bash',
      }),
    ]);
    renderDrawer();
    openTaskDrawerEvent();

    const settled = await screen.findByTestId('task-policy-settled');
    expect(within(settled).getByText(/auto-approved · full/i)).toBeInTheDocument();
    expect(within(settled).queryByText(/auto-approved · auto/i)).not.toBeInTheDocument();
  });
});

// Task 10: Reject is destructive, so it must be confirmed before it fires. Only
// the confirmation's Confirm handler may reach the transition (Approve is a
// separate, untouched path).
describe('TaskDrawer reject confirmation (Task 10)', () => {
  it('does not fire the reject transition until the operator confirms', async () => {
    const user = userEvent.setup();
    // IN_PROGRESS keeps the generic footer; a REVIEW result card hides it.
    mockedGetKanbanItem.mockResolvedValue(mkItem({ status: 'IN_PROGRESS' }));
    renderDrawer();
    openTaskDrawerEvent();
    await screen.findByText('Spec task');

    await user.click(screen.getByRole('button', { name: 'Reject' }));
    expect(mockedTransition).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: /Reject task/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(mockedTransition).toHaveBeenCalledTimes(1));
    expect(mockedTransition).toHaveBeenCalledWith('task-1', {
      status: 'CANCELLED',
    });
    // Completion clears the pending state.
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /Reject task/ })).not.toBeInTheDocument(),
    );
  });

  it('dismissing with Cancel clears the pending state and mutates nothing', async () => {
    const user = userEvent.setup();
    mockedGetKanbanItem.mockResolvedValue(mkItem({ status: 'IN_PROGRESS' }));
    renderDrawer();
    openTaskDrawerEvent();
    await screen.findByText('Spec task');

    await user.click(screen.getByRole('button', { name: 'Reject' }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(mockedTransition).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: /Reject task/ })).not.toBeInTheDocument();
  });

  it('Approve stays ungated', async () => {
    const user = userEvent.setup();
    mockedGetKanbanItem.mockResolvedValue(mkItem({ status: 'IN_PROGRESS' }));
    renderDrawer();
    openTaskDrawerEvent();
    await screen.findByText('Spec task');

    // Scoped to the footer: an IN_PROGRESS card keeps the generic footer.
    const footer = document.querySelector('.drawer footer') as HTMLElement;
    await user.click(within(footer).getByRole('button', { name: 'Approve' }));

    await waitFor(() =>
      expect(mockedTransition).toHaveBeenCalledWith('task-1', {
        status: 'DONE',
      }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  // Regression: the ConfirmDialog renders as a SIBLING of the drawer (fixed
  // positioning must escape the drawer's transform), so the DrawerContext
  // Escape guard does not see its overlay as "inside the drawer" and used to
  // slam the drawer shut on the same Escape press that dismissed the
  // confirmation. One press must dismiss ONLY the confirmation; a second then
  // closes the drawer as before.
  it('Escape dismisses only the reject confirmation, then a second Escape closes the drawer', async () => {
    const user = userEvent.setup();
    mockedGetKanbanItem.mockResolvedValue(mkItem({ status: 'IN_PROGRESS' }));
    renderDrawer();
    openTaskDrawerEvent();
    await screen.findByText('Spec task');

    await user.click(screen.getByRole('button', { name: 'Reject' }));
    expect(screen.getByRole('dialog', { name: /Reject task/ })).toBeInTheDocument();
    // Task 7: a destructive dialog is cancel-first — the safe exit owns focus,
    // so a stray Enter dismisses instead of cancelling the card.
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog', { name: /Reject task/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('task-open').textContent).toBe('true');
    expect(mockedTransition).not.toHaveBeenCalled();

    // The confirmation is gone, so Escape is back to its normal job.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('task-open').textContent).toBe('false');
  });
});

// ---------------------------------------------------------------------------
// F9 (SDD hardening): a core that reports no usage must not read as zero
// tokens. Absent usage renders the explicit "not reported" state; a genuine 0
// still shows as 0.
// ---------------------------------------------------------------------------

describe('TaskDrawer linked run usage (F9)', () => {
  it('renders "usage not reported" when the run carries no token count', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7' }));
    mockedGetRun.mockResolvedValue(mkRun({ totalTokensUsed: null }));
    renderDrawer();
    openTaskDrawerEvent();

    expect(await screen.findByText('Run Result')).toBeInTheDocument();
    const runSection = document.querySelector('.run-result') as HTMLElement;
    expect(await within(runSection).findByText('COMPLETED')).toBeInTheDocument();
    expect(within(runSection).getByText('usage not reported')).toBeInTheDocument();
    expect(within(runSection).queryByText(/^0 tokens$/)).not.toBeInTheDocument();
  });

  it('still shows a reported zero as a real count', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7' }));
    mockedGetRun.mockResolvedValue(mkRun({ totalTokensUsed: 0 }));
    renderDrawer();
    openTaskDrawerEvent();

    const runSection = (await screen.findByText('Run Result')).closest('.run-result') as HTMLElement;
    expect(await within(runSection).findByText('0 tokens')).toBeInTheDocument();
    expect(within(runSection).queryByText('usage not reported')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// F24 (SDD hardening): a REVIEW card with no open ask is not waiting on a
// human; badge Review only while pendingAskCount > 0.
// ---------------------------------------------------------------------------

describe('TaskDrawer REVIEW badge vs open asks (F24)', () => {
  it('does not badge Review as an ask for a finished ask-less card and never claims a sign-off step', async () => {
    mockedGetKanbanItem.mockResolvedValue(
      mkItem({ status: 'REVIEW', pendingAskCount: 0, runOutcome: 'COMPLETED' }),
    );
    renderDrawer();
    openTaskDrawerEvent();

    expect(await screen.findByText(/Run completed/)).toBeInTheDocument();
    // D3: manual sign-off is gone — the status is plainly "Review".
    expect(screen.getByText('Review')).toBeInTheDocument();
    expect(screen.queryByText('Awaiting sign-off')).not.toBeInTheDocument();
  });

  it('states No linked run instead of Unknown agent for a result with no run', async () => {
    mockedGetKanbanItem.mockResolvedValue(
      mkItem({ status: 'REVIEW', pendingAskCount: 0, linkedRunId: null, assignee: undefined, runOutcome: null }),
    );
    renderDrawer();
    openTaskDrawerEvent();

    expect(await screen.findByText('Result')).toBeInTheDocument();
    expect(screen.getByText(/No linked run/)).toBeInTheDocument();
    expect(screen.queryByText(/Unknown agent/)).not.toBeInTheDocument();
    expect(screen.queryByText('Awaiting sign-off')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deny' })).not.toBeInTheDocument();
  });

  it('keeps the Review badge for a card with an open ask', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ status: 'REVIEW', pendingAskCount: 1 }));
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'a1', askType: 'APPROVAL', content: 'ship it' }),
    ]);
    renderDrawer();
    openTaskDrawerEvent();

    await screen.findByText(/NEEDS YOUR DECISION/);
    expect(screen.getByText('Review')).toHaveClass('pill', 'warn');
    expect(screen.queryByText('Awaiting sign-off')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Acceptance criteria and comments: the drawer shows what the card carries —
// no fabricated checklist and no comment box the backend never persists.
// ---------------------------------------------------------------------------

describe('TaskDrawer acceptance criteria and comments honesty', () => {
  it('renders the label acceptance criteria', async () => {
    mockedGetKanbanItem.mockResolvedValue(
      mkItem({ labels: '{"acceptance":["Ship the spec","Green CI"]}' }),
    );
    renderDrawer();
    openTaskDrawerEvent();

    expect(await screen.findByText('Ship the spec')).toBeInTheDocument();
    expect(screen.getByText('Green CI')).toBeInTheDocument();
  });

  it('shows an empty state instead of inventing a checklist', async () => {
    renderDrawer();
    openTaskDrawerEvent();

    expect(await screen.findByText('No acceptance criteria on this card.')).toBeInTheDocument();
    expect(screen.queryByText('Title and description captured')).not.toBeInTheDocument();
    expect(screen.queryByText('Owner / assignee set')).not.toBeInTheDocument();
    expect(screen.queryByText('Reached terminal state')).not.toBeInTheDocument();
  });

  it('offers no comment box the transition ignores', async () => {
    renderDrawer();
    openTaskDrawerEvent();

    await screen.findByText('Spec task');
    expect(screen.queryByText('Comments')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText(/Add a comment/)).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Task 7: opening moves focus to the card heading, closing returns it to the
// opener, and Escape inside an editable draft never closes the drawer.
// ---------------------------------------------------------------------------

// Wave 2 D3: the drawer chrome is a token sheet surface; the `.drawer` /
// `.body` / `.close` hooks, the focus contract and the decision zone stay.
describe('TaskDrawer token shell (Wave 2 D3)', () => {
  it('renders the drawer chrome on token surfaces with its hooks intact', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ linkedRunId: 'run-7' }));
    renderDrawer();
    openTaskDrawerEvent();

    expect(await screen.findByText('Spec task')).toBeInTheDocument();
    const drawer = document.querySelector('.drawer') as HTMLElement;
    expect(drawer).toHaveAttribute('data-slot', 'sheet-content');
    expect(drawer.querySelector('[data-slot="sheet-header"]')).not.toBeNull();
    expect(drawer.querySelector('[data-slot="sheet-footer"]')).not.toBeNull();
    expect(drawer.querySelector('.body')).not.toBeNull();
    expect(drawer.querySelector('.close')).not.toBeNull();
    // The linked-run section is a token Card while keeping its hook.
    expect(await screen.findByText('Run Result')).toBeInTheDocument();
    expect(document.querySelector('.run-result[data-slot="card"]')).not.toBeNull();
  });
});

describe('TaskDrawer focus contract (Task 7)', () => {
  it('focuses the card heading when the drawer opens', async () => {
    renderDrawer();
    openTaskDrawerEvent();

    const heading = await screen.findByRole('heading', { name: 'Spec task' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(document.querySelector('.drawer header h3')).toBe(heading);
  });

  it('restores the opener when the drawer closes', async () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open card';
    document.body.append(opener);
    try {
      renderDrawer();
      opener.focus();
      openTaskDrawerEvent();
      const heading = await screen.findByRole('heading', { name: 'Spec task' });
      await waitFor(() => expect(heading).toHaveFocus());

      fireEvent.keyDown(window, { key: 'Escape' });

      expect(screen.getByTestId('task-open').textContent).toBe('false');
      await waitFor(() => expect(opener).toHaveFocus());
    } finally {
      opener.remove();
    }
  });

  it('Escape inside an editable draft does not close the drawer or lose the text', async () => {
    const user = userEvent.setup();
    // An open ask renders the decision panel, whose feedback box is the draft
    // an Escape must not discard (a result card carries no editable field).
    mockedGetKanbanItem.mockResolvedValue(mkItem({ pendingAskCount: 1 }));
    mockedListAsks.mockResolvedValue([mkAsk({ id: 'a1', askType: 'APPROVAL', content: 'ship it' })]);
    renderDrawer();
    openTaskDrawerEvent();
    // Wait for the drawer's opening focus move to settle before typing: the
    // heading focus runs in a requestAnimationFrame, and a keystroke that wins
    // that race sends the rest of the text to the heading instead of the draft.
    const heading = await screen.findByRole('heading', { name: 'Spec task' });
    await waitFor(() => expect(heading).toHaveFocus());

    const note = await screen.findByLabelText('Request-changes feedback');
    await user.type(note, 'keep this draft');
    fireEvent.keyDown(note, { key: 'Escape' });

    expect(screen.getByTestId('task-open').textContent).toBe('true');
    expect((note as HTMLTextAreaElement).value).toBe('keep this draft');
  });

  it('Escape on the focused heading closes the drawer', async () => {
    // Opening moves focus INTO the drawer, and DrawerContext ignores Escape
    // that originates inside it. Without a drawer-local handler, a keyboard
    // user who just tabbed to the heading could not Escape out.
    renderDrawer();
    openTaskDrawerEvent();
    const heading = await screen.findByRole('heading', { name: 'Spec task' });
    await waitFor(() => expect(heading).toHaveFocus());

    fireEvent.keyDown(heading, { key: 'Escape' });

    expect(screen.getByTestId('task-open').textContent).toBe('false');
  });

  it('falls back to the close control when the opener is gone', async () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open card';
    document.body.append(opener);
    try {
      renderDrawer();
      opener.focus();
      openTaskDrawerEvent();
      await screen.findByText('Spec task');
      opener.remove();

      fireEvent.keyDown(window, { key: 'Escape' });

      await waitFor(() =>
        expect(document.querySelector('.drawer .close')).toHaveFocus(),
      );
    } finally {
      opener.remove();
    }
  });
});

// ---------------------------------------------------------------------------
// Task 07 (C migration): the complete drawer body at the C reading scale, the
// correct record per task, return focus to that task's own trigger, and
// draft-safe Escape. Geometry is asserted as emitted class names; painted
// values are a browser/coordinator gate.
// ---------------------------------------------------------------------------

describe('TaskDrawer C reading scale (Task 07)', () => {
  it('renders the major title at 18/26, the body at 14/22 and 12/18 eyebrows', async () => {
    renderDrawer();
    openTaskDrawerEvent();

    const heading = await screen.findByRole('heading', { name: 'Spec task' });
    expect(heading).toHaveClass('text-[18px]', 'leading-[26px]');
    expect(heading).not.toHaveClass('truncate');

    const body = document.querySelector('.drawer .body') as HTMLElement;
    expect(body).toHaveClass('text-sm', 'leading-[22px]');

    const description = screen.getByText('Write the spec');
    expect(description).toHaveClass('text-sm', 'leading-[22px]', 'break-words');

    const eyebrow = body.querySelector('.section-h') as HTMLElement;
    expect(eyebrow).toHaveClass('text-[12px]', 'leading-[18px]');
  });

  it('renders the close and footer controls as native buttons for the 44px touch rule', async () => {
    mockedGetKanbanItem.mockResolvedValue(mkItem({ status: 'TODO' }));
    renderDrawer();
    openTaskDrawerEvent();
    await screen.findByText('Spec task');

    const close = document.querySelector('.drawer .close') as HTMLElement;
    expect(close.tagName).toBe('BUTTON');
    const footerButtons = Array.from(document.querySelectorAll('.drawer footer button'));
    expect(footerButtons.length).toBeGreaterThanOrEqual(3);
    expect(document.querySelectorAll('.drawer footer [role="button"]:not(button)')).toHaveLength(0);
  });

  it('keeps the human title as the primary name, never a raw id', async () => {
    const title = 'Reconcile the quarterly partner export before the audit closes';
    mockedGetKanbanItem.mockResolvedValue(
      mkItem({ id: 'task-0f4c2b71-9a44-4c1e-8c2a-7d5f9e3b1a22', title }),
    );
    renderDrawer();
    openTaskDrawerEvent();

    const heading = await screen.findByRole('heading', { name: title });
    expect(heading).toHaveClass('line-clamp-2', 'break-words');
    expect(heading.textContent).toBe(title);
    expect(heading.textContent).not.toContain('0f4c2b71');
  });

  it('wraps a long description instead of clipping it', async () => {
    const description = `Investigate the ${'unbroken-token-'.repeat(24)}tail marker`;
    mockedGetKanbanItem.mockResolvedValue(mkItem({ description }));
    renderDrawer();
    openTaskDrawerEvent();

    const block = await screen.findByText(new RegExp('tail marker'));
    expect(block).toHaveClass('text-sm', 'leading-[22px]', 'break-words');
  });
});

describe('TaskDrawer different-task evidence (Task 07)', () => {
  it('opens the second task’s evidence and returns focus to that task’s trigger', async () => {
    mockedGetKanbanItem.mockImplementation(async (id: string) =>
      id === 'task-2'
        ? mkItem({ id: 'task-2', title: 'Second task', description: 'Second description' })
        : mkItem(),
    );
    const triggerA = document.createElement('button');
    triggerA.textContent = 'Open card A';
    const triggerB = document.createElement('button');
    triggerB.textContent = 'Open card B';
    document.body.append(triggerA, triggerB);
    try {
      renderDrawer();
      triggerA.focus();
      openTaskDrawerEvent('task-1');
      const firstHeading = await screen.findByRole('heading', { name: 'Spec task' });
      await waitFor(() => expect(firstHeading).toHaveFocus());

      triggerB.focus();
      act(() => {
        window.dispatchEvent(new CustomEvent(TASK_DRAWER_EVENT, { detail: { itemId: 'task-2' } }));
      });

      const secondHeading = await screen.findByRole('heading', { name: 'Second task' });
      await waitFor(() => expect(secondHeading).toHaveFocus());
      expect(await screen.findByText('Second description')).toBeInTheDocument();
      expect(screen.queryByText('Write the spec')).not.toBeInTheDocument();

      fireEvent.keyDown(window, { key: 'Escape' });

      expect(screen.getByTestId('task-open').textContent).toBe('false');
      await waitFor(() => expect(triggerB).toHaveFocus());
    } finally {
      triggerA.remove();
      triggerB.remove();
    }
  });
});

describe('TaskDrawer draft-safe Escape (Task 07)', () => {
  it('Escape inside the ask answer keeps the drawer and the draft', async () => {
    const user = userEvent.setup();
    mockedListAsks.mockResolvedValue([
      mkAsk({ id: 'a2', askType: 'QUESTION', content: 'UTF-8 or BOM?' }),
    ]);
    renderDrawer();
    openTaskDrawerEvent();
    await screen.findByText(/NEEDS YOUR DECISION/);

    const answer = screen.getByLabelText('Answer: UTF-8 or BOM?') as HTMLTextAreaElement;
    await user.type(answer, 'utf8');
    fireEvent.keyDown(answer, { key: 'Escape' });

    expect(screen.getByTestId('task-open').textContent).toBe('true');
    expect(answer.value).toBe('utf8');
  });
});
