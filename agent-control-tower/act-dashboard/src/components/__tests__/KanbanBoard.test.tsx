import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import KanbanBoard from '../KanbanBoard';
import { listKanbanItems } from '../../api/kanban';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { DrawerProvider, useDrawerContext, type DrawerContextValue } from '../DrawerContext';
import type { KanbanItem, WsEvent } from '../../types';

vi.mock('../../api/kanban', () => ({
  listKanbanItems: vi.fn().mockImplementation(() => Promise.resolve(kanbanData)),
  createKanbanItem: vi.fn().mockResolvedValue({ id: 'k-1' }),
  transitionKanbanItem: vi.fn().mockResolvedValue({ id: 'k-1' }),
}));
vi.mock('../../hooks/useMediaQuery', () => ({ useMediaQuery: vi.fn(() => false) }));
vi.mock('../../api/housekeeping', () => ({
  scanHousekeeping: vi.fn(),
  executeHousekeeping: vi.fn().mockResolvedValue({ categories: [], executedAt: 't' }),
}));
vi.mock('../../api/agents', () => ({
  listAgents: vi.fn().mockResolvedValue([
    { id: 'a-1', name: 'DEV Agent', role: 'dev', agentType: 'ADK', healthStatus: 'HEALTHY', description: '', model: '', provider: 'opencode', createdAt: '2026-01-01T00:00:00Z' },
  ]),
  listAgentTemplates: vi.fn().mockResolvedValue([
    { id: 'ba-agent', label: 'BA Agent', role: 'BA', agentType: 'ADK', model: '', provider: 'opencode', adkProvider: null, description: null },
  ]),
}));

let kanbanData: unknown[] = [];

// Minimal KanbanItem factory for the new board/modal tests.
const baseItem = (overrides: Partial<KanbanItem> = {}): KanbanItem => ({
  id: 'k-1',
  title: 'Test task',
  description: null,
  status: 'TODO',
  priority: 'MEDIUM',
  assignee: null,
  labels: null,
  linkedRunId: null,
  linkedAgentId: null,
  agentTemplateId: null,
  lastError: null,
  pendingAskCount: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});

// Mutable WS context stub (Toast.test.tsx pattern) so tests can push events.
let mockCtx: { lastMessage: WsEvent | null; isConnected: boolean } = {
  lastMessage: null,
  isConnected: false,
};
vi.mock('../Layout', () => ({
  useWebSocketContext: () => mockCtx,
}));

// Captured drawer context so tests can assert openReviewMode/closeReviewMode effects.
let drawerState: DrawerContextValue | null = null;

function DrawerStateProbe() {
  drawerState = useDrawerContext();
  return null;
}

function ui(qc: QueryClient) {
  return render(
    <QueryClientProvider client={qc}>
      <DrawerProvider>
        <DrawerStateProbe />
        <KanbanBoard />
      </DrawerProvider>
    </QueryClientProvider>,
  );
}

describe('KanbanBoard column labels (F5 regression)', () => {
  it('renders no Cancelled / QA Gate columns — cancel is an action, not a column', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);

    // The old label-hacked board had Cancelled/QA Gate lanes; the HITL redesign
    // renders five status columns only and cancel becomes a per-card action.
    expect(screen.queryByText(/Archived/i)).not.toBeInTheDocument();
    expect(screen.queryByText('QA Gate')).not.toBeInTheDocument();
  });
});

describe('KanbanBoard WS invalidation whitelist (S1)', () => {
  it('does not invalidate kanban-items for high-frequency run.progress', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const { rerender } = ui(qc);

    act(() => {
      for (let i = 0; i < 10; i++) {
        mockCtx = {
          lastMessage: { type: 'run.progress', payload: { runId: 'r-1', kind: 'thinking', seq: i }, timestamp: 't' },
          isConnected: true,
        };
        rerender(
          <QueryClientProvider client={qc}>
            <DrawerProvider>
              <KanbanBoard />
            </DrawerProvider>
          </QueryClientProvider>,
        );
      }
    });

    expect(spy.mock.calls.filter((c) => JSON.stringify(c[0]?.queryKey) === JSON.stringify(['kanban-items'])))
      .toHaveLength(0);
  });

  it('still reacts instantly to lifecycle and kanban events', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const { rerender } = ui(qc);

    act(() => {
      mockCtx = { lastMessage: { type: 'run.started', payload: { runId: 'r-1' }, timestamp: 't' }, isConnected: true };
      rerender(
        <QueryClientProvider client={qc}>
          <DrawerProvider>
            <KanbanBoard />
          </DrawerProvider>
        </QueryClientProvider>,
      );
    });
    act(() => {
      mockCtx = { lastMessage: { type: 'kanban.transitioned', payload: { itemId: 'k-1' }, timestamp: 't2' }, isConnected: true };
      rerender(
        <QueryClientProvider client={qc}>
          <DrawerProvider>
            <KanbanBoard />
          </DrawerProvider>
        </QueryClientProvider>,
      );
    });

    const kanbanCalls = spy.mock.calls.filter((c) => JSON.stringify(c[0]?.queryKey) === JSON.stringify(['kanban-items']));
    expect(kanbanCalls.length).toBeGreaterThanOrEqual(2);
  });

  // Waiting-input (2026-10-05): the parked run's CLARIFICATION ask must reach
  // the decision panels too — TaskDrawer / ReviewWorkspace key their asks
  // ['kanban', 'asks', itemId], so the branch must invalidate that prefix as
  // well, not only the ReviewQueue's ['approvals'].
  it('run.waiting_input refreshes approvals and the decision-panel asks queries', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const { rerender } = ui(qc);

    act(() => {
      mockCtx = { lastMessage: { type: 'run.waiting_input', payload: { runId: 'r-1', question: 'Which DB?' }, timestamp: 't' }, isConnected: true };
      rerender(
        <QueryClientProvider client={qc}>
          <DrawerProvider>
            <KanbanBoard />
          </DrawerProvider>
        </QueryClientProvider>,
      );
    });

    const approvalsCalls = spy.mock.calls.filter((c) => JSON.stringify(c[0]?.queryKey) === JSON.stringify(['approvals']));
    const asksCalls = spy.mock.calls.filter((c) => JSON.stringify(c[0]?.queryKey) === JSON.stringify(['kanban', 'asks']));
    expect(approvalsCalls).toHaveLength(1);
    expect(asksCalls).toHaveLength(1);
  });
});

describe('KanbanBoard card click opens the TaskDrawer (regression)', () => {
  it('dispatches act:open-task-drawer with detail.itemId', async () => {
    kanbanData = [
      { id: 'k-9', title: 'Click me', priority: 'MEDIUM', status: 'TODO', linkedAgentId: null, assignee: null, labels: null },
    ];
    const received: Array<Record<string, unknown>> = [];
    const listener = (e: Event) => received.push((e as CustomEvent).detail);
    window.addEventListener('act:open-task-drawer', listener);
    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { container } = ui(qc);
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

      const card = container.querySelector('[data-card="k-9"]') as HTMLElement;
      expect(card).not.toBeNull();
      act(() => {
        screen.getByRole('button', { name: 'Open task Click me' }).click();
      });

      // DrawerContext reads detail.itemId — dispatching { id } left the drawer closed.
      expect(received).toHaveLength(1);
      expect(received[0]).toEqual({ itemId: 'k-9' });
    } finally {
      window.removeEventListener('act:open-task-drawer', listener);
    }
  });
});

describe('KanbanBoard quick-clear (H2)', () => {
  beforeEach(() => {
    mockCtx = { lastMessage: null, isConnected: false };
  });

  it('hides the clear button when no finished cards exist', async () => {
    kanbanData = [
      { id: 'k-1', title: 'active', priority: 'MEDIUM', status: 'IN_PROGRESS', linkedAgentId: null, assignee: null, labels: null },
    ];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { queryByRole } = ui(qc);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    expect(queryByRole('button', { name: /clear done & cancelled/i })).toBeNull();
  });

  it('clear button counts finished cards and gates execute behind confirm', async () => {
    kanbanData = [
      { id: 'k-d', title: 'done', priority: 'MEDIUM', status: 'DONE', linkedAgentId: null, assignee: null, labels: null },
      { id: 'k-c', title: 'cancelled', priority: 'MEDIUM', status: 'CANCELLED', linkedAgentId: null, assignee: null, labels: null },
    ];
    const { executeHousekeeping } = await import('../../api/housekeeping');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { getByRole } = ui(qc);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    const btn = getByRole('button', { name: /clear done & cancelled \(2\)/i });
    act(() => { btn.click(); });
    // confirm modal gates the destructive call
    expect(executeHousekeeping).not.toHaveBeenCalled();
    act(() => { getByRole('button', { name: /approve|confirm/i }).click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(executeHousekeeping).toHaveBeenCalledWith(
      expect.objectContaining({ categories: ['kanban'], confirm: true }),
    );
  });
});

// ---------------------------------------------------------------------------
// Task 30 / Item 1: the same gated `executeHousekeeping`, reached from the
// board's quick-clear. A refusal must point at the operator session.
// ---------------------------------------------------------------------------
describe('KanbanBoard quick-clear refusals (Task 30)', () => {
  beforeEach(() => {
    mockCtx = { lastMessage: null, isConnected: false };
    kanbanData = [
      { id: 'k-d', title: 'done', priority: 'MEDIUM', status: 'DONE', linkedAgentId: null, assignee: null, labels: null },
    ];
  });

  async function clearFinished() {
    const { executeHousekeeping } = await import('../../api/housekeeping');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const utils = ui(qc);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    act(() => { utils.getByRole('button', { name: /clear done & cancelled \(1\)/i }).click(); });
    act(() => { utils.getByRole('button', { name: /approve|confirm/i }).click(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    return executeHousekeeping as ReturnType<typeof vi.fn>;
  }

  it.each([401, 403])('renders the backend error text for a %i', async (status) => {
    const { executeHousekeeping } = await import('../../api/housekeeping');
    (executeHousekeeping as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status, data: { message: 'CLEAR_RAW_SERVER_TEXT' } },
    });

    await clearFinished();

    expect(await screen.findByText('CLEAR_RAW_SERVER_TEXT')).toBeInTheDocument();
    expect(screen.queryByText(/Request failed with status code/)).not.toBeInTheDocument();
  });

  it('keeps the ordinary error path for a 500', async () => {
    const { executeHousekeeping } = await import('../../api/housekeeping');
    (executeHousekeeping as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 500, data: { message: 'kanban purge unavailable' } },
    });

    await clearFinished();

    expect(await screen.findByText('kanban purge unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();
  });
});

describe('KanbanBoard live move feedback (S6)', () => {
  beforeEach(() => {
    mockCtx = { lastMessage: null, isConnected: false };
    kanbanData = [
      { id: 'k-1', title: 'Fix pump cursor', priority: 'HIGH', status: 'IN_PROGRESS', linkedAgentId: 'a-1', assignee: null, labels: null },
    ];
  });
  afterEach(() => { vi.useRealTimers(); });

  it('shows agent attribution on the card from item data', async () => {
    kanbanData = [
      { id: 'k-2', title: 'Attributed task', priority: 'HIGH', status: 'IN_PROGRESS', linkedAgentId: 'a-1', assignee: null, labels: null },
    ];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = ui(qc);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    const card = container.querySelector('[data-card="k-2"]');
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain('DEV Agent');
  });

  it('does not repeat the assignee badge when the linked agent badge already names it', async () => {
    kanbanData = [
      { id: 'k-3', title: 'Deduped task', priority: 'HIGH', status: 'IN_PROGRESS', linkedAgentId: 'a-1', assignee: 'DEV Agent', labels: null },
    ];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = ui(qc);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

    const card = container.querySelector('[data-card="k-3"]');
    expect(card!.textContent).toContain('DEV Agent');
    expect(card!.textContent).not.toContain('@DEV Agent');
  });

  it('flashes the moved card on kanban.transitioned and clears after ~1.2s', async () => {
    vi.useFakeTimers();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container, rerender } = ui(qc);
    await act(async () => { vi.advanceTimersByTime(50); });

    act(() => {
      mockCtx = { lastMessage: { type: 'kanban.transitioned', payload: { itemId: 'k-1', fromStatus: 'TODO', toStatus: 'IN_PROGRESS' }, timestamp: 't' }, isConnected: true };
      rerender(<QueryClientProvider client={qc}><DrawerProvider><KanbanBoard /></DrawerProvider></QueryClientProvider>);
    });
    const card = container.querySelector('[data-card="k-1"]');
    expect(card).toHaveAttribute('data-flash', 'ok');
    // Outline, not ring: the card's state ring is box-shadow based, so the
    // flash must stay on the separate outline property. (Computed paint is
    // browser-only; this pins the emitted classes.)
    expect(card!.className).toContain('outline-2');
    expect(card!.className).toContain('outline-primary/60');
    expect(card!.className).not.toContain('ring-2');

    act(() => { vi.advanceTimersByTime(1300); });
    expect(container.querySelector('[data-card="k-1"]')).not.toHaveAttribute('data-flash');
  });

  it('keeps the flash perceivable on a REVIEW card and restores the gate outline after it', async () => {
    vi.useFakeTimers();
    kanbanData = [
      baseItem({ id: 'k-rev', title: 'Gate card', status: 'REVIEW' }),
    ];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container, rerender } = ui(qc);
    await act(async () => { vi.advanceTimersByTime(50); });

    act(() => {
      mockCtx = {
        lastMessage: {
          type: 'kanban.transitioned',
          payload: { itemId: 'k-rev', fromStatus: 'IN_PROGRESS', toStatus: 'REVIEW' },
          timestamp: 't',
        },
        isConnected: true,
      };
      rerender(<QueryClientProvider client={qc}><DrawerProvider><KanbanBoard /></DrawerProvider></QueryClientProvider>);
    });

    const card = container.querySelector('[data-card="k-rev"]') as HTMLElement;
    expect(card).toHaveAttribute('data-flash', 'ok');
    // Both affordances share the outline property, so the permanent gate outline
    // yields only while the flash is active — never the other way round.
    expect(card.className).toContain('outline-2');
    expect(card.className).toContain('outline-primary/60');
    expect(card.className).not.toContain('outline-warning/30');

    // Once the flash clears, the REVIEW gate outline must come back.
    act(() => { vi.advanceTimersByTime(1300); });
    const settled = container.querySelector('[data-card="k-rev"]') as HTMLElement;
    expect(settled).not.toHaveAttribute('data-flash');
    expect(settled.className).not.toContain('outline-2');
    expect(settled.className).toContain('outline-warning/30');
  });
});

describe('KanbanBoard assigning indicator (spec 4.2)', () => {
  beforeEach(() => {
    mockCtx = { lastMessage: null, isConnected: false };
    kanbanData = [
      { id: 'k-1', title: 'Fix pump cursor', priority: 'HIGH', status: 'TODO', linkedAgentId: null, assignee: null, labels: null },
    ];
  });
  afterEach(() => { vi.useRealTimers(); });

  it('shows "Aria assigning…" on the card during kanban.assigning and clears after ~1.2s', async () => {
    vi.useFakeTimers();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container, rerender } = ui(qc);
    await act(async () => { vi.advanceTimersByTime(50); });

    act(() => {
      mockCtx = { lastMessage: { type: 'kanban.assigning', payload: { itemId: 'k-1' }, timestamp: 't' }, isConnected: true };
      rerender(<QueryClientProvider client={qc}><DrawerProvider><KanbanBoard /></DrawerProvider></QueryClientProvider>);
    });

    const card = container.querySelector('[data-card="k-1"]');
    expect(card!.textContent).toContain('Aria assigning…');
    // Same C flash affordance as the transition result: an outline (not a ring).
    expect(card).toHaveAttribute('data-flash', 'assign');
    expect(card!.className).toContain('outline-2');
    expect(card!.className).toContain('outline-warning/60');
    expect(card!.className).not.toContain('ring-2');

    act(() => { vi.advanceTimersByTime(1300); });
    expect(container.querySelector('[data-card="k-1"]')!.textContent).not.toContain('Aria assigning…');
  });
});

describe('KanbanBoard status board + DnD (Task 12)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCtx = { lastMessage: null, isConnected: false };
  });

  const renderBoard = async (data: KanbanItem[]) => {
    kanbanData = data;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const utils = ui(qc);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    return utils;
  };

  // dragStart defers the draggingId state update by one task (Chromium cancels
  // a native drag when the dragged node mutates synchronously) — tests must
  // flush timers between dragStart and any dependent assertion/dispatch.
  const flushDragState = async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };

  const dropOn = async (card: HTMLElement, lane: HTMLElement) => {
    fireEvent.dragStart(card);
    await flushDragState();
    fireEvent.dragOver(lane);
    fireEvent.drop(lane);
  };

  it('renders each column on a token card while keeping data-col', async () => {
    await renderBoard([]);
    const column = screen.getByTestId('lane-REVIEW');
    expect(column).toHaveAttribute('data-col', 'REVIEW');
    expect(column).toHaveAttribute('data-slot', 'card');
  });

  it('renders five status-driven columns and NOT QA Gate / Cancelled', async () => {
    await renderBoard([
      baseItem({ status: 'BACKLOG' }),
      baseItem({ id: 'k-2', status: 'REVIEW' }),
    ]);
    expect(screen.getByText('Backlog')).toBeInTheDocument();
    expect(screen.getByText('Todo')).toBeInTheDocument();
    expect(screen.getByText('In Progress')).toBeInTheDocument();
    expect(screen.getByText('Review')).toBeInTheDocument();
    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(screen.queryByText('QA Gate')).not.toBeInTheDocument();
    expect(screen.queryByText('Cancelled')).not.toBeInTheDocument();
  });

  it('shows the "{n} asks" badge on a REVIEW card with pendingAskCount', async () => {
    await renderBoard([baseItem({ id: 'k-3', status: 'REVIEW', pendingAskCount: 2 })]);
    expect(screen.getByText('2 asks')).toBeInTheDocument();
    // journey-agent-run-report.spec.ts parses the count out of `.pill.warn`, so
    // the hook must mirror the item's pendingAskCount, not just the testid.
    const badge = screen.getByTestId('ask-count-badge');
    expect(badge).toHaveClass('pill', 'warn');
    expect(badge).toHaveTextContent('2 asks');
    const parsed = Array.from(document.querySelectorAll('.pill.warn'))
      .map((el) => el.textContent ?? '')
      .find((text) => /\d+\s*asks?/.test(text));
    expect(parsed).toContain('2 asks');
  });

  it('never prints a technical id on the card face', async () => {
    await renderBoard([
      baseItem({
        id: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
        title: 'Named card',
        status: 'TODO',
      }),
    ]);
    expect(screen.getByText('Named card')).toBeInTheDocument();
    expect(screen.queryByText(/a1b2c3d4/)).not.toBeInTheDocument();
    expect(screen.queryByText(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i)).not.toBeInTheDocument();
  });

  it('shows the asks badge on an IN_PROGRESS card with pending asks (mid-run gate)', async () => {
    await renderBoard([baseItem({ id: 'k-ip', status: 'IN_PROGRESS', pendingAskCount: 1 })]);
    expect(screen.getByText('1 asks')).toBeInTheDocument();
  });

  it('drop on a legal target calls transitionKanbanItem(id, {status: target})', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    vi.mocked(transitionKanbanItem).mockResolvedValueOnce(baseItem({ status: 'IN_PROGRESS' }));
    const { container } = await renderBoard([baseItem()]); // TODO card
    const card = container.querySelector('[data-card="k-1"]') as HTMLElement;
    const lane = screen.getByTestId('lane-IN_PROGRESS');
    fireEvent.dragStart(card);
    await flushDragState();
    // While dragging, a legal target lane lights up with the drop-legal affordance.
    expect(lane).toHaveClass('drop-legal');
    fireEvent.dragOver(lane);
    fireEvent.drop(lane);
    await waitFor(() =>
      expect(transitionKanbanItem).toHaveBeenCalledWith('k-1', { status: 'IN_PROGRESS' }),
    );
  });

  it('done card can be dragged back to BACKLOG for redo (defect D3)', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    vi.mocked(transitionKanbanItem).mockResolvedValue(baseItem({ status: 'BACKLOG' }));
    const { container } = await renderBoard([
      baseItem({ id: 'k-done', title: 'Finished', status: 'DONE' }),
    ]);
    const doneCard = container.querySelector('[data-card="k-done"]') as HTMLElement;
    await dropOn(doneCard, screen.getByTestId('lane-BACKLOG'));
    await waitFor(() =>
      expect(transitionKanbanItem).toHaveBeenCalledWith('k-done', { status: 'BACKLOG' }),
    );
  });

  it('done card can be dragged back to TODO for redo (defect D3)', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    vi.mocked(transitionKanbanItem).mockResolvedValue(baseItem({ status: 'TODO' }));
    const { container } = await renderBoard([
      baseItem({ id: 'k-done2', title: 'Finished again', status: 'DONE' }),
    ]);
    const doneCard = container.querySelector('[data-card="k-done2"]') as HTMLElement;
    await dropOn(doneCard, screen.getByTestId('lane-TODO'));
    await waitFor(() =>
      expect(transitionKanbanItem).toHaveBeenCalledWith('k-done2', { status: 'TODO' }),
    );
  });

  it('done card still cannot be dragged straight into In Progress', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    const { container } = await renderBoard([
      baseItem({ id: 'k-done', title: 'Finished', status: 'DONE' }),
    ]);
    const card = container.querySelector('[data-card="k-done"]') as HTMLElement;
    fireEvent.dragStart(card);
    await flushDragState();
    // Redo must route through Backlog/Todo — a finished card never re-enters
    // execution directly, so the lane dims and the drop is refused locally.
    expect(screen.getByTestId('lane-IN_PROGRESS')).toHaveClass('drop-illegal');
    fireEvent.dragOver(screen.getByTestId('lane-IN_PROGRESS'));
    fireEvent.drop(screen.getByTestId('lane-IN_PROGRESS'));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(transitionKanbanItem).not.toHaveBeenCalled();
  });

  it('drop on an ILLEGAL target (BACKLOG card → In Progress lane) does not call the API (D3)', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    const { container } = await renderBoard([
      baseItem({ id: 'k-b', title: 'Queued idea', status: 'BACKLOG' }),
    ]);
    const card = container.querySelector('[data-card="k-b"]') as HTMLElement;
    await dropOn(card, screen.getByTestId('lane-IN_PROGRESS'));
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(transitionKanbanItem).not.toHaveBeenCalled();
  });

  it('transition failure snaps the card back, refetches, and surfaces the backend reason', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    // Deferred rejection: the optimistic state must be observable before the
    // transition call fails, so the mock rejects only when we release it.
    let rejectMove!: (reason: unknown) => void;
    vi.mocked(transitionKanbanItem).mockImplementationOnce(
      () => new Promise((_resolve, reject) => { rejectMove = reject; }),
    );
    await renderBoard([baseItem()]); // TODO card
    fireEvent.dragStart(screen.getByTestId('lane-TODO').querySelector('[data-card="k-1"]')!);
    await flushDragState();
    const lane = screen.getByTestId('lane-IN_PROGRESS');
    fireEvent.dragOver(lane);
    fireEvent.drop(lane);

    // Optimistic move: the card shows in IN_PROGRESS while the call is pending.
    expect(screen.getByTestId('lane-IN_PROGRESS').querySelector('[data-card="k-1"]')).not.toBeNull();

    // Wait until the transition call reached the deferred mock (the promise
    // executor has now captured rejectMove), then release the rejection.
    await waitFor(() =>
      expect(transitionKanbanItem).toHaveBeenCalledWith('k-1', { status: 'IN_PROGRESS' }),
    );
    act(() => {
      rejectMove({ message: 'Request failed', response: { data: { error: 'Invalid kanban transition' } } });
    });

    // After the rejection the query invalidation refetches and the card is
    // back in its TODO lane; the banner surfaces the backend reason verbatim.
    await waitFor(() => {
      expect(screen.getByTestId('lane-TODO').querySelector('[data-card="k-1"]')).not.toBeNull();
    });
    expect(screen.getByTestId('lane-IN_PROGRESS').querySelector('[data-card="k-1"]')).toBeNull();
    expect(screen.getByText('Invalid kanban transition')).toBeInTheDocument();
  });

  it('renders the structured rejection reason when a move is refused', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    // 409 shape from GlobalExceptionHandler: code + message + structured details.
    vi.mocked(transitionKanbanItem).mockRejectedValueOnce({
      message: 'Request failed with status code 409',
      response: {
        status: 409,
        data: {
          status: 409,
          message: 'No pickup-eligible agent: 1 agent(s) evaluated and all excluded',
          code: 'NO_ELIGIBLE_AGENT',
          details: { evaluated: 1, excluded: [{ name: 'Aria', reasons: ['RESERVED_OPERATOR_AGENT'] }] },
        },
      },
    });
    const { container } = await renderBoard([baseItem()]); // TODO card
    const card = container.querySelector('[data-card="k-1"]') as HTMLElement;
    await dropOn(card, screen.getByTestId('lane-IN_PROGRESS'));

    expect(await screen.findByText(/NO_ELIGIBLE_AGENT/)).toBeVisible();
    expect(screen.getByText(/Aria \(RESERVED_OPERATOR_AGENT\)/)).toBeVisible();
  });

  it('degrades to the bare message when a rejection carries no code', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    // Malformed input stays a plain 400 whose body has only `message` — the
    // board must fall back to it instead of rendering an absent code/details.
    vi.mocked(transitionKanbanItem).mockRejectedValueOnce({
      message: 'Request failed with status code 400',
      response: { status: 400, data: { message: 'Invalid birth status: nonsense' } },
    });
    const { container } = await renderBoard([baseItem()]);
    const card = container.querySelector('[data-card="k-1"]') as HTMLElement;
    await dropOn(card, screen.getByTestId('lane-IN_PROGRESS'));

    expect(await screen.findByText('Invalid birth status: nonsense')).toBeVisible();
    expect(screen.queryByText(/undefined/)).not.toBeInTheDocument();
  });

  it('cancel button transitions to CANCELLED without opening the drawer', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    vi.mocked(transitionKanbanItem).mockResolvedValueOnce(baseItem({ status: 'CANCELLED' }));
    const received: Array<Record<string, unknown>> = [];
    const listener = (e: Event) => received.push((e as CustomEvent).detail);
    window.addEventListener('act:open-task-drawer', listener);
    try {
      await renderBoard([baseItem()]); // TODO card
      fireEvent.click(screen.getByTitle('Cancel task'));
      // Task 10: the ✕ only opens the confirmation; the Confirm handler acts.
      expect(transitionKanbanItem).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
      await waitFor(() =>
        expect(transitionKanbanItem).toHaveBeenCalledWith('k-1', { status: 'CANCELLED' }),
      );
      // stopPropagation: the card click that opens the TaskDrawer never fires.
      expect(received).toHaveLength(0);
    } finally {
      window.removeEventListener('act:open-task-drawer', listener);
    }
  });

  it('renders lastError on the card face', async () => {
    await renderBoard([baseItem({ lastError: 'Agent pickup failed: port 9300 busy' })]);
    expect(await screen.findByText(/port 9300 busy/)).toBeInTheDocument();
  });

  it('a review decision card carries the quick decision on its face', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    vi.mocked(transitionKanbanItem).mockResolvedValue(baseItem({ status: 'TODO' }));
    const received: Array<Record<string, unknown>> = [];
    const listener = (e: Event) => received.push((e as CustomEvent).detail);
    window.addEventListener('act:open-task-drawer', listener);
    try {
      await renderBoard([baseItem({ status: 'REVIEW', pendingAskCount: 1 })]);
      // An open ask must be decided first: the bulk Done would be refused while
      // the linked run is active, so it is disabled rather than a dead end.
      expect(screen.getByLabelText('Quick approve')).toBeDisabled();
      // Request changes opens the inline composer; Send routes the feedback to
      // the orchestrator without leaving the board.
      await userEvent.click(screen.getByLabelText('Request changes'));
      await userEvent.type(screen.getByLabelText('Request-changes feedback'), 'use streaming');
      await userEvent.click(screen.getByLabelText('Send request changes'));
      await waitFor(() =>
        expect(transitionKanbanItem).toHaveBeenCalledWith('k-1', {
          status: 'TODO',
          feedback: 'use streaming',
        }),
      );
      expect(received).toHaveLength(0); // card clicks never leak to the drawer
    } finally {
      window.removeEventListener('act:open-task-drawer', listener);
    }
  });

  it('quick deny cancels the card and expand opens the workspace', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    vi.mocked(transitionKanbanItem).mockResolvedValue(baseItem({ status: 'CANCELLED' }));
    await renderBoard([baseItem({ status: 'REVIEW', pendingAskCount: 1 })]);
    await userEvent.click(screen.getByLabelText('Quick deny'));
    await waitFor(() =>
      expect(transitionKanbanItem).toHaveBeenCalledWith('k-1', { status: 'CANCELLED' }),
    );
    await userEvent.click(screen.getByLabelText('Expand review workspace'));
    expect(drawerState?.state.reviewTargetId).toBe('k-1');
    expect(drawerState?.state.taskDrawer.open).toBe(false);
  });

  it('non-review cards do not render the quick approval row', async () => {
    await renderBoard([baseItem()]); // TODO card
    expect(screen.queryByLabelText('Quick approve')).not.toBeInTheDocument();
  });

  // A card whose asks are still pending belongs to a run that a bulk Done cannot
  // close (the backend refuses DONE while the linked run is active). Offering the
  // bulk approve anyway is a dead end that decides nothing (spec 7.1: no bulk
  // approval for ACP entries), so it is disabled and names the asks instead.
  it('disables the bulk approve of a card whose asks are still pending', async () => {
    await renderBoard([baseItem({ status: 'REVIEW', pendingAskCount: 2 })]);

    const approve = screen.getByLabelText('Quick approve');
    expect(approve).toBeDisabled();
    expect(approve).toHaveAttribute('title', 'Decide the 2 pending asks first');
  });

  it('names the pending asks when a Done move is refused for a live run', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    // 409 shape from GlobalExceptionHandler: code + message + structured details.
    vi.mocked(transitionKanbanItem).mockRejectedValueOnce({
      message: 'Request failed with status code 409',
      response: {
        status: 409,
        data: {
          status: 409,
          message: 'Cannot move to Done: linked run run-1 is still RUNNING.'
            + ' Complete or cancel the run first.',
          code: 'LINKED_RUN_ACTIVE',
          details: { runId: 'run-1', runStatus: 'RUNNING' },
        },
      },
    });
    const { container } = await renderBoard([
      baseItem({ status: 'REVIEW', pendingAskCount: 2, linkedRunId: 'run-1' }),
    ]);

    // The disabled bulk approve cannot be clicked, so the drag path is the one
    // that still reaches the guarded transition.
    const card = container.querySelector('[data-card="k-1"]') as HTMLElement;
    await dropOn(card, screen.getByTestId('lane-DONE'));

    expect(await screen.findByText(/still RUNNING/)).toBeVisible();
    expect(
      screen.getByText(/Decide the 2 pending asks first — open the card's decision panel\./),
    ).toBeVisible();
    expect(screen.getByLabelText('Quick approve')).toBeDisabled();
  });
});

describe('KanbanBoard destructive cancel confirmation (Task 10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCtx = { lastMessage: null, isConnected: false };
  });

  const renderBoard = async (data: KanbanItem[]) => {
    kanbanData = data;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const utils = ui(qc);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    return utils;
  };

  it('does not fire the destructive action until the operator confirms', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    const { container } = await renderBoard([baseItem()]); // TODO card k-1

    // The ✕ is a request, not the action: it only opens the confirmation.
    await userEvent.click(screen.getByRole('button', { name: 'Cancel task' }));
    expect(transitionKanbanItem).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();

    // Only the confirm handler reaches the mutation, and only once.
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(transitionKanbanItem).toHaveBeenCalledTimes(1));
    expect(transitionKanbanItem).toHaveBeenCalledWith('k-1', { status: 'CANCELLED' });

    // Success clears the pending confirmation state.
    await waitFor(() => expect(container.querySelector('.modal-dialog')).toBeNull());
  });

  it('dismissing with Cancel clears the pending state and mutates nothing', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    const { container } = await renderBoard([baseItem()]);

    await userEvent.click(screen.getByRole('button', { name: 'Cancel task' }));
    expect(container.querySelector('.modal-dialog')).not.toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(container.querySelector('.modal-dialog')).toBeNull();
    expect(transitionKanbanItem).not.toHaveBeenCalled();
  });

  it('clicking the backdrop clears the pending state and mutates nothing', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    const { container } = await renderBoard([baseItem()]);

    await userEvent.click(screen.getByRole('button', { name: 'Cancel task' }));
    const overlay = container.querySelector('.modal-overlay') as HTMLElement;
    expect(overlay).not.toBeNull();

    fireEvent.click(overlay);
    expect(container.querySelector('.modal-dialog')).toBeNull();
    expect(transitionKanbanItem).not.toHaveBeenCalled();
  });
});

describe('KanbanBoard new-task modal (Task 13)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCtx = { lastMessage: null, isConnected: false };
    kanbanData = [];
  });

  const openModal = async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    act(() => { screen.getByRole('button', { name: /\+ new item/i }).click(); });
  };

  it('shows Title / Description / priority segments / Assign-to with auto-assign default', async () => {
    await openModal();
    expect(screen.getByLabelText('Title *')).toBeInTheDocument();
    expect(screen.getByLabelText('Description')).toBeInTheDocument();
    const priority = screen.getByRole('radiogroup', { name: 'Priority' });
    expect(within(priority).getByRole('radio', { name: 'LOW' })).toBeInTheDocument();
    expect(within(priority).getByRole('radio', { name: 'CRITICAL' })).toBeInTheDocument();
    expect(within(priority).getByRole('radio', { name: 'MEDIUM' })).toBeChecked();

    const select = screen.getByLabelText('Assign to') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(screen.getByRole('option', { name: 'Aria auto-assign' })).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: 'BA Agent' })).toBeInTheDocument();
  });

  it('Create in Todo submits with status TODO; agentTemplateId only when selected', async () => {
    const { createKanbanItem } = await import('../../api/kanban');
    vi.mocked(createKanbanItem).mockResolvedValueOnce(baseItem());
    await openModal();
    await userEvent.type(screen.getByLabelText('Title *'), 'add CSV export');
    await userEvent.type(screen.getByLabelText('Description'), 'export runs to csv');
    await userEvent.click(screen.getByRole('button', { name: 'Create in Todo' }));
    await waitFor(() =>
      expect(createKanbanItem).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'add CSV export',
          description: 'export runs to csv',
          priority: 'MEDIUM',
          status: 'TODO',
        }),
      ),
    );
    const calls = vi.mocked(createKanbanItem).mock.calls;
    const payload = calls[calls.length - 1][0];
    expect(payload.agentTemplateId).toBeUndefined();
  });

  it('selecting a template sends agentTemplateId', async () => {
    const { createKanbanItem } = await import('../../api/kanban');
    vi.mocked(createKanbanItem).mockResolvedValueOnce(baseItem());
    await openModal();
    await userEvent.type(screen.getByLabelText('Title *'), 'ba task');
    await userEvent.selectOptions(await screen.findByLabelText('Assign to'), 'ba-agent');
    await userEvent.click(screen.getByRole('button', { name: 'Create in Todo' }));
    await waitFor(() =>
      expect(createKanbanItem).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'ba task', agentTemplateId: 'ba-agent', status: 'TODO' }),
      ),
    );
  });

  it('Backlog button submits with status BACKLOG', async () => {
    const { createKanbanItem } = await import('../../api/kanban');
    vi.mocked(createKanbanItem).mockResolvedValueOnce(baseItem({ status: 'BACKLOG' }));
    await openModal();
    await userEvent.type(screen.getByLabelText('Title *'), 'idea');
    await userEvent.click(screen.getByRole('button', { name: 'Backlog' }));
    await waitFor(() =>
      expect(createKanbanItem).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'idea', status: 'BACKLOG' }),
      ),
    );
  });

  it('empty title shows "Title is required" and does not call the API', async () => {
    const { createKanbanItem } = await import('../../api/kanban');
    await openModal();
    await userEvent.click(screen.getByRole('button', { name: 'Create in Todo' }));
    expect(screen.getByText('Title is required')).toBeInTheDocument();
    expect(screen.getByText('Title is required')).toBeInTheDocument();
    // The hosted kanban-board spec selects this wrapper hook by text; keep it
    // on the rendered error notice.
    expect(screen.getByText('Title is required').closest('.kanban-form-error')).not.toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Title is required');
    expect(createKanbanItem).not.toHaveBeenCalled();
  });

  it('renders the served 409 message and details without a generic status error', async () => {
    const { createKanbanItem } = await import('../../api/kanban');
    vi.mocked(createKanbanItem).mockRejectedValueOnce({
      response: {
        status: 409,
        data: {
          code: 'AGENT_NOT_ELIGIBLE',
          message: 'Agent qa-bot cannot receive a card: [MISSING_RUNTIME]',
          details: { agentId: 'agent-1', reasons: ['MISSING_RUNTIME'] },
        },
      },
    });
    await openModal();
    await userEvent.type(screen.getByLabelText('Title *'), 'keep this draft');
    await userEvent.click(screen.getByRole('button', { name: 'Create in Todo' }));

    expect(await screen.findByText('Agent qa-bot cannot receive a card: [MISSING_RUNTIME]')).toBeInTheDocument();
    expect(screen.getByText('MISSING_RUNTIME')).toBeInTheDocument();
    expect(screen.queryByText(/Request failed with status code 409/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Title *')).toHaveValue('keep this draft');

    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await userEvent.click(screen.getByRole('button', { name: /\+ new item/i }));
    expect(screen.getByLabelText('Title *')).toHaveValue('keep this draft');
  });

  it('clears the draft only after a successful create', async () => {
    const { createKanbanItem } = await import('../../api/kanban');
    vi.mocked(createKanbanItem).mockResolvedValueOnce(baseItem());
    await openModal();
    await userEvent.type(screen.getByLabelText('Title *'), 'created task');
    await userEvent.click(screen.getByRole('button', { name: 'Create in Todo' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New task' })).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: /\+ new item/i }));
    expect(screen.getByLabelText('Title *')).toHaveValue('');
  });

  it('exposes dialog semantics and closes on Escape', async () => {
    await openModal();
    const dialog = screen.getByRole('dialog', { name: 'New task' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    // Escape closes the modal (mirrors ConfigureModal's window keydown handler).
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'New task' })).not.toBeInTheDocument();
  });
});

/**
 * UX-7: the Assign-to picker must offer hired agents as well as catalog roles.
 * The backend picker resolves an exact agent name first (AgentPickerService.pick),
 * so the agent option's VALUE is the agent's name and it flows through the same
 * agentTemplateId wire field; an optgroup per source keeps them distinguishable.
 */
describe('KanbanBoard Assign-to picker (UX-7)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCtx = { lastMessage: null, isConnected: false };
    kanbanData = [];
  });

  const openPicker = async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    act(() => { screen.getByRole('button', { name: /\+ new item/i }).click(); });
    return screen.getByLabelText('Assign to') as HTMLSelectElement;
  };

  it('lists catalog roles and hired agents as distinguishable groups', async () => {
    const select = await openPicker();

    // Catalog role (template)…
    expect(await screen.findByRole('option', { name: 'BA Agent' })).toBeInTheDocument();
    // …and the hired agent, keyed by NAME (the picker's exact-name match).
    const agentOption = screen.getByRole('option', { name: 'DEV Agent' }) as HTMLOptionElement;
    expect(agentOption.value).toBe('DEV Agent');
    // A group label per source keeps roles and agents distinguishable.
    const groups = [...select.querySelectorAll('optgroup')].map((g) => g.label);
    expect(groups).toEqual(['Catalog roles', 'Live agents']);
  });

  it('shows an inline hint when the selected catalog role has no matching live agent', async () => {
    const select = await openPicker();
    await screen.findByRole('option', { name: 'BA Agent' });
    expect(screen.queryByText(/no active live agent matches/i)).not.toBeInTheDocument();

    await userEvent.selectOptions(select, 'ba-agent');
    expect(screen.getByText(/no active live agent matches this catalog role/i)).toBeInTheDocument();

    await userEvent.selectOptions(select, 'DEV Agent');
    expect(screen.queryByText(/no active live agent matches/i)).not.toBeInTheDocument();
  });

  it('submits an agent pick as agentTemplateId=<agent name> for exact-name dispatch', async () => {
    const { createKanbanItem } = await import('../../api/kanban');
    vi.mocked(createKanbanItem).mockResolvedValueOnce(baseItem());
    await openPicker();
    await userEvent.type(screen.getByLabelText('Title *'), 'pair with the hired agent');
    await userEvent.selectOptions(await screen.findByLabelText('Assign to'), 'DEV Agent');
    await userEvent.click(screen.getByRole('button', { name: 'Create in Todo' }));

    await waitFor(() =>
      expect(createKanbanItem).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'pair with the hired agent',
          agentTemplateId: 'DEV Agent',
          status: 'TODO',
        }),
      ),
    );
  });
});

describe('KanbanBoard batch decisions on the REVIEW column (Task 8)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCtx = { lastMessage: null, isConnected: false };
  });

  const renderBoard = async (data: KanbanItem[]) => {
    kanbanData = data;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const utils = ui(qc);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    return utils;
  };

  // The audited backlog shape (spec problem statement): failed cards dominate.
  const mixedReviewCards = () => [
    baseItem({ id: 'k-c1', title: 'completed card', status: 'REVIEW', runOutcome: 'COMPLETED' }),
    baseItem({ id: 'k-f1', title: 'failed card one', status: 'REVIEW', runOutcome: 'FAILED' }),
    baseItem({ id: 'k-f2', title: 'failed card two', status: 'REVIEW', runOutcome: 'FAILED' }),
  ];

  it('offers the three header buttons with outcome-driven counts', async () => {
    await renderBoard(mixedReviewCards());

    expect(screen.getByRole('button', { name: 'Accept all completed (1)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rework all failed (2)' })).toBeInTheDocument();
    // Cancel acts on every REVIEW card, regardless of outcome (spec D3/item 5).
    expect(screen.getByRole('button', { name: 'Cancel all (3)' })).toBeInTheDocument();
  });

  it('never includes a card with a pending ask in a batch preset', async () => {
    // A card with a native ask needs an individual decision; a batch must not
    // decide it behind the operator's back.
    await renderBoard([
      baseItem({ id: 'k-c1', title: 'completed card', status: 'REVIEW', runOutcome: 'COMPLETED' }),
      baseItem({ id: 'k-ask', title: 'ask card', status: 'REVIEW', runOutcome: 'COMPLETED', pendingAskCount: 2 }),
      baseItem({ id: 'k-f1', title: 'failed ask card', status: 'REVIEW', runOutcome: 'FAILED', pendingAskCount: 1 }),
    ]);

    expect(screen.getByRole('button', { name: 'Accept all completed (1)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rework all failed (0)' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel all (1)' })).toBeInTheDocument();
  });

  it('accept-all gates on a count-stating confirm, then transitions each completed card', async () => {
    const { transitionKanbanItem, listKanbanItems } = await import('../../api/kanban');
    vi.mocked(transitionKanbanItem).mockResolvedValue(baseItem({ status: 'DONE' }));
    await renderBoard(mixedReviewCards());

    await userEvent.click(screen.getByRole('button', { name: 'Accept all completed (1)' }));
    // The confirmation is the gate: nothing has been decided yet, and the
    // dialog states the affected card count (spec D3).
    expect(transitionKanbanItem).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog').textContent).toContain('1 card');

    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() =>
      expect(transitionKanbanItem).toHaveBeenCalledWith('k-c1', { status: 'DONE' }),
    );
    // Only the completed card: the two FAILED cards are not part of this batch.
    expect(transitionKanbanItem).toHaveBeenCalledTimes(1);
    // The list refreshes after the batch (first call is the mount fetch).
    await waitFor(() =>
      expect(vi.mocked(listKanbanItems).mock.calls.length).toBeGreaterThanOrEqual(2),
    );
  });

  it('rework-all states the count and the dispatch, mapping to TODO', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    vi.mocked(transitionKanbanItem).mockResolvedValue(baseItem({ status: 'TODO' }));
    await renderBoard(mixedReviewCards());

    await userEvent.click(screen.getByRole('button', { name: 'Rework all failed (2)' }));
    const dialog = screen.getByRole('dialog').textContent ?? '';
    expect(dialog).toContain('2 cards');
    expect(dialog).toContain('this will dispatch 2 new runs');

    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(transitionKanbanItem).toHaveBeenCalledTimes(2));
    expect(transitionKanbanItem).toHaveBeenNthCalledWith(1, 'k-f1', { status: 'TODO' });
    expect(transitionKanbanItem).toHaveBeenNthCalledWith(2, 'k-f2', { status: 'TODO' });
  });

  it('cancel-all acts on every review card, regardless of outcome', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    vi.mocked(transitionKanbanItem).mockResolvedValue(baseItem({ status: 'CANCELLED' }));
    await renderBoard(mixedReviewCards());

    await userEvent.click(screen.getByRole('button', { name: 'Cancel all (3)' }));
    expect(screen.getByRole('dialog').textContent).toContain('3 cards');

    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(transitionKanbanItem).toHaveBeenCalledTimes(3));
    for (const id of ['k-c1', 'k-f1', 'k-f2']) {
      expect(transitionKanbanItem).toHaveBeenCalledWith(id, { status: 'CANCELLED' });
    }
  });

  it('a refused card never aborts the batch; the summary reports the failure', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    vi.mocked(transitionKanbanItem)
      .mockRejectedValueOnce({
        message: 'Request failed with status code 409',
        response: { status: 409, data: { message: 'linked run is still RUNNING' } },
      })
      .mockResolvedValueOnce(baseItem({ status: 'DONE' }));
    await renderBoard([
      baseItem({ id: 'k-r1', title: 'refused card', status: 'REVIEW', runOutcome: 'COMPLETED' }),
      baseItem({ id: 'k-r2', title: 'second card', status: 'REVIEW', runOutcome: 'COMPLETED' }),
    ]);

    await userEvent.click(screen.getByRole('button', { name: 'Accept all completed (2)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    // The rejection on the first card does not stop the loop: the second ran.
    await waitFor(() =>
      expect(transitionKanbanItem).toHaveBeenNthCalledWith(2, 'k-r2', { status: 'DONE' }),
    );
    expect(
      await screen.findByText('Accepted 1, 1 failed: linked run is still RUNNING'),
    ).toBeInTheDocument();
  });

  it('disables the batch buttons while a batch runs', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    let release!: (value: KanbanItem) => void;
    vi.mocked(transitionKanbanItem).mockImplementationOnce(
      () => new Promise<KanbanItem>((resolve) => { release = resolve; }),
    );
    await renderBoard([
      baseItem({ id: 'k-s1', title: 'slow card', status: 'REVIEW', runOutcome: 'FAILED' }),
    ]);

    await userEvent.click(screen.getByRole('button', { name: 'Rework all failed (1)' }));
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(transitionKanbanItem).toHaveBeenCalledTimes(1));

    expect(screen.getByRole('button', { name: 'Rework all failed (1)' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel all (1)' })).toBeDisabled();

    await act(async () => { release(baseItem({ status: 'TODO' })); });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Rework all failed (1)' })).not.toBeDisabled(),
    );
  });
});

describe('KanbanBoard board-card outcome chip (R-RFUX4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCtx = { lastMessage: null, isConnected: false };
  });

  const renderBoard = async (data: KanbanItem[]) => {
    kanbanData = data;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const utils = ui(qc);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    return utils;
  };

  it('renders the exported outcome chip on a REVIEW card when runOutcome is known', async () => {
    await renderBoard([baseItem({ id: 'k-rev', status: 'REVIEW', runOutcome: 'FAILED' })]);

    const card = screen
      .getByTestId('lane-REVIEW')
      .querySelector('[data-card="k-rev"]') as HTMLElement;
    expect(card).not.toBeNull();
    // The chip is the exported component (tones from its own mapping): the
    // FAILED tone is the red `pill risk` pill.
    const chip = card.querySelector('.pill.risk');
    expect(chip).not.toBeNull();
    expect(chip!.textContent).toBe('FAILED');
  });

  it('renders no chip for UNKNOWN or absent outcomes, while a known one still renders', async () => {
    await renderBoard([
      baseItem({ id: 'k-rev', status: 'REVIEW', runOutcome: 'FAILED' }),
      baseItem({ id: 'k-unk', status: 'REVIEW', runOutcome: 'UNKNOWN' }),
      baseItem({ id: 'k-none', status: 'REVIEW' }),
    ]);

    const lane = screen.getByTestId('lane-REVIEW');
    // Positive control: exactly the FAILED card carries a chip…
    const chips = lane.querySelectorAll('.pill.risk');
    expect(chips).toHaveLength(1);
    expect(chips[0].textContent).toBe('FAILED');
    // …while UNKNOWN and a missing outcome render nothing.
    expect(lane.querySelector('[data-card="k-unk"]')!.querySelector('.pill.risk')).toBeNull();
    expect(lane.querySelector('[data-card="k-unk"]')!.textContent).not.toContain('UNKNOWN');
    expect(lane.querySelector('[data-card="k-none"]')!.querySelector('.pill.risk')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// F24 (SDD hardening): a REVIEW card that finished with no open ask is not
// waiting on a human. Badge REVIEW only while pendingAskCount > 0 and always
// carry the linked run's outcome, so finished work cannot read as "needs you".
// ---------------------------------------------------------------------------

describe('KanbanBoard REVIEW badge vs open asks (F24)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCtx = { lastMessage: null, isConnected: false };
  });

  const renderBoard = async (data: KanbanItem[]) => {
    kanbanData = data;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const utils = ui(qc);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    return utils;
  };

  it('badges Review only while an ask is open, and still shows the run outcome', async () => {
    await renderBoard([
      baseItem({ id: 'k-open', status: 'REVIEW', pendingAskCount: 2, runOutcome: 'ACTIVE' }),
      baseItem({ id: 'k-finished', status: 'REVIEW', pendingAskCount: 0, runOutcome: 'COMPLETED' }),
    ]);

    const lane = screen.getByTestId('lane-REVIEW');
    const openCard = lane.querySelector('[data-card="k-open"]') as HTMLElement;
    const finishedCard = lane.querySelector('[data-card="k-finished"]') as HTMLElement;

    // Ask-ful card: the REVIEW badge (warn pill) plus the linked run's outcome.
    expect(openCard.textContent).toContain('Review');
    expect(openCard.textContent).toContain('ACTIVE');
    expect(openCard.textContent).toContain('2 asks');
    // The decision card keeps its ask wording and never reads as a result.
    expect(openCard.textContent).not.toContain('No linked run');

    // Finished card: no REVIEW badge, no fabricated ask count; the outcome and
    // the neutral result label (the drawer's wording) carry the state instead.
    expect(finishedCard.textContent).not.toContain('Review');
    expect(finishedCard.textContent).not.toMatch(/\d+ asks/);
    expect(finishedCard.textContent).toContain('COMPLETED');
    expect(finishedCard.textContent).toContain('Result');
    expect(finishedCard.textContent).toContain('No linked run');
    // QA R1: manual sign-off is retired — the card face must not claim it.
    expect(finishedCard.textContent).not.toContain('awaiting sign-off');
    expect(finishedCard.textContent).not.toContain('no open asks');
  });
});

// ---------------------------------------------------------------------------
// Task 5: the REVIEW lane leads with decisions (cards with an open ask) and
// folds finished results below, where no approve/deny row is offered.
// ---------------------------------------------------------------------------
describe('KanbanBoard REVIEW lane decisions vs results (Task 5)', () => {
  const renderBoard = async (data: KanbanItem[]) => {
    kanbanData = data;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const utils = ui(qc);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    return utils;
  };

  it('shows a compact 12·2 ready badge with the full count in its label and folds no-ask cards into results', async () => {
    const decisions = Array.from({ length: 12 }, (_, i) =>
      baseItem({
        id: `k-d${i}`,
        title: `Decision ${i}`,
        status: 'REVIEW',
        pendingAskCount: 1,
        runOutcome: 'FAILED',
      }));
    const results = [
      baseItem({ id: 'k-r1', title: 'Finished one', status: 'REVIEW', pendingAskCount: 0, runOutcome: 'COMPLETED' }),
      baseItem({ id: 'k-r2', title: 'Finished two', status: 'REVIEW', pendingAskCount: 0, runOutcome: 'COMPLETED' }),
    ];
    await renderBoard([...decisions, ...results]);

    const lane = screen.getByTestId('lane-REVIEW');
    expect(within(lane).getByText('12·2 ready')).toBeInTheDocument();
    const badge = within(lane).getByLabelText('12 pending · 2 ready');
    expect(badge).toHaveAttribute('title', '12 pending · 2 ready');
    expect(badge).toHaveClass('truncate');
    expect(within(lane).getByText('2 results')).toBeInTheDocument();
    expect(screen.getAllByLabelText('Quick approve')).toHaveLength(12);

    const resultCard = lane.querySelector('[data-card="k-r1"]') as HTMLElement;
    expect(resultCard).not.toBeNull();
    expect(within(resultCard).queryByLabelText('Quick approve')).toBeNull();
    expect(within(resultCard).queryByLabelText('Quick deny')).toBeNull();
    expect(within(resultCard).queryByLabelText('Request changes')).toBeNull();
    expect(within(resultCard).queryByLabelText('Expand review workspace')).toBeNull();
    // The result is still reachable: its card opener stays.
    expect(within(resultCard).getByLabelText('Open task Finished one')).toBeInTheDocument();
    // QA R1: the folded result card states the neutral facts, not a retired
    // manual sign-off step.
    expect(resultCard.textContent).toContain('Result');
    expect(resultCard.textContent).toContain('No linked run');
    expect(resultCard.textContent).not.toContain('awaiting sign-off');
    expect(resultCard.textContent).not.toContain('no open asks');
    const decisionCard = lane.querySelector('[data-card="k-d0"]') as HTMLElement;
    expect(decisionCard.textContent).toContain('1 asks');
    expect(decisionCard.textContent).not.toContain('No linked run');
  });
});

// ---------------------------------------------------------------------------
describe('KanbanBoard honest query states and mobile lane selector', () => {
  const mockedList = vi.mocked(listKanbanItems);
  const mockedMedia = vi.mocked(useMediaQuery);

  beforeEach(() => {
    mockedMedia.mockReturnValue(false);
    mockedList.mockReset();
  });

  it('does not turn a failed first load into empty lanes', async () => {
    mockedList.mockRejectedValue(new Error('network down'));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);

    expect(await screen.findByTestId('state-notice-error')).toHaveTextContent(/could not be loaded/i);
    const retry = screen.getByRole('button', { name: /retry/i });
    expect(screen.queryByTestId('lane-TODO')).not.toBeInTheDocument();
    await userEvent.click(retry);
    await waitFor(() => expect(mockedList.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('renders a loading notice without fake zero lanes', async () => {
    mockedList.mockReturnValue(new Promise(() => {}) as never);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);

    expect(screen.getByTestId('state-notice-loading')).toHaveTextContent(/loading board/i);
    expect(screen.queryByTestId('lane-TODO')).not.toBeInTheDocument();
  });

  it('keeps the last known cards and shows a stale notice after a failed refetch', async () => {
    mockedList
      .mockResolvedValueOnce([baseItem({ id: 'k-1', title: 'Last known card' })] as never)
      .mockRejectedValueOnce(new Error('refetch down'));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);

    expect(await screen.findByText('Last known card')).toBeInTheDocument();
    await qc.refetchQueries({ queryKey: ['kanban-items'] });
    expect(await screen.findByTestId('state-notice-stale')).toBeInTheDocument();
    expect(screen.getByText('Last known card')).toBeInTheDocument();
  });

  it('shows one selectable lane at narrow widths', async () => {
    mockedMedia.mockReturnValue(true);
    mockedList.mockResolvedValue([
      baseItem({ id: 'k-1', title: 'Review me', status: 'REVIEW' }),
      baseItem({ id: 'k-2', title: 'Todo item', status: 'TODO' }),
    ] as never);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = ui(qc);

    const select = await screen.findByRole('combobox', { name: /select lane/i });
    // SHELL-F7: the lane row reserves the FAB's bottom-right lane on phones.
    expect(screen.getByTestId('kanban-lane-row')).toHaveClass('pr-[72px]');
    expect(select).toHaveValue('TODO');
    expect(screen.getByText('Todo item')).toBeInTheDocument();
    expect(screen.queryByText('Review me')).not.toBeInTheDocument();
    expect(container.querySelector('.kanban-grid')).toBeNull();
    expect(container.querySelector('.kanban-mobile')).not.toBeNull();
    expect(screen.getByTestId('lane-TODO')).toBeInTheDocument();

    await userEvent.selectOptions(select, 'REVIEW');
    expect(screen.getByText('Review me')).toBeInTheDocument();
    expect(screen.queryByText('Todo item')).not.toBeInTheDocument();
    expect(screen.queryByTestId('lane-TODO')).not.toBeInTheDocument();
    mockedMedia.mockReturnValue(false);
  });

  // Wave C C4: the five desktop lanes use a fluid 5-column grid with min-w-0
  // columns so the DONE lane never clips off the right edge at 1280px, while
  // the outer scroller still handles narrower viewports.
  it('sizes the five desktop lanes to fit the scroller without inner overflow', async () => {
    mockedMedia.mockReturnValue(false);
    mockedList.mockResolvedValue([baseItem({ id: 'k-1', title: 'One' })] as never);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = ui(qc);

    await screen.findByTestId('lane-TODO');
    const grid = container.querySelector('.kanban > div.grid') as HTMLElement;
    expect(grid).not.toBeNull();
    expect(grid.className).toContain('grid-cols-1');
    expect(grid.className).toContain('sm:grid-cols-2');
    expect(grid.className).toContain('lg:grid-cols-5');
    expect(grid.className).toContain('min-w-0');
    expect(grid.className).toContain('gap-2.5');
    expect(grid.className).not.toContain('minmax(');
    // Columns can shrink (min-w-0) instead of forcing horizontal overflow.
    for (const key of ['BACKLOG', 'TODO', 'IN_PROGRESS', 'REVIEW', 'DONE']) {
      expect(screen.getByTestId(`lane-${key}`)).toHaveClass('min-w-0');
    }
  });
});

describe('KanbanBoard C composition and focus continuity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCtx = { lastMessage: null, isConnected: false };
    vi.mocked(listKanbanItems).mockImplementation(() => Promise.resolve(kanbanData) as never);
  });

  const renderBoard = async (data: KanbanItem[]) => {
    kanbanData = data;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const utils = ui(qc);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    return utils;
  };

  const flushDragState = async () => {
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };

  it('renders lanes and cards on C Card surfaces while keeping their test hooks', async () => {
    const { container } = await renderBoard([baseItem({ status: 'REVIEW' })]);

    const lane = screen.getByTestId('lane-REVIEW');
    expect(lane).toHaveAttribute('data-col', 'REVIEW');
    expect(lane).toHaveAttribute('data-slot', 'card');
    expect(lane).toHaveClass('min-w-0');
    // Retained only as the E2E selector hook; the `.col-k` paint is retired by
    // the coordinator with this packet.
    expect(lane).toHaveClass('col-k');

    const card = container.querySelector('[data-card="k-1"]') as HTMLElement;
    expect(card).toHaveClass('card');
    // multi-agent-lifecycle.spec.ts counts `.kanban-card` nodes on the board.
    expect(card).toHaveClass('kanban-card');
    expect(card).toHaveAttribute('data-slot', 'card');
    const title = card.querySelector('.t') as HTMLElement;
    expect(title).toHaveClass('break-words');
  });

  it('keeps keyboard focus on the moved card opener after a confirmed drop', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    vi.mocked(transitionKanbanItem).mockResolvedValue(baseItem({ status: 'IN_PROGRESS' }));
    const { container } = await renderBoard([baseItem()]);
    // The refetch after the authoritative transition returns the card in its
    // new lane, exactly like the server would.
    kanbanData = [baseItem({ status: 'IN_PROGRESS' })];

    const card = container.querySelector('[data-card="k-1"]') as HTMLElement;
    fireEvent.dragStart(card);
    await flushDragState();
    const lane = screen.getByTestId('lane-IN_PROGRESS');
    fireEvent.dragOver(lane);
    fireEvent.drop(lane);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Open task Test task' })).toHaveFocus(),
    );
  });

  it('returns focus to the board heading when a denied card leaves the board', async () => {
    const { transitionKanbanItem } = await import('../../api/kanban');
    vi.mocked(transitionKanbanItem).mockResolvedValue(baseItem({ status: 'CANCELLED' }));
    await renderBoard([baseItem({ id: 'k-gone', status: 'REVIEW', pendingAskCount: 1 })]);
    kanbanData = [];

    await userEvent.click(screen.getByLabelText('Quick deny'));

    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 2, name: /kanban board/i })).toHaveFocus(),
    );
  });

  it('uses the shared field and a native priority radiogroup in the new-task editor', async () => {
    await renderBoard([]);
    act(() => { screen.getByRole('button', { name: /\+ new item/i }).click(); });

    const dialog = screen.getByRole('dialog', { name: 'New task' });
    expect(dialog.querySelectorAll('[data-slot="field"]').length).toBeGreaterThanOrEqual(3);
    expect(dialog.querySelector('[data-slot="input"]')).not.toBeNull();
    expect(dialog.querySelector('[data-slot="textarea"]')).not.toBeNull();
    // The row class is retained as the hosted-spec hook; the priority control is
    // now a native radiogroup rather than the retired `.priority-seg` buttons.
    expect(dialog.querySelectorAll('.kanban-form-row')).toHaveLength(4);
    expect(dialog.querySelector('.priority-seg')).toBeNull();

    const low = within(dialog).getByRole('radio', { name: 'LOW' });
    await userEvent.click(low);
    expect(low).toBeChecked();
  });
});

describe('KanbanBoard named keyboard card opener', () => {
  beforeEach(() => {
    mockCtx = { lastMessage: null, isConnected: false };
    kanbanData = [baseItem({ id: 'k-open', title: 'Keyboard me', status: 'TODO' })];
    vi.mocked(listKanbanItems).mockImplementation(() => Promise.resolve(kanbanData) as never);
  });

  it('opens from the named button with Enter, and not from the card body', async () => {
    const received: Array<Record<string, unknown>> = [];
    const listener = (e: Event) => received.push((e as CustomEvent).detail);
    window.addEventListener('act:open-task-drawer', listener);
    try {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { container } = ui(qc);
      await act(async () => { await new Promise((r) => setTimeout(r, 30)); });

      const card = container.querySelector('[data-card="k-open"]') as HTMLElement;
      expect(card).not.toBeNull();
      act(() => { card.click(); });
      expect(received).toHaveLength(0);

      const opener = screen.getByRole('button', { name: 'Open task Keyboard me' });
      opener.focus();
      await userEvent.keyboard('{Enter}');
      expect(received).toHaveLength(1);
      expect(received[0]).toEqual({ itemId: 'k-open' });
    } finally {
      window.removeEventListener('act:open-task-drawer', listener);
    }
  });
});
