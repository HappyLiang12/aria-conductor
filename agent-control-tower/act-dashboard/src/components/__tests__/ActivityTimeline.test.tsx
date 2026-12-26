import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ActivityTimeline from '../ActivityTimeline';
import type { ActivityEvent } from '../../types';
import { formatTimestamp } from '../../utils/formatTime';

vi.mock('../../api/dashboard', () => ({
  getRecentActivity: vi.fn(),
}));

let mockCtx: { lastMessage: import('../../types').WsEvent | null; isConnected: boolean } = {
  lastMessage: null,
  isConnected: false,
};
vi.mock('../../components/Layout', () => ({
  useWebSocketContext: () => mockCtx,
}));

import { getRecentActivity } from '../../api/dashboard';

const getActivity = getRecentActivity as Mock;

function makeEvent(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    eventType: 'audit',
    resourceType: 'run',
    resourceId: 'abcdef1234567890',
    action: 'started',
    timestamp: '2026-07-25T10:30:00Z',
    ...overrides,
  };
}

function renderTimeline(qc?: QueryClient) {
  const queryClient = qc ?? new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <ActivityTimeline />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('ActivityTimeline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows a loading indicator while the query is in flight', () => {
    getActivity.mockReturnValue(new Promise(() => {}));
    renderTimeline();
    expect(screen.getByText('Loading activity…')).toBeInTheDocument();
  });

  it('shows an empty state when there are no events', async () => {
    getActivity.mockResolvedValue([]);
    renderTimeline();
    expect(await screen.findByText('No events yet — system is quiet.')).toBeInTheDocument();
  });

  it('shows an error state when the query fails', async () => {
    getActivity.mockRejectedValue(new Error('500'));
    renderTimeline();
    expect(await screen.findByText('Failed to load activity.')).toBeInTheDocument();
    // A failed first load is not a quiet system: the empty copy would be a
    // false success claim beside the error.
    expect(screen.queryByText('No events yet — system is quiet.')).not.toBeInTheDocument();
  });

  it('keeps the last known events and adds a stale notice after a failed refetch', async () => {
    getActivity
      .mockResolvedValueOnce([makeEvent({ action: 'last_known_marker' })])
      .mockRejectedValueOnce(new Error('refetch down'));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ActivityTimeline />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/last known marker/i)).toBeInTheDocument();
    await qc.refetchQueries({ queryKey: ['dashboard-activity'] });

    expect(await screen.findByTestId('state-notice-stale')).toHaveTextContent(
      /showing last known activity/i,
    );
    // Last-known rows survive the failed refresh…
    expect(screen.getByText(/last known marker/i)).toBeInTheDocument();
    // …and no first-load error or quiet "empty" copy replaces them.
    expect(screen.queryByText('Failed to load activity.')).not.toBeInTheDocument();
    expect(screen.queryByText('No events yet — system is quiet.')).not.toBeInTheDocument();
  });

  it('describes events with capitalized resource and humanized action, never the id', async () => {
    getActivity.mockResolvedValue([
      makeEvent({ resourceType: 'run', resourceId: 'abcdef1234567890', action: 'started_run' }),
    ]);
    renderTimeline();

    expect(await screen.findByText('Run · started run')).toBeInTheDocument();
    expect(screen.queryByText(/abcdef12/)).not.toBeInTheDocument();
  });

  it('truncates long details to 60 characters in the description', async () => {
    const details = 'x'.repeat(100);
    getActivity.mockResolvedValue([makeEvent({ details })]);
    renderTimeline();

    const row = await screen.findByText((text) => text.includes('— '));
    expect(row.textContent).toContain(`— ${'x'.repeat(60)}`);
    expect(row.textContent).not.toContain('x'.repeat(61));
  });

  it('drops the legacy ADK runtime epoch from created details', async () => {
    getActivity.mockResolvedValue([
      makeEvent({
        resourceType: 'agent',
        action: 'created',
        details: "Agent 'Atlas' of type ADK created",
      }),
    ]);
    renderTimeline();

    expect(await screen.findByText(/Agent 'Atlas' created/)).toBeInTheDocument();
    expect(screen.queryByText(/of type ADK/)).not.toBeInTheDocument();
  });

  it('renders the shared em-dash placeholder for unparseable timestamps', async () => {
    getActivity.mockResolvedValue([makeEvent({ timestamp: 'not-a-date' })]);
    renderTimeline();

    expect(await screen.findByText('—')).toBeInTheDocument();
  });

  it('applies a data variant for approval and failed-run events', async () => {
    getActivity.mockResolvedValue([
      makeEvent({ resourceType: 'approval', action: 'approve_requested', resourceId: 'ap111111' }),
      makeEvent({ resourceType: 'run', action: 'failed', resourceId: 'rn222222' }),
      makeEvent({ resourceType: 'knowledge', action: 'submitted', resourceId: 'kn333333' }),
    ]);
    const { container } = renderTimeline();

    await screen.findByText(/Approval · approve requested/);
    expect(container.querySelector('[data-variant="app"]')).not.toBeNull();
    expect(container.querySelector('[data-variant="blk"]')).not.toBeNull();
    expect(container.querySelector('[data-variant="qa"]')).not.toBeNull();
    // Main's sanitization contract: short correlation ids never print.
    expect(screen.queryByText(/ap111111/)).not.toBeInTheDocument();
    expect(screen.queryByText(/rn222222/)).not.toBeInTheDocument();
    expect(screen.queryByText(/kn333333/)).not.toBeInTheDocument();
  });

  it('renders the C reading hierarchy on a shared card', async () => {
    getActivity.mockResolvedValue([makeEvent()]);
    const { container } = renderTimeline();

    const heading = await screen.findByRole('heading', { level: 2, name: /activity timeline/i });
    expect(heading).toHaveClass('text-[18px]', 'leading-[26px]');
    expect(container.querySelector('[data-slot="card"]')).not.toBeNull();

    const event = await screen.findByTestId('activity-event');
    expect(event.querySelector('[data-activity-message]')).toHaveClass('break-words');
    expect(event.querySelector('[data-activity-time]')).toHaveClass(
      'text-[12px]', 'leading-[18px]', 'tabular-nums',
    );
  });

  it('caps the timeline at the 10 most recent events', async () => {
    getActivity.mockResolvedValue(
      Array.from({ length: 15 }, (_, i) => makeEvent({
        resourceId: `event-${i}-padding`,
        details: `marker-${i}`,
      })),
    );
    const { container } = renderTimeline();

    await screen.findAllByText(/Run · started/);
    expect(container.querySelectorAll('[data-testid="activity-event"]')).toHaveLength(10);
  });

  // SHELL-F11: consecutive identical events fold into one counted row with a
  // time range, and a status that repeats the action is not printed twice.
  it('collapses consecutive identical events into one counted row with a time range', async () => {
    getActivity.mockResolvedValue([
      // The audit emits uppercase action + status; both say the same thing.
      makeEvent({ action: 'COMPLETE', details: 'Run completed with status: COMPLETED', timestamp: '2026-07-25T10:36:00Z' }),
      makeEvent({ action: 'COMPLETE', details: 'Run completed with status: COMPLETED', timestamp: '2026-07-25T10:35:00Z' }),
      makeEvent({ action: 'COMPLETE', details: 'Run completed with status: COMPLETED', timestamp: '2026-07-25T10:34:00Z' }),
      makeEvent({ resourceType: 'agent', action: 'created', details: "Agent 'Atlas' of type ADK created", timestamp: '2026-07-25T10:33:00Z' }),
    ]);
    renderTimeline();

    const rows = await screen.findAllByTestId('activity-event');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute('data-count', '3');
    expect(rows[0]).toHaveTextContent('Run · COMPLETE');
    // The redundant "status COMPLETED" token is gone, not merely reworded.
    expect(rows[0]).not.toHaveTextContent(/status/i);
    expect(rows[0]).toHaveTextContent('×3');
    // The time column spans the folded events chronologically.
    expect(rows[0]).toHaveTextContent(formatTimestamp('2026-07-25T10:34:00Z'));
    expect(rows[0]).toHaveTextContent(formatTimestamp('2026-07-25T10:36:00Z'));
    expect(rows[1]).not.toHaveAttribute('data-count');
  });

  it('drops a restated status across case and verb stems, keeps a distinct status', async () => {
    getActivity.mockResolvedValue([
      makeEvent({ action: 'COMPLETE', details: 'Run completed with status: COMPLETED', timestamp: '2026-07-25T10:36:00Z' }),
      makeEvent({ action: 'COMPLETE', details: 'Run completed with status: FAILED', timestamp: '2026-07-25T10:35:00Z' }),
      makeEvent({ action: 'run_completed', details: 'Run completed with status: COMPLETE', timestamp: '2026-07-25T10:34:00Z' }),
    ]);
    renderTimeline();

    const rows = await screen.findAllByTestId('activity-event');
    expect(rows).toHaveLength(3);
    const messageOf = (row: HTMLElement) => row.querySelector('[data-activity-message]')?.textContent;
    expect(messageOf(rows[0])).toBe('Run · COMPLETE');
    // A status that differs from the action is real information: keep it.
    expect(rows[1]).toHaveTextContent('Run · COMPLETE — status FAILED');
    expect(messageOf(rows[2])).toBe('Run · run completed');
  });

  it('resolves an agent UUID in details to its cached agent name before redaction', async () => {
    const agentId = '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607';
    getActivity.mockResolvedValue([
      makeEvent({
        resourceType: 'agent',
        action: 'updated',
        details: `Agent ${agentId} updated`,
      }),
    ]);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(['agents'], [
      { id: agentId, name: 'Atlas', healthStatus: 'HEALTHY', createdAt: '2026-01-01T00:00:00Z' },
    ]);
    renderTimeline(qc);

    expect(await screen.findByText(/Agent Atlas updated/)).toBeInTheDocument();
    expect(screen.queryByText(/3f2a1b4c/)).not.toBeInTheDocument();
  });

  it('keeps the conversation affordance title when an event carries a conversation id', async () => {
    getActivity.mockResolvedValue([
      makeEvent({ action: 'complete', details: 'Run completed with status: COMPLETED', conversationId: 'conv-1', timestamp: '2026-07-25T10:36:00Z' }),
      makeEvent({ action: 'started', resourceId: 'x1', timestamp: '2026-07-25T10:30:00Z' }),
    ]);
    renderTimeline();

    const rows = await screen.findAllByTestId('activity-event');
    expect(rows[0]).toHaveAttribute('title', 'Conversation activity');
    expect(rows[1]).not.toHaveAttribute('title');
  });
});

describe('ActivityTimeline WS invalidation (S5)', () => {
  it('invalidates dashboard-activity when any WS event arrives', async () => {
    getActivity.mockResolvedValue([]);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const { rerender } = render(
      <MemoryRouter><QueryClientProvider client={qc}><ActivityTimeline /></QueryClientProvider></MemoryRouter>,
    );
    await act(async () => {});

    act(() => {
      mockCtx = { lastMessage: { type: 'run.completed', payload: { runId: 'r-1', status: 'FAILED' }, timestamp: 't' }, isConnected: true };
      rerender(<MemoryRouter><QueryClientProvider client={qc}><ActivityTimeline /></QueryClientProvider></MemoryRouter>);
    });

    expect(spy.mock.calls.some((c) => JSON.stringify(c[0]?.queryKey) === JSON.stringify(['dashboard-activity']))).toBe(true);
  });
});
