import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ActivityTimeline from '../ActivityTimeline';
import type { ActivityEvent } from '../../types';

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

function renderTimeline() {
  const queryClient = new QueryClient({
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

  it('renders the shared em-dash placeholder for unparseable timestamps', async () => {
    getActivity.mockResolvedValue([makeEvent({ timestamp: 'not-a-date' })]);
    renderTimeline();

    expect(await screen.findByText('—')).toBeInTheDocument();
  });

  it('applies variant classes for approval and failed-run events', async () => {
    getActivity.mockResolvedValue([
      makeEvent({ resourceType: 'approval', action: 'approve_requested', resourceId: 'ap111111' }),
      makeEvent({ resourceType: 'run', action: 'failed', resourceId: 'rn222222' }),
      makeEvent({ resourceType: 'knowledge', action: 'submitted', resourceId: 'kn333333' }),
    ]);
    const { container } = renderTimeline();

    await screen.findByText(/Approval · approve requested/);
    expect(container.querySelector('.ev.app')).not.toBeNull();
    expect(container.querySelector('.ev.blk')).not.toBeNull();
    expect(container.querySelector('.ev.qa')).not.toBeNull();
    expect(screen.queryByText(/ap111111/)).not.toBeInTheDocument();
    expect(screen.queryByText(/rn222222/)).not.toBeInTheDocument();
    expect(screen.queryByText(/kn333333/)).not.toBeInTheDocument();
  });

  it('caps the timeline at the 10 most recent events', async () => {
    getActivity.mockResolvedValue(
      Array.from({ length: 15 }, (_, i) => makeEvent({ resourceId: `event-${i}-padding` })),
    );
    const { container } = renderTimeline();

    await screen.findAllByText(/Run · started/);
    expect(container.querySelectorAll('.ev')).toHaveLength(10);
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
