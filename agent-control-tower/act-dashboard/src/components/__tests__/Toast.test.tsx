import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { WsEvent } from '../../types';
import { routeForNotificationType } from '../../utils/notificationRoutes';
import { Toast } from '../Toast';

// The Toast reads the shared WebSocket context from Layout. Swap it for a
// test context fed by a stateful stub that mirrors useWebSocket exactly:
// every emitted frame updates `lastMessage` AND fans out to `subscribe`
// handlers in the same tick, so React batching/coalescing behaves like the
// real provider (see the burst regression test below).
interface TestWsCtx {
  lastMessage: WsEvent | null;
  isConnected: boolean;
  send: (data: string) => void;
  subscribe: (handler: (e: WsEvent) => void) => { unsubscribe: () => void };
}

const TestWsContext = createContext<TestWsCtx>({
  lastMessage: null,
  isConnected: false,
  send: () => {},
  subscribe: () => ({ unsubscribe: () => {} }),
});

vi.mock('../Layout', () => ({
  useWebSocketContext: () => useContext(TestWsContext),
}));

// UX-01 separation: dismissing a local summary must never touch the persisted
// read APIs the notification centre owns. Mocking the module (rather than only
// asserting on rendered output) keeps that guard in place if the Toast ever
// starts importing the client.
vi.mock('../../api/ariaNotifications', () => ({
  getUnreadCount: vi.fn(),
  listNotifications: vi.fn(),
  markRead: vi.fn(),
  markAllRead: vi.fn(),
}));

import { markAllRead, markRead } from '../../api/ariaNotifications';

// Set by the mounted stub; emitting mirrors one ws.onmessage frame.
let pushEvent: (e: WsEvent) => void = () => {};

function WsStubProvider({ children }: { children: React.ReactNode }) {
  const [lastMessage, setLastMessage] = useState<WsEvent | null>(null);
  const handlersRef = useRef(new Set<(e: WsEvent) => void>());
  const subscribe = useCallback((handler: (e: WsEvent) => void) => {
    handlersRef.current.add(handler);
    return {
      unsubscribe: () => {
        handlersRef.current.delete(handler);
      },
    };
  }, []);
  useEffect(() => {
    pushEvent = (event: WsEvent) => {
      setLastMessage(event);
      handlersRef.current.forEach((h) => h(event));
    };
    return () => {
      pushEvent = () => {};
    };
  }, []);
  return (
    <TestWsContext.Provider
      value={{ lastMessage, isConnected: true, send: () => {}, subscribe }}
    >
      {children}
    </TestWsContext.Provider>
  );
}

/** Emit frames like the socket does: all frames share one React tick. */
function emit(...events: WsEvent[]) {
  act(() => {
    for (const e of events) pushEvent(e);
  });
}

// Toast calls useNavigate (it mounts inside the app's BrowserRouter via
// Layout), so every render must supply a Router context.
function inRouter(ui: React.ReactElement) {
  return <MemoryRouter initialEntries={['/']}>{ui}</MemoryRouter>;
}

function renderToast() {
  return render(
    inRouter(
      <WsStubProvider>
        <Toast />
      </WsStubProvider>,
    ),
  );
}

function LocationTracker({ paths }: { paths: string[] }) {
  const location = useLocation();
  paths.push(location.pathname);
  return null;
}

describe('Toast', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders nothing when no event has arrived', () => {
    const { container } = renderToast();
    expect(container).toBeEmptyDOMElement();
  });

  it('renders each toast inside a token card surface', () => {
    renderToast();
    emit({ type: 'run.completed', payload: {}, timestamp: 't1' });

    const message = screen.getByText('Run Completed');
    expect(message.closest('[data-slot="card"]')).not.toBeNull();
  });

  it('pads the toast content row so the title clears the card border', () => {
    renderToast();
    emit({ type: 'run.completed', payload: { status: 'FAILED' }, timestamp: 't1' });

    const card = screen.getByText('Run Failed').closest('.toast-item') as HTMLElement;
    const row = card.firstElementChild as HTMLElement;
    expect(row).toHaveClass('px-3.5', 'items-center', 'justify-between');
  });

  it('shows a human-readable label without the raw event type for noteworthy events', () => {
    renderToast();
    emit({ type: 'run.completed', payload: { status: 'FAILED' }, timestamp: 't1' });

    expect(screen.getByText('Run Failed')).toBeInTheDocument();
    // The machine-oriented event type must never be surfaced to users.
    expect(screen.queryByText('run.completed')).not.toBeInTheDocument();
  });

  // Regression (observability-live, CI shard 2): a run's lifecycle frames
  // (run.started, kanban.*, run.completed, aria.notification) arrive in one
  // burst within ~30ms. The Toast used to read only `lastMessage`; when React
  // coalesced the burst into one render, the toast-worthy frame was never
  // observed and no toast appeared. Consuming `subscribe` delivers every
  // frame regardless of render batching.
  it('shows the Run Failed toast when the run lifecycle arrives as one burst', () => {
    renderToast();
    emit(
      { type: 'run.started', payload: {}, timestamp: 't0' },
      { type: 'kanban.created', payload: {}, timestamp: 't1' },
      { type: 'run.iteration', payload: {}, timestamp: 't2' },
      { type: 'kanban.transitioned', payload: {}, timestamp: 't3' },
      { type: 'aria.notification', payload: { id: 'n-1', title: 'Run failed' }, timestamp: 't4' },
      { type: 'run.completed', payload: { status: 'FAILED' }, timestamp: 't5' },
      { type: 'kanban.transitioned', payload: {}, timestamp: 't6' },
    );

    expect(screen.getByText('Run Failed')).toBeInTheDocument();
    expect(screen.getByText('Run failed')).toBeInTheDocument();
  });

  // UX-6: approval expiry used to be completely silent to the operator. The
  // backend now broadcasts approval.expired, and it must surface as a toast
  // with an operator-readable label — never the raw event type.
  it('toasts approval.expired with a human-readable label', () => {
    renderToast();
    emit({ type: 'approval.expired', payload: { approvalId: 'a-1' }, timestamp: 't1' });

    expect(screen.getByText('Approval Expired')).toBeInTheDocument();
    expect(screen.queryByText('approval.expired')).not.toBeInTheDocument();
  });

  it.each(['run.started', 'kanban.created', 'kanban.transitioned', 'run.iteration'])(
    'does not toast internal lifecycle event %s',
    (type) => {
      const { container } = renderToast();
      emit({ type, payload: {}, timestamp: 't1' });
      expect(container).toBeEmptyDOMElement();
    },
  );

  it('does not toast unknown event types', () => {
    const { container } = renderToast();
    emit({ type: 'custom.event', payload: {}, timestamp: 't1' });
    expect(container).toBeEmptyDOMElement();
  });

  it('shows the item name in Knowledge Approved and Knowledge Retired toast bodies', () => {
    renderToast();
    emit(
      { type: 'knowledge.approved', payload: { knowledgeId: 'k-1', name: 'Deploy Playbook', type: 'PROCEDURE' }, timestamp: 't1' },
      { type: 'knowledge.retired', payload: { knowledgeId: 'k-2', name: 'Old Runbook' }, timestamp: 't2' },
    );

    const approved = screen.getByText('Knowledge Approved').closest('.toast-item') as HTMLElement;
    expect(approved).toHaveTextContent('Deploy Playbook');
    const retired = screen.getByText('Knowledge Retired').closest('.toast-item') as HTMLElement;
    expect(retired).toHaveTextContent('Old Runbook');
  });

  it('gives knowledge lifecycle toasts a meaningful fallback detail when the name is absent', () => {
    renderToast();
    emit({ type: 'knowledge.approved', payload: {}, timestamp: 't1' });

    const approved = screen.getByText('Knowledge Approved').closest('.toast-item') as HTMLElement;
    expect(approved).toHaveTextContent('A knowledge item was approved.');
  });

  it('renders aria.notification events with their title and a View action', () => {
    renderToast();
    emit({
      type: 'aria.notification',
      payload: { id: 'n-1', title: 'Build finished', type: 'report.generated' },
      timestamp: 't1',
    });

    expect(screen.getByText('Build finished')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View' })).toBeInTheDocument();
  });

  // Non-aria toasts (approval.requested, run.completed, ...) were appended with
  // no action at all, so an approval toast could not be clicked through even
  // though its event type maps to a route. It must offer the same View action
  // as the aria.notification branch.
  it('offers a View action on an approval.requested toast', () => {
    renderToast();
    emit({ type: 'approval.requested', payload: { runId: 'r1' }, timestamp: 't1' });

    expect(screen.getByRole('button', { name: 'View' })).toBeInTheDocument();
  });

  // Rendering the button proves nothing about where it goes: a wrong-route
  // regression (e.g. a resurrected '/approvals' page) would still pass the
  // assertion above. Start away from the target route and click for real, so
  // only an actual navigate() to the mapped route satisfies the assertion.
  it('View on an approval.requested toast navigates to the route the map resolves', () => {
    const paths: string[] = [];
    render(
      <MemoryRouter initialEntries={['/runs']}>
        <WsStubProvider>
          <Toast />
          <LocationTracker paths={paths} />
        </WsStubProvider>
      </MemoryRouter>,
    );
    emit({ type: 'approval.requested', payload: { runId: 'r1' }, timestamp: 't1' });

    fireEvent.click(screen.getByRole('button', { name: 'View' }));

    // approval.requested => the overview, where the Kanban Review column is the
    // single HITL surface (there is no approvals page anymore).
    expect(routeForNotificationType('approval.requested')).toBe('/');
    expect(paths[paths.length - 1]).toBe(routeForNotificationType('approval.requested'));
  });

  it('uses a default title when the notification payload has none', () => {
    renderToast();
    emit({ type: 'aria.notification', payload: { id: 'n-2' }, timestamp: 't1' });

    expect(screen.getByText('Notification')).toBeInTheDocument();
  });

  it('deduplicates aria.notification events by notification id', () => {
    renderToast();
    emit({
      type: 'aria.notification',
      payload: { id: 'dup-1', title: 'Once only' },
      timestamp: 't1',
    });
    expect(screen.getAllByText('Once only')).toHaveLength(1);

    // same notification id arrives again as a new event object
    emit({
      type: 'aria.notification',
      payload: { id: 'dup-1', title: 'Once only' },
      timestamp: 't2',
    });
    expect(screen.getAllByText('Once only')).toHaveLength(1);
    // Grouping must not count a duplicate delivery as another notification.
    expect(document.querySelector('[data-toast-group]')).toHaveAttribute('data-toast-count', '1');
  });

  it('requires manual dismissal instead of expiring a summary', () => {
    renderToast();
    emit({ type: 'run.completed', payload: { status: 'COMPLETED' }, timestamp: 't1' });
    act(() => vi.advanceTimersByTime(60_000));
    expect(screen.getByText('Run Completed')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Run Completed' }));
    expect(screen.queryByText('Run Completed')).not.toBeInTheDocument();
  });

  // Review P2-1: failures arrive as run.completed with payload.status, so the
  // label must reflect the terminal status instead of always saying Completed.
  it('labels run.completed with FAILED status as Run Failed', () => {
    renderToast();
    emit({ type: 'run.completed', payload: { status: 'FAILED' }, timestamp: 't1' });

    expect(screen.getByText('Run Failed')).toBeInTheDocument();
    expect(screen.queryByText('Run Completed')).not.toBeInTheDocument();
  });

  it('toasts a direct run.failed event with the Run Failed label', () => {
    renderToast();
    emit({ type: 'run.failed', payload: { runId: 'r-direct' }, timestamp: 't1' });

    expect(screen.getByText('Run Failed')).toBeInTheDocument();
    expect(screen.queryByText('run.failed')).not.toBeInTheDocument();
  });

  it('deduplicates identical Run Failed toasts for the same run within a short window', () => {
    renderToast();
    const failure = { type: 'run.completed', payload: { status: 'FAILED', runId: 'r-dup' }, timestamp: 't1' };
    emit(failure);

    expect(screen.getAllByText('Run Failed')).toHaveLength(1);
    const group = document.querySelector('[data-toast-group]');
    expect(group).toHaveAttribute('data-toast-count', '1');

    // A duplicate frame for the same run moments later must neither stack a
    // second card nor inflate the count.
    act(() => vi.advanceTimersByTime(250));
    emit({ ...failure, timestamp: 't2' });

    expect(screen.getAllByText('Run Failed')).toHaveLength(1);
    expect(document.querySelectorAll('[data-toast-group]')).toHaveLength(1);
    expect(document.querySelector('[data-toast-group]')).toHaveAttribute('data-toast-count', '1');
  });

  it('folds the run-failure notification into the Run Failed toast instead of stacking two error cards', () => {
    renderToast();
    emit(
      { type: 'run.completed', payload: { status: 'FAILED', runId: 'r-dup' }, timestamp: 't1' },
      {
        type: 'aria.notification',
        payload: {
          id: 'n-fail',
          type: 'run.failed',
          title: 'Run failed',
          resourceType: 'RUN',
          resourceId: 'r-dup',
        },
        timestamp: 't2',
      },
    );

    expect(screen.getAllByText('Run Failed')).toHaveLength(1);
    expect(document.querySelectorAll('[data-toast-group]')).toHaveLength(1);
  });

  it('toasts the housekeeping completion audit event with a human label', () => {
    renderToast();
    emit({ type: 'audit.HOUSEKEEPING_EXECUTED', payload: {}, timestamp: 't1' });

    expect(screen.getByText('Housekeeping Executed')).toBeInTheDocument();
    expect(screen.queryByText('audit.HOUSEKEEPING_EXECUTED')).not.toBeInTheDocument();
  });

  // The View button on aria.notification toasts must actually navigate to the
  // resource route (previously it only console.logged). Payload shape mirrors
  // the backend: fine-grained `type` + coarse `resourceType` (NotificationDto).
  it('navigates to the resource route when View is clicked on an aria.notification', () => {
    const paths: string[] = [];
    render(
      inRouter(
        <WsStubProvider>
          <Toast />
          <LocationTracker paths={paths} />
        </WsStubProvider>,
      ),
    );
    emit({
      type: 'aria.notification',
      payload: {
        id: 'n-nav-1',
        title: 'Report ready',
        type: 'report.generated',
        resourceType: 'REPORT',
      },
      timestamp: 't1',
    });

    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    expect(paths).toContain('/reports');
  });

  it('does not offer View when the notification type has no mapped route', () => {
    const paths: string[] = [];
    render(
      inRouter(
        <WsStubProvider>
          <Toast />
          <LocationTracker paths={paths} />
        </WsStubProvider>,
      ),
    );
    emit({
      type: 'aria.notification',
      payload: { id: 'n-nav-2', title: 'Daily brief', type: 'brief', resourceType: '' },
      timestamp: 't1',
    });

    // Task 8: no action whose click would be a no-op — the toast renders, the
    // View button does not, and the route never changes.
    expect(screen.getByText('Daily brief')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View' })).not.toBeInTheDocument();
    expect(paths).toEqual(['/']);
  });

  // The coarse resourceType (RUN/APPROVAL/KNOWLEDGE/REPORT) carried by every
  // notification is deliberately NOT a routing key — only the fine-grained
  // `type` field maps to routes. Keying on resourceType was the original bug:
  // the fine-grained keys never matched, so View was a silent no-op.
  it('does not offer View when only the coarse resourceType is present', () => {
    const paths: string[] = [];
    render(
      inRouter(
        <WsStubProvider>
          <Toast />
          <LocationTracker paths={paths} />
        </WsStubProvider>,
      ),
    );
    emit({
      type: 'aria.notification',
      payload: { id: 'n-nav-3', title: 'Build finished', resourceType: 'REPORT' },
      timestamp: 't1',
    });

    expect(screen.getByText('Build finished')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View' })).not.toBeInTheDocument();
    expect(paths).toEqual(['/']);
  });
});

// ---------------------------------------------------------------------------
// UX-01: summaries are manual and bounded. No expiry timers and no countdown;
// finite groups keyed by semantic kind + destination; focus-safe bursts; an
// explicit "More notifications" disclosure; dismiss is local, not mark-read.
// ---------------------------------------------------------------------------

describe('Toast summaries (UX-01)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('is a polite live region and never expires a summary on its own', () => {
    renderToast();
    emit({ type: 'approval.requested', payload: { n: 1 }, timestamp: 't1' });
    const stack = screen.getByRole('status');
    expect(stack).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByText('Approval Needed')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(10 * 60_000);
    });

    // No timer, no countdown: only the operator's Dismiss clears a summary.
    expect(screen.getByText('Approval Needed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dismiss Approval Needed' })).toBeInTheDocument();
  });

  it('aggregates a hundred same-kind events into one counted summary', () => {
    renderToast();
    emit(
      ...Array.from({ length: 100 }, (_, i) => ({
        type: 'run.completed',
        payload: { status: 'COMPLETED', n: i },
        timestamp: `t${i}`,
      })),
    );

    expect(screen.getAllByText('Run Completed')).toHaveLength(1);
    expect(screen.getByText('100')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-toast-group]')).toHaveLength(1);
    expect(document.querySelector('[data-toast-group]')).toHaveAttribute('data-toast-count', '100');
  });

  it('groups a hundred unknown fine-grained notifications into one Other summary', () => {
    renderToast();
    emit(
      ...Array.from({ length: 100 }, (_, i) => ({
        type: 'aria.notification',
        payload: { id: `unknown-${i}`, title: `Note ${i}`, type: 'mystery.event' },
        timestamp: `t${i}`,
      })),
    );

    // One finite Other summary retaining the latest safe title and a count —
    // never an unlimited group key minted from the unknown payload type.
    expect(screen.getAllByText('Other notifications')).toHaveLength(1);
    expect(screen.getByText('Note 99')).toBeInTheDocument();
    expect(screen.getByText('100')).toBeInTheDocument();
    expect(screen.queryByText('mystery.event')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View' })).not.toBeInTheDocument();
  });

  it('groups by the fine-grained payload type rather than the coarse resourceType', () => {
    renderToast();
    emit(
      {
        type: 'aria.notification',
        payload: { id: 'coarse-1', title: 'Report ready', type: 'report.generated', resourceType: 'RUN' },
        timestamp: 't1',
      },
      {
        type: 'aria.notification',
        payload: { id: 'coarse-2', title: 'Knowledge queued', type: 'knowledge.submitted', resourceType: 'RUN' },
        timestamp: 't2',
      },
    );

    // Same coarse resourceType, different fine-grained kinds => two summaries
    // with their own destinations, not one coarse-category bucket.
    expect(screen.getByText('Report Generated')).toBeInTheDocument();
    expect(screen.getByText('Knowledge Submitted')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-toast-group]')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'View' })).toHaveLength(2);
  });

  it('keeps the focused summary text and View control stable during a burst', () => {
    renderToast();
    emit({ type: 'run.completed', payload: { status: 'COMPLETED' }, timestamp: 't1' });
    const view = screen.getByRole('button', { name: 'View' });
    act(() => {
      view.focus();
    });

    // The burst updates the same summary while its View control holds focus.
    emit(
      { type: 'run.completed', payload: { status: 'FAILED' }, timestamp: 't2' },
      { type: 'run.completed', payload: { status: 'FAILED' }, timestamp: 't3' },
    );

    // Text and control are not replaced under the focused operator; the count
    // aggregates the COMPLETED event and the first FAILED, while the duplicate
    // identical Run Failed frame is deduplicated.
    expect(screen.getByText('Run Completed')).toBeInTheDocument();
    expect(screen.queryByText('Run Failed')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View' })).toBe(view);
    expect(view).toHaveFocus();
    expect(document.querySelector('[data-toast-group]')).toHaveAttribute('data-toast-count', '2');

    // Focus leaves the group: the latest safe text is applied to the same card.
    act(() => {
      view.blur();
    });
    expect(screen.getByText('Run Failed')).toBeInTheDocument();
    expect(screen.queryByText('Run Completed')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View' })).toBe(view);
  });

  // TOAST-1: the stack is bounded to three visible groups so it cannot grow
  // over page controls; the rest stay behind the explicit disclosure.
  it('shows at most three summary groups and reveals the rest through More notifications', () => {
    renderToast();
    emit(
      { type: 'run.completed', payload: {}, timestamp: 't0' },
      { type: 'approval.requested', payload: {}, timestamp: 't1' },
      { type: 'approval.decided', payload: {}, timestamp: 't2' },
      { type: 'approval.expired', payload: {}, timestamp: 't3' },
      { type: 'knowledge.submitted', payload: {}, timestamp: 't4' },
      { type: 'knowledge.approved', payload: {}, timestamp: 't5' },
      { type: 'report.generated', payload: {}, timestamp: 't6' },
    );

    expect(document.querySelectorAll('[data-toast-group]')).toHaveLength(3);
    expect(screen.queryByText('Approval Expired')).not.toBeInTheDocument();
    expect(screen.queryByText('Knowledge Approved')).not.toBeInTheDocument();
    expect(screen.queryByText('Report Generated')).not.toBeInTheDocument();

    const more = screen.getByRole('button', { name: 'More notifications' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    // The stack is pointer-events-none; the disclosure must opt back in or it
    // is unclickable on the rendered page.
    expect(more).toHaveClass('pointer-events-auto');
    fireEvent.click(more);

    const fewer = screen.getByRole('button', { name: 'Fewer notifications' });
    expect(fewer).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelectorAll('[data-toast-group]')).toHaveLength(7);
    expect(screen.getByText('Knowledge Approved')).toBeInTheDocument();
    expect(screen.getByText('Report Generated')).toBeInTheDocument();

    fireEvent.click(fewer);
    expect(document.querySelectorAll('[data-toast-group]')).toHaveLength(3);
    expect(screen.queryByText('Knowledge Approved')).not.toBeInTheDocument();
  });

  it('anchors the stack bottom-left clear of the Aria panel and above the fold', () => {
    const { container } = renderToast();
    emit({ type: 'run.completed', payload: {}, timestamp: 't1' });

    const stack = container.querySelector('.toast-container') as HTMLElement;
    expect(stack).toHaveClass(
      'pointer-events-none',
      'fixed',
      'bottom-24',
      'left-3',
      'z-40',
      'w-[calc(100vw-1.5rem)]',
      'max-w-sm',
      'flex-col',
      'items-start',
      'md:bottom-5',
      'md:left-[17rem]',
    );
    const card = container.querySelector('.toast-item') as HTMLElement;
    expect(card).toHaveClass(
      'w-full',
      'bg-card',
      'text-card-foreground',
      'border',
      'border-border',
      'shadow-lg',
    );
  });

  it('omits a detail line that only repeats the title in different case', () => {
    renderToast();
    emit({
      type: 'aria.notification',
      payload: { id: 'n-same', type: 'run.failed', title: 'Run failed' },
      timestamp: 't1',
    });

    expect(screen.getAllByText(/run failed/i)).toHaveLength(1);
    expect(document.querySelector('.toast-detail')).toBeNull();
  });

  it('caps the remembered notification ids while still showing the newest', () => {
    const { container } = renderToast();
    emit(
      ...Array.from({ length: 205 }, (_, i) => ({
        type: 'aria.notification',
        payload: { id: `cap-${i}`, title: `Note ${i}`, type: 'mystery.event' },
        timestamp: `t${i}`,
      })),
    );

    expect(screen.getByText('Note 204')).toBeInTheDocument();
    expect(screen.getByText('205')).toBeInTheDocument();
    expect(container.querySelector('.toast-container')).not.toBeNull();
  });

  it('keeps the container click-through, cards clickable, and offers Clear all', () => {
    const { container } = renderToast();
    emit(
      { type: 'run.completed', payload: {}, timestamp: 't0' },
      { type: 'approval.requested', payload: {}, timestamp: 't1' },
    );

    const stack = container.querySelector('.toast-container') as HTMLElement;
    expect(stack).toHaveClass('pointer-events-none');
    const card = container.querySelector('.toast-item') as HTMLElement;
    expect(card).toHaveClass('pointer-events-auto');

    // Top-level controls in the click-through stack opt back in like the cards.
    const clearAll = container.querySelector('.toast-clear-all') as HTMLElement;
    expect(clearAll).toHaveClass('pointer-events-auto');

    // Clear all empties the local stack without touching persisted read state.
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(document.querySelectorAll('[data-toast-group]')).toHaveLength(0);
    expect(markRead).not.toHaveBeenCalled();
    expect(markAllRead).not.toHaveBeenCalled();
  });

  it('dismisses a local summary without marking persisted notifications read', () => {
    renderToast();
    emit({
      type: 'aria.notification',
      payload: { id: 'n-dismiss', title: 'Report ready', type: 'report.generated' },
      timestamp: 't1',
    });
    expect(screen.getByText('Report ready')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Report Generated' }));

    expect(screen.queryByText('Report ready')).not.toBeInTheDocument();
    expect(screen.queryByText('Report Generated')).not.toBeInTheDocument();
    // Dismiss is local: the authoritative read state belongs to the bell/API.
    expect(markRead).not.toHaveBeenCalled();
    expect(markAllRead).not.toHaveBeenCalled();
  });

  it('renders only safe text, never a raw payload structure', () => {
    renderToast();
    emit({
      type: 'aria.notification',
      payload: { id: 'n-obj', title: { nested: 'value' }, type: 'report.generated' },
      timestamp: 't1',
    });

    // Non-string producer data falls back to the static default instead of
    // being stringified into operator-facing copy.
    expect(screen.getByText('Report Generated')).toBeInTheDocument();
    expect(screen.getByText('Notification')).toBeInTheDocument();
    expect(screen.queryByText(/nested/)).not.toBeInTheDocument();
  });

  it('renders no View action for an unmapped notification type', () => {
    const paths: string[] = [];
    render(
      inRouter(
        <WsStubProvider>
          <Toast />
          <LocationTracker paths={paths} />
        </WsStubProvider>,
      ),
    );
    emit({
      type: 'aria.notification',
      payload: { id: 'n-2', title: 'Daily brief', type: 'brief' },
      timestamp: 't1',
    });

    // Unknown fine-grained kinds share the Other summary, with no fake action.
    expect(screen.getByText('Other notifications')).toBeInTheDocument();
    expect(screen.getByText('Daily brief')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View' })).not.toBeInTheDocument();
    expect(paths).toEqual(['/']);
  });
});
