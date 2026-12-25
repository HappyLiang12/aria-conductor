import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import OverviewPage from '../OverviewPage';
import type { DrawerState } from '../../components/DrawerContext';
import type { DecisionRow } from '../../hooks/useDecisionQueue';
import type { DashboardSummary } from '../../types';
import { useDecisionQueue } from '../../hooks/useDecisionQueue';
import { useAttentionQueue } from '../../hooks/useAttentionQueue';
import { approveApproval, rejectApproval } from '../../api/approvals';
import { getSummary } from '../../api/dashboard';
import { listRuns } from '../../api/runs';

vi.mock('../../components/ExecutiveSummary', () => ({ default: () => <div data-testid="exec-summary" /> }));
vi.mock('../../components/KanbanBoard', () => ({ default: () => <div data-testid="kanban-board" /> }));
vi.mock('../../components/AgentTeam', () => ({ default: () => <div data-testid="agent-team" /> }));
vi.mock('../../components/ActivityTimeline', () => ({ default: () => <div data-testid="activity-timeline" /> }));
vi.mock('../../components/MorningBriefing', () => ({ default: () => <div data-testid="morning-briefing" /> }));
vi.mock('../../components/ReviewWorkspace', () => ({
  ReviewWorkspace: ({ itemId }: { itemId: string }) => (
    <section className="review-workspace" data-testid="review-workspace">{itemId}</section>
  ),
}));
vi.mock('../../hooks/useDecisionQueue', () => ({ useDecisionQueue: vi.fn() }));
vi.mock('../../hooks/useAttentionQueue', () => ({ useAttentionQueue: vi.fn() }));
vi.mock('../../api/approvals', () => ({
  approveApproval: vi.fn(),
  rejectApproval: vi.fn(),
  answerAsk: vi.fn(),
}));
vi.mock('../../api/dashboard', () => ({ getSummary: vi.fn() }));
vi.mock('../../api/runs', () => ({ listRuns: vi.fn() }));

let mockState: DrawerState = {
  taskDrawer: { open: false, itemId: null },
  agentDrawer: { open: false, agentId: null },
  reviewTargetId: null,
};
const openTaskDrawer = vi.fn();
const openReviewMode = vi.fn();
vi.mock('../../components/DrawerContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/DrawerContext')>();
  return {
    ...actual,
    useDrawerContext: () => ({ state: mockState, openTaskDrawer, openReviewMode }),
  };
});

const decisionMock = vi.mocked(useDecisionQueue);
const attentionMock = vi.mocked(useAttentionQueue);
const summaryMock = vi.mocked(getSummary);
const runsMock = vi.mocked(listRuns);

function summary(overrides: Partial<DashboardSummary> = {}): DashboardSummary {
  return {
    activeAgents: 3,
    healthyAgents: 2,
    degradedAgents: 1,
    runningRuns: 2,
    pendingDecisions: 1,
    pendingReviews: 0,
    totalTokensBurned: 4200,
    runsWithoutUsage: 0,
    runsWithoutUsageToday: 0,
    ...overrides,
  };
}

function setQueues(
  decision: Partial<ReturnType<typeof useDecisionQueue>> = {},
  attention: Partial<ReturnType<typeof useAttentionQueue>> = {},
) {
  decisionMock.mockReturnValue({
    rows: [], phase: 'success', partial: false, count: 0, reviewCount: 0, retry: vi.fn(), ...decision,
  } as never);
  attentionMock.mockReturnValue({
    rows: [], groups: [], phase: 'success', partial: false, count: 0, retry: vi.fn(), ...attention,
  } as never);
}

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={qc}>
        <OverviewPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  mockState = {
    taskDrawer: { open: false, itemId: null },
    agentDrawer: { open: false, agentId: null },
    reviewTargetId: null,
  };
  openTaskDrawer.mockReset();
  openReviewMode.mockReset();
  summaryMock.mockReset();
  summaryMock.mockResolvedValue(summary());
  runsMock.mockReset();
  runsMock.mockResolvedValue([]);
  setQueues();
});

describe('OverviewPage decision-first layout', () => {
  it('renders queues before the board and keeps the support column', () => {
    const { container } = ui();
    const queue = screen.getByTestId('decision-queue');
    const attention = screen.getByTestId('attention-queue');
    const board = screen.getByTestId('kanban-board');
    expect(queue.compareDocumentPosition(attention) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(attention.compareDocumentPosition(board) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('agent-team')).toBeInTheDocument();
    expect(screen.queryByTestId('review-queue')).not.toBeInTheDocument();
    expect(container.querySelector('.overview-grid')).not.toBeNull();
  });

  it('leads with the shared C PageHeader above the decision queue', async () => {
    const { container } = ui();
    const header = container.querySelector('[data-slot="page-header"]') as HTMLElement;
    expect(header).not.toBeNull();
    expect(header).toHaveTextContent('Decisions first — what waits on you, then the board.');
    const title = screen.getByRole('heading', { level: 1, name: 'Overview' });
    expect(title).toHaveClass('text-[26px]', 'leading-8');
    expect(header).toContainElement(title);
    const queue = screen.getByTestId('decision-queue');
    expect(header.compareDocumentPosition(queue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('leads with the page heading and the decision queue, without a duplicate page KPI row', async () => {
    ui();
    expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
    const queue = await screen.findByTestId('decision-queue');
    expect(queue).toBeInTheDocument();
    expect(screen.queryByTestId('kpi-row')).not.toBeInTheDocument();
  });

  it('does not pin the page grid inline', () => {
    const { container } = ui();
    const layout = container.querySelector('[data-testid="overview-grid"]') as HTMLElement;
    expect(layout).not.toBeNull();
    expect(layout.style.gridTemplateColumns).toBe('');
    expect(layout.classList.contains('overview-grid')).toBe(true);
  });

  // SHELL-F10: the grid reserves bottom clearance beneath the floating Aria orb.
  // An important shorthand (`p-0!`) outranks `pb-20` and silently cancels it.
  it('keeps the FAB bottom clearance effective on the grid', () => {
    const { container } = ui();
    const layout = container.querySelector('[data-testid="overview-grid"]') as HTMLElement;
    const classes = Array.from(layout.classList);
    expect(classes).toContain('pb-20');
    expect(classes.some((c) => /^p[xytrbl]?-\S*!$/.test(c))).toBe(false);
  });

  it('keeps the FAB bottom clearance effective in review mode too', () => {
    mockState = {
      taskDrawer: { open: false, itemId: null },
      agentDrawer: { open: false, agentId: null },
      reviewTargetId: 'k-1',
    };
    const { container } = ui();
    const layout = container.querySelector('[data-testid="overview-grid"]') as HTMLElement;
    const classes = Array.from(layout.classList);
    expect(classes).toContain('overview-grid--review');
    expect(classes).toContain('pb-20');
    expect(classes.some((c) => /^p[xytrbl]?-\S*!$/.test(c))).toBe(false);
  });

  it('never claims all clear while a queue source failed or is loading', () => {
    setQueues({ phase: 'error', count: null }, { phase: 'success', count: 0 });
    const { rerender } = ui();
    expect(screen.getByTestId('decision-queue')).toHaveAttribute('data-collapsed', 'false');
    expect(screen.getByTestId('attention-queue')).toHaveAttribute('data-collapsed', 'false');
    expect(screen.queryByText(/Needs your decision · No decisions waiting/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Needs attention · Nothing needs attention/i)).not.toBeInTheDocument();

    setQueues({ phase: 'loading', count: null }, { phase: 'loading', count: null });
    rerender(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <OverviewPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('decision-queue')).toHaveAttribute('data-collapsed', 'false');
    expect(screen.queryByText(/no decisions waiting/i)).not.toBeInTheDocument();
  });

  it('wraps a long decision title without widening the decision lane', () => {
    const long = 'rotate-the-production-credential-across-every-hosted-run-'.repeat(5);
    setQueues({ rows: [{ ...decisionRow('ap-long'), title: long }], count: 1 });
    const { container } = ui();

    expect(screen.getByText(long)).toHaveClass('break-words');
    const main = container.querySelector('.overview-main') as HTMLElement;
    expect(main).toHaveClass('min-w-0');
    expect(container.querySelector('.overview-queues')).toHaveClass('min-w-0');
  });

  it('collapses both queues only for two authoritative zero sources', () => {
    setQueues({ phase: 'success', count: 0 }, { phase: 'success', count: 0 });
    const { rerender } = ui();
    expect(screen.getByTestId('decision-queue')).toHaveAttribute('data-collapsed', 'true');
    expect(screen.getByTestId('attention-queue')).toHaveAttribute('data-collapsed', 'true');

    setQueues({ phase: 'success', count: 0 }, { phase: 'stale', count: 2 });
    rerender(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <OverviewPage />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('decision-queue')).toHaveAttribute('data-collapsed', 'false');
    expect(screen.getByTestId('attention-queue')).toHaveAttribute('data-collapsed', 'false');
  });

  it('does not collapse when a source is partial even with zero rows', () => {
    setQueues(
      { phase: 'success', partial: false, count: 0 },
      { phase: 'success', partial: true, count: null },
    );
    ui();
    expect(screen.getByTestId('decision-queue')).toHaveAttribute('data-collapsed', 'false');
    expect(screen.getByTestId('attention-queue')).toHaveAttribute('data-collapsed', 'false');
  });

  it('stays open for post-run reviews and links to the board', () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      writable: true,
      value: scrollIntoView,
    });
    setQueues({ phase: 'success', count: 0, reviewCount: 2 });
    ui();

    const queue = screen.getByTestId('decision-queue');
    expect(queue).toHaveAttribute('data-collapsed', 'false');
    expect(within(queue).getByText(/2 runs awaiting review/i)).toBeInTheDocument();
    fireEvent.click(within(queue).getByRole('button', { name: /open review board/i }));
    expect(scrollIntoView).toHaveBeenCalled();
  });

  it('renders the review workspace in the main column with a three-widget strip', () => {
    mockState = {
      taskDrawer: { open: false, itemId: 'k-1' },
      agentDrawer: { open: false, agentId: null },
      reviewTargetId: 'k-1',
    };
    const { container } = ui();

    expect(container.querySelector('.review-workspace')).not.toBeNull();
    const strip = container.querySelector('.expanded-strip');
    expect(strip).not.toBeNull();
    expect(strip!.querySelectorAll('[data-testid]')).toHaveLength(3);
    expect(container.querySelector('[data-testid="kanban-board"]')).toBeNull();
    expect(container.querySelector('[data-testid="exec-summary"]')).toBeNull();
    expect(container.querySelectorAll('[data-overview-column]')).toHaveLength(1);
    const layout = container.querySelector('[data-testid="overview-grid"]') as HTMLElement;
    expect(layout.classList.contains('overview-grid--review')).toBe(true);
    expect(layout.style.gridTemplateColumns).toBe('');
  });

  const decisionRow = (id: string): DecisionRow => ({
    id,
    approvalId: id,
    runId: 'run-1',
    taskId: null,
    title: `Run ${id}`,
    state: 'UNKNOWN',
    askType: 'APPROVAL',
    approvalType: 'TOOL_CALL',
    source: 'LEGACY_GATE',
    reason: 'Decide this run',
    requestedAt: '2026-10-27T08:00:00Z',
    isPermission: false,
    riskTier: null,
    toolName: null,
    expiresAt: null,
    blocksRunSlot: false,
  });

  it('stays locked while focus remains in the queues after the pointer leaves', () => {
    setQueues({ rows: [decisionRow('ap-a')], count: 1 });
    ui();
    const queue = screen.getByTestId('decision-queue');
    const approve = within(queue).getByRole('button', { name: 'Approve' });

    act(() => {
      fireEvent.mouseEnter(queue);
      approve.focus();
    });
    expect(decisionMock).toHaveBeenLastCalledWith({ locked: true });

    // Pointer gone, focus still inside: rows must not re-sort under the thumb.
    fireEvent.mouseLeave(queue);
    expect(decisionMock).toHaveBeenLastCalledWith({ locked: true });

    act(() => approve.blur());
    expect(decisionMock).toHaveBeenLastCalledWith({ locked: false });
  });

  it('keeps each row busy for its own in-flight decision', async () => {
    setQueues({ rows: [decisionRow('ap-a'), decisionRow('ap-b')], count: 2 });
    let resolveA: (value: unknown) => void = () => {};
    vi.mocked(approveApproval).mockImplementation(
      () => new Promise((resolve) => { resolveA = resolve; }) as never,
    );
    vi.mocked(rejectApproval).mockResolvedValue({} as never);

    ui();
    const rowA = screen.getByTestId('decision-row-ap-a');
    const rowB = screen.getByTestId('decision-row-ap-b');

    fireEvent.click(within(rowA).getByRole('button', { name: 'Approve' }));
    await waitFor(() =>
      expect(within(rowA).getByRole('button', { name: 'Approve' })).toBeDisabled(),
    );
    // The in-flight decision is announced per row, not for the whole queue.
    expect(rowA).toHaveAttribute('aria-busy', 'true');
    expect(rowB).not.toHaveAttribute('aria-busy');

    fireEvent.click(within(rowB).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(within(rowB).getByRole('button', { name: 'Reject' })).not.toBeDisabled());

    // B settling must not clear A's in-flight state and re-open its buttons.
    expect(within(rowA).getByRole('button', { name: 'Approve' })).toBeDisabled();

    await act(async () => {
      resolveA({});
    });
  });
});

describe('OverviewPage Getting Started onboarding (Wave C C4)', () => {
  it('shows three linked steps when the user has no runs', async () => {
    runsMock.mockResolvedValue([]);
    ui();

    const card = await screen.findByTestId('getting-started');
    expect(within(card).getByRole('heading', { name: /getting started/i })).toBeInTheDocument();
    const links = within(card).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/aria',
      '/crew',
      '/workflows',
    ]);
    expect(within(card).getByRole('link', { name: /chat with aria/i })).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: /create an assistant/i })).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: /run a template workflow/i })).toBeInTheDocument();
  });

  it('hides the Getting Started card once the user has runs', async () => {
    runsMock.mockResolvedValue([{ id: 'run-1' } as never]);
    ui();

    await waitFor(() => expect(runsMock).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('getting-started')).not.toBeInTheDocument();
  });

  it('does not flash the card while the runs query fails or is loading', async () => {
    runsMock.mockRejectedValue(new Error('runs down'));
    ui();

    await waitFor(() => expect(runsMock).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('getting-started')).not.toBeInTheDocument();
  });

  it('dismisses the card and remembers the dismissal', async () => {
    runsMock.mockResolvedValue([]);
    ui();

    const dismiss = await screen.findByRole('button', { name: 'Dismiss getting started' });
    fireEvent.click(dismiss);

    expect(screen.queryByTestId('getting-started')).not.toBeInTheDocument();
    expect(localStorage.getItem('aria.overview.getting-started-dismissed')).toBe('1');
  });

  it('stays hidden when the dismissal was already stored', async () => {
    localStorage.setItem('aria.overview.getting-started-dismissed', '1');
    runsMock.mockResolvedValue([]);
    ui();

    await waitFor(() => expect(runsMock).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('getting-started')).not.toBeInTheDocument();
  });
});
