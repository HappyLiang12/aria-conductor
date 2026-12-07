import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MorningBriefing from '../MorningBriefing';
import type { WsEvent } from '../../types';

vi.mock('../../api/dashboard', () => ({
  getSummary: vi.fn().mockResolvedValue({ totalTokensBurned: 0, activeAgents: 0, pendingDecisions: 0, pendingReviews: 0, runningRuns: 0 }),
}));
let kanbanData: unknown[] = [];
vi.mock('../../api/kanban', () => ({
  listKanbanItems: vi.fn(() => Promise.resolve(kanbanData)),
}));
let runsData: unknown[] = [];
vi.mock('../../api/runs', () => ({
  listRuns: vi.fn(() => Promise.resolve(runsData)),
}));

let mockCtx: { lastMessage: WsEvent | null; isConnected: boolean } = {
  lastMessage: null,
  isConnected: false,
};
vi.mock('../../components/Layout', () => ({
  useWebSocketContext: () => mockCtx,
}));

describe('MorningBriefing WS invalidation (S5)', () => {
  beforeEach(() => {
    mockCtx = { lastMessage: null, isConnected: false };
  });

  it('invalidates kanban and summary on lifecycle/kanban events', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const { rerender } = render(
      <QueryClientProvider client={qc}><MorningBriefing /></QueryClientProvider>,
    );
    await act(async () => {});

    act(() => {
      mockCtx = { lastMessage: { type: 'kanban.transitioned', payload: { itemId: 'k-1' }, timestamp: 't' }, isConnected: true };
      rerender(<QueryClientProvider client={qc}><MorningBriefing /></QueryClientProvider>);
    });
    act(() => {
      mockCtx = { lastMessage: { type: 'run.started', payload: { runId: 'r-1' }, timestamp: 't2' }, isConnected: true };
      rerender(<QueryClientProvider client={qc}><MorningBriefing /></QueryClientProvider>);
    });

    expect(spy.mock.calls.some((c) => JSON.stringify(c[0]?.queryKey) === JSON.stringify(['kanban-items']))).toBe(true);
    expect(spy.mock.calls.some((c) => JSON.stringify(c[0]?.queryKey) === JSON.stringify(['dashboard-summary']))).toBe(true);
  });

  it('ignores high-frequency run.progress', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const { rerender } = render(
      <QueryClientProvider client={qc}><MorningBriefing /></QueryClientProvider>,
    );
    await act(async () => {});

    act(() => {
      for (let i = 0; i < 10; i++) {
        mockCtx = { lastMessage: { type: 'run.progress', payload: { runId: 'r-1', kind: 'thinking', seq: i }, timestamp: 't' }, isConnected: true };
        rerender(<QueryClientProvider client={qc}><MorningBriefing /></QueryClientProvider>);
      }
    });

    expect(spy.mock.calls.filter((c) => JSON.stringify(c[0]?.queryKey) === JSON.stringify(['kanban-items']))).toHaveLength(0);
    expect(spy.mock.calls.filter((c) => JSON.stringify(c[0]?.queryKey) === JSON.stringify(['dashboard-summary']))).toHaveLength(0);
  });
});

describe('MorningBriefing briefing signals (single HITL signal, D7)', () => {
  beforeEach(() => {
    mockCtx = { lastMessage: null, isConnected: false };
  });

  it('counts REVIEW cards waiting on review and never surfaces the decision count', async () => {
    const { getSummary } = await import('../../api/dashboard');
    // A non-zero pendingDecisions proves the second HITL signal is truly gone,
    // not just zero by coincidence.
    vi.mocked(getSummary).mockResolvedValue({
      totalTokensBurned: 0, runsWithoutUsage: 0, activeAgents: 0, healthyAgents: 0, degradedAgents: 0,
      runsWithoutUsageToday: 0,
      pendingDecisions: 5, pendingReviews: 0, runningRuns: 3,
    });
    kanbanData = [
      // F24: only the card with an open ask is waiting on the operator; the
      // finished REVIEW card (pendingAskCount 0) must not inflate the signal.
      { id: 'k-1', title: 'a', priority: 'MEDIUM', status: 'REVIEW', pendingAskCount: 2 },
      { id: 'k-2', title: 'b', priority: 'MEDIUM', status: 'REVIEW', pendingAskCount: 0 },
      { id: 'k-3', title: 'c', priority: 'MEDIUM', status: 'TODO' },
    ];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}><MorningBriefing /></QueryClientProvider>,
    );
    // waitFor (not a bare act flush): under full-suite load the React Query
    // resolution needs more microtask turns than one act gives it.
    await waitFor(() => {
      expect(container.textContent).toContain('1 cards in review');
    });

    // Review asks are the real waiting-on-review signal (BLOCKED was retired
    // in V52, so the old count was always 0).
    expect(container.textContent).toContain('1 cards in review');
    expect(container.textContent).not.toContain('2 cards in review');
    expect(container.textContent).not.toContain('blocker');
    // Second HITL signal removed: D7 wants exactly one "Waiting on you" signal.
    expect(container.textContent).not.toContain('queued for approval');
    expect(container.textContent).not.toContain('approval');
  });
});

describe('MorningBriefing honest source states', () => {
  beforeEach(() => {
    mockCtx = { lastMessage: null, isConnected: false };
    kanbanData = [];
  });

  it('shows a loading notice instead of claiming zero counts', async () => {
    const { getSummary } = await import('../../api/dashboard');
    vi.mocked(getSummary).mockReturnValue(new Promise(() => {}) as never);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><MorningBriefing /></QueryClientProvider>);

    expect(await screen.findByText('Loading briefing…')).toBeInTheDocument();
    expect(screen.queryByText(/0 cards done/)).not.toBeInTheDocument();
    expect(screen.queryByText(/0 runs running/)).not.toBeInTheDocument();
  });

  it('shows an unavailable notice instead of a false snapshot when a source fails', async () => {
    const { getSummary } = await import('../../api/dashboard');
    vi.mocked(getSummary).mockRejectedValue(new Error('summary down'));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><MorningBriefing /></QueryClientProvider>);

    expect(await screen.findByText('Briefing unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/Snapshot ·/)).not.toBeInTheDocument();
    expect(screen.queryByText(/0 cards done/)).not.toBeInTheDocument();
  });

  it('keeps the last known snapshot and marks it stale after a failed refetch', async () => {
    const { getSummary } = await import('../../api/dashboard');
    vi.mocked(getSummary)
      .mockResolvedValueOnce({
        totalTokensBurned: 0, runsWithoutUsage: 0, activeAgents: 0, healthyAgents: 0,
        degradedAgents: 0, pendingDecisions: 0, pendingReviews: 0,
        runsWithoutUsageToday: 0, runningRuns: 3,
      })
      .mockRejectedValueOnce(new Error('refetch down'));
    kanbanData = [
      { id: 'k-done', title: 'finished', priority: 'MEDIUM', status: 'DONE' },
    ];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><MorningBriefing /></QueryClientProvider>);

    expect(await screen.findByText(/1 cards done/)).toBeInTheDocument();
    expect(screen.getByText(/3 runs running/)).toBeInTheDocument();

    await qc.refetchQueries({ queryKey: ['dashboard-summary'] });

    expect(await screen.findByText('Refresh failed — showing last known briefing')).toBeInTheDocument();
    // The cached counts remain visible, explicitly framed as last-known data…
    expect(screen.getByText(/Snapshot ·/)).toBeInTheDocument();
    expect(screen.getByText(/1 cards done/)).toBeInTheDocument();
    expect(screen.getByText(/3 runs running/)).toBeInTheDocument();
    // …never as a fresh success or as the hard-failure notice.
    expect(screen.queryByText('Briefing unavailable')).not.toBeInTheDocument();
  });
});

describe('MorningBriefing briefing wording (each count names its source)', () => {
  beforeEach(async () => {
    mockCtx = { lastMessage: null, isConnected: false };
    runsData = [];
    const { getSummary } = await import('../../api/dashboard');
    vi.mocked(getSummary).mockResolvedValue({
      totalTokensBurned: 0, runsWithoutUsage: 0, activeAgents: 0, healthyAgents: 0, degradedAgents: 0,
      runsWithoutUsageToday: 0,
      pendingDecisions: 0, pendingReviews: 0, runningRuns: 0,
    });
    kanbanData = [
      { id: 'k-1', title: 'a', priority: 'MEDIUM', status: 'IN_PROGRESS' },
    ];
  });

  it('names each count source instead of implying runs and cards are the same thing', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}><MorningBriefing /></QueryClientProvider>,
    );

    // One card in IN_PROGRESS with no run, and zero RUNNING runs: legal, and the
    // old wording ("1 task in flight" beside "0 runs active right now") read as a
    // contradiction. Each label must now name what it counts.
    expect(await screen.findByText(/cards in progress/i)).toBeVisible();
    expect(screen.getByText(/runs running/i)).toBeVisible();
    expect(screen.getByText(/cards in review/i)).toBeVisible();
    expect(screen.getByText(/cards done/i)).toBeVisible();
    expect(screen.queryByText(/in flight/i)).toBeNull();

    const heading = screen.getByRole('heading', { level: 2, name: /briefing/i });
    expect(heading).toHaveClass('text-[18px]', 'leading-[26px]');
    expect(container.querySelector('[data-slot="card"]')).not.toBeNull();
    expect(screen.getByText(/^Generated at /)).toHaveClass('text-[12px]', 'leading-[18px]');
  });

  it('collapses an all-zero snapshot into one sentence', async () => {
    kanbanData = [];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}><MorningBriefing /></QueryClientProvider>,
    );

    expect(await screen.findByText(/Quiet snapshot/i)).toBeVisible();
    expect(screen.queryByText(/cards done/i)).toBeNull();
    expect(screen.queryByText(/runs running/i)).toBeNull();
  });

  it('never calls a snapshot quiet while a run has failed', async () => {
    kanbanData = [];
    runsData = [
      { id: 'r-1', agentId: 'a-1', status: 'FAILED' },
      { id: 'r-2', agentId: 'a-1', status: 'COMPLETED' },
    ];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}><MorningBriefing /></QueryClientProvider>,
    );

    expect(await screen.findByText(/1 failed run needs attention/i)).toBeVisible();
    expect(screen.queryByText(/Quiet snapshot/i)).toBeNull();
    // The other counts stay: a failure is added to the snapshot, not swapped for it.
    expect(screen.getByText(/cards done/i)).toBeVisible();
    expect(screen.getByText(/cards in review/i)).toBeVisible();
    expect(screen.getByText(/runs running/i)).toBeVisible();
    expect(screen.getByText(/cards in progress/i)).toBeVisible();
  });
});
