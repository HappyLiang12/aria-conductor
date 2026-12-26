import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ReactElement } from 'react';
import { render, screen, act, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AgentDrawer } from '../AgentDrawer';
import { retireAgent } from '../../api/agents';
import { listRuns, getRunProgress, cancelRun } from '../../api/runs';
import type { RunProgressEntry } from '../../api/runs';
import type { Run, WsEvent } from '../../types';

// A mutable agent-by-id resolver lets the two-agent selection fixture swap the
// served record between a-1 and a-2 without leaking a mockImplementation into
// the single-agent suites below.
const agentFixture = vi.hoisted(() => {
  const fallback = {
    id: 'a-1', name: 'SDD DEV Agent', role: 'dev', agentType: 'ADK',
    healthStatus: 'HEALTHY', description: '', model: '', provider: 'opencode',
    createdAt: '2026-01-01T00:00:00Z',
  };
  return { fallback, byId: {} as Record<string, any> };
});
vi.mock('../../api/agents', () => ({
  getAgent: vi.fn(async (id: string) => agentFixture.byId[id] ?? agentFixture.fallback),
  retireAgent: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../api/runs', () => ({
  listRuns: vi.fn().mockResolvedValue([]),
  getRunProgress: vi.fn().mockResolvedValue([]),
  pauseRun: vi.fn().mockResolvedValue({}),
  resumeRun: vi.fn().mockResolvedValue({}),
  cancelRun: vi.fn().mockResolvedValue({}),
  injectRunMessage: vi.fn().mockResolvedValue({}),
}));

// Task 5 model: the context exposes subscribe(handler) => { unsubscribe }.
// `push` records lastMessage (legacy fold) AND dispatches to every subscribed
// handler, mirroring the real useWebSocket broadcast semantics.
type WsHandler = (e: WsEvent) => void;
let wsHandlers: WsHandler[] = [];
const mockCtx = {
  lastMessage: null as WsEvent | null,
  isConnected: false,
  subscribe: (handler: WsHandler) => {
    wsHandlers.push(handler);
    return {
      unsubscribe: () => {
        wsHandlers = wsHandlers.filter((h) => h !== handler);
      },
    };
  },
};
vi.mock('../Layout', () => ({
  useWebSocketContext: () => mockCtx,
}));
// Drawer open/agent state is mutable so D5 tests can close and reopen the
// drawer (the real DrawerContext drives this through Layout). The close handler
// is hoisted so the Task 10 focus/Escape contract can assert it fires.
const drawerState = vi.hoisted(() => ({ open: true, agentId: 'a-1' }));
const drawerFns = vi.hoisted(() => ({
  openTaskDrawer: vi.fn(),
  closeTaskDrawer: vi.fn(),
  openAgentDrawer: vi.fn(),
  closeAgentDrawer: vi.fn(),
}));
vi.mock('../DrawerContext', () => ({
  useDrawerContext: () => ({
    state: {
      agentDrawer: { open: drawerState.open, agentId: drawerState.agentId },
      taskDrawer: { open: false, itemId: null },
    },
    openTaskDrawer: drawerFns.openTaskDrawer,
    closeTaskDrawer: drawerFns.closeTaskDrawer,
    openAgentDrawer: drawerFns.openAgentDrawer,
    closeAgentDrawer: drawerFns.closeAgentDrawer,
  }),
}));

function drawerTree(qc: QueryClient) {
  return (
    <MemoryRouter>
      <QueryClientProvider client={qc}>
        <AgentDrawer />
      </QueryClientProvider>
    </MemoryRouter>
  );
}

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(drawerTree(qc));
  return { ...utils, qc };
}

/** Re-render against the SAME QueryClient (react-query cache must persist). */
function rerenderDrawer(rerender: (ui: ReactElement) => void, qc: QueryClient) {
  rerender(drawerTree(qc));
}

function push(event: WsEvent) {
  mockCtx.lastMessage = event;
  mockCtx.isConnected = true;
  for (const handler of [...wsHandlers]) handler(event);
}

describe('AgentDrawer live stream (S2)', () => {
  beforeEach(() => {
    mockCtx.lastMessage = null;
    mockCtx.isConnected = false;
    wsHandlers = [];
  });

  it('renders parsed thinking detail from run.iteration events', async () => {
    const { rerender } = ui();
    await waitFor(() => expect(screen.getByRole('button', { name: /collapse/i })).toBeInTheDocument());

    act(() => {
      push({
        type: 'run.iteration',
        payload: {
          agentId: 'a-1', iteration: 1, maxIterations: 15,
          thinking: 'Locating the step scheduler in WorkflowService',
          toolCalls: [{ name: 'bash', arguments: 'rg -n scheduler', result: '3 matches' }],
        },
        timestamp: '2026-08-29T06:00:00Z',
      });
      rerender(drawerTree(new QueryClient({ defaultOptions: { queries: { retry: false } } })));
    });

    // S2 contract: the parsed thinking must reach the screen (previously dropped).
    expect(screen.getByText(/Locating the step scheduler/)).toBeInTheDocument();
    expect(screen.getByText(/3 matches/)).toBeInTheDocument();
  });

  it('caps the stream window at 60 lines', async () => {
    const { rerender, container } = ui();
    await waitFor(() => expect(screen.getByRole('button', { name: /collapse/i })).toBeInTheDocument());
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    act(() => {
      for (let i = 0; i < 70; i++) {
        push({
          type: 'run.iteration',
          payload: { agentId: 'a-1', iteration: i, thinking: `line ${i}` },
          timestamp: `2026-08-29T06:00:${String(i % 60).padStart(2, '0')}Z`,
        });
        rerender(drawerTree(qc));
      }
    });

    const lines = container.querySelectorAll('.stream .ln');
    expect(lines.length).toBeLessThanOrEqual(60);
    expect(lines.length).toBeGreaterThan(0);
  });

  it('renders run.progress events by kind and dedupes by seq (S11)', async () => {
    const { rerender, container } = ui();
    await waitFor(() => expect(screen.getByRole('button', { name: /collapse/i })).toBeInTheDocument());

    act(() => {
      push({ type: 'run.progress', payload: { runId: 'a-1', agentId: 'a-1', kind: 'THINKING', content: 'pump thinking line', seq: 1 }, timestamp: '2026-08-29T06:00:00Z' });
      rerender(drawerTree(new QueryClient({ defaultOptions: { queries: { retry: false } } })));
    });
    expect(screen.getByText(/pump thinking line/)).toBeInTheDocument();

    act(() => {
      push({ type: 'run.progress', payload: { runId: 'a-1', agentId: 'a-1', kind: 'TOOL_CALL', content: '', toolName: 'bash', seq: 2 }, timestamp: '2026-08-29T06:00:01Z' });
      rerender(drawerTree(new QueryClient({ defaultOptions: { queries: { retry: false } } })));
    });
    expect(screen.getAllByText(/bash/).length).toBeGreaterThan(0);

    // duplicate seq must not create a second line
    const linesBefore = container.querySelectorAll('.stream .ln').length;
    act(() => {
      push({ type: 'run.progress', payload: { runId: 'a-1', agentId: 'a-1', kind: 'TOOL_CALL', content: '', toolName: 'bash', seq: 2 }, timestamp: '2026-08-29T06:00:02Z' });
      rerender(drawerTree(new QueryClient({ defaultOptions: { queries: { retry: false } } })));
    });
    expect(container.querySelectorAll('.stream .ln').length).toBe(linesBefore);
  });

  // Issue #103 growth defect (d): the pump now streams one OBSERVATION PER PART
  // CHANGE, so a growing answer arrives as two frames that share a partId and carry
  // a newer seq. The stream line is the part: it must be updated in place, never
  // duplicated, never blanked.
  it('updates one part line in place when a later frame of the same partId grows it', async () => {
    const { rerender, container } = ui();
    await waitFor(() => expect(screen.getByRole('button', { name: /collapse/i })).toBeInTheDocument());

    act(() => {
      push({ type: 'run.progress', payload: { runId: 'a-1', agentId: 'a-1', kind: 'ANSWER', partId: 'prt-1', content: 'Distributed consensus begins with Raft,', seq: 1 }, timestamp: '2026-08-29T06:00:00Z' });
      rerender(drawerTree(new QueryClient({ defaultOptions: { queries: { retry: false } } })));
    });
    expect(screen.getByText('Distributed consensus begins with Raft,')).toBeInTheDocument();

    act(() => {
      push({ type: 'run.progress', payload: { runId: 'a-1', agentId: 'a-1', kind: 'ANSWER', partId: 'prt-1', content: 'Distributed consensus begins with Raft, and Raft needs a majority.', seq: 2 }, timestamp: '2026-08-29T06:00:02Z' });
      rerender(drawerTree(new QueryClient({ defaultOptions: { queries: { retry: false } } })));
    });

    // One line for the part, showing the grown text; the opening snapshot is gone.
    expect(container.querySelectorAll('.stream .ln')).toHaveLength(1);
    expect(screen.getByText('Distributed consensus begins with Raft, and Raft needs a majority.')).toBeInTheDocument();
    expect(screen.queryByText('Distributed consensus begins with Raft,')).not.toBeInTheDocument();

    // A re-delivered identical frame (same partId AND same seq) changes nothing.
    act(() => {
      push({ type: 'run.progress', payload: { runId: 'a-1', agentId: 'a-1', kind: 'ANSWER', partId: 'prt-1', content: 'Distributed consensus begins with Raft, and Raft needs a majority.', seq: 2 }, timestamp: '2026-08-29T06:00:03Z' });
      rerender(drawerTree(new QueryClient({ defaultOptions: { queries: { retry: false } } })));
    });
    expect(container.querySelectorAll('.stream .ln')).toHaveLength(1);
  });

  it('renders an ANSWER frame as the assistant answer, distinctly from thinking (issue #103)', async () => {
    const { rerender, container } = ui();
    await waitFor(() => expect(screen.getByRole('button', { name: /collapse/i })).toBeInTheDocument());

    act(() => {
      push({ type: 'run.progress', payload: { runId: 'a-1', agentId: 'a-1', kind: 'ANSWER', content: 'Consensus needs a majority.', seq: 4 }, timestamp: '2026-08-29T06:00:03Z' });
      rerender(drawerTree(new QueryClient({ defaultOptions: { queries: { retry: false } } })));
    });

    // The answer text reaches the screen (it used to be dropped: only THINKING
    // filled the detail body), on its own affordance rather than 'think'.
    expect(screen.getByText('Consensus needs a majority.')).toBeInTheDocument();
    expect(screen.getByText('ANSWER')).toBeInTheDocument();
    expect(screen.getByText('Agent Progress · answer')).toBeInTheDocument();
    expect(container.querySelector('.stream .tag.answer')).not.toBeNull();
    expect(container.querySelectorAll('.stream .tag.think')).toHaveLength(0);
  });

  it('collapse toggle hides the stream body but keeps the header', async () => {
    const { rerender, container } = ui();
    await waitFor(() => expect(screen.getByRole('button', { name: /collapse/i })).toBeInTheDocument());

    const toggle = screen.getByRole('button', { name: /collapse/i });
    act(() => { fireEvent.click(toggle); });
    rerender(drawerTree(new QueryClient({ defaultOptions: { queries: { retry: false } } })));

    const stream = container.querySelector('.stream');
    expect(stream).not.toBeNull();
    expect(stream!.classList.contains('collapsed')).toBe(true);
    // header stays visible for re-expansion
    expect(screen.getByRole('button', { name: /expand/i })).toBeInTheDocument();
  });
});

describe('AgentDrawer backlog replay + stub removal (Task 6)', () => {
  const runningRun: Run = {
    id: 'r-1', agentId: 'a-1', status: 'RUNNING', promptSeed: 'Do the thing',
    maxIterations: 15, totalTokensUsed: 0, iterationCount: 3,
    errorMessage: null, finalOutput: null,
    createdAt: '2026-09-06T06:00:00Z', completedAt: null,
  };
  const failedRun: Run = {
    id: 'r-2', agentId: 'a-1', status: 'FAILED', promptSeed: 'Broken run',
    maxIterations: 15, totalTokensUsed: 0, iterationCount: 2,
    errorMessage: 'boom', finalOutput: null,
    createdAt: '2026-09-06T06:00:00Z', completedAt: null,
  };
  const backlog = [
    { id: 'p-1', runId: 'r-1', agentId: 'a-1', iteration: 1, kind: 'THINKING', seq: 1, content: 'thinking fragment', toolName: null, createdAt: '2026-09-06T06:00:01Z' },
    { id: 'p-2', runId: 'r-1', agentId: 'a-1', iteration: 1, kind: 'TOOL_CALL', seq: 2, content: 'shell output', toolName: 'shell_exec', createdAt: '2026-09-06T06:00:02Z' },
  ];

  beforeEach(() => {
    mockCtx.lastMessage = null;
    mockCtx.isConnected = false;
    wsHandlers = [];
    vi.mocked(listRuns).mockResolvedValue([]);
    vi.mocked(getRunProgress).mockResolvedValue([]);
  });

  it('drawer_untitledRun_showsHumanLabel_notTheRunId', async () => {
    // QA residual: the active-run heading used to fall back to the full run id.
    const runId = '3f2a9c1e-7b4d-4c8a-9e6f-1a2b3c4d5e6f';
    vi.mocked(listRuns).mockResolvedValue([{ ...runningRun, id: runId, promptSeed: '' }]);
    const { container } = ui();

    expect(await screen.findByText(/Untitled run · started/)).toBeInTheDocument();
    expect(container.textContent).not.toContain(runId);
    expect(container.textContent).not.toContain(runId.slice(0, 8));
  });

  it('drawer_showsBacklogHistory_onOpen', async () => {
    vi.mocked(listRuns).mockResolvedValue([runningRun]);
    vi.mocked(getRunProgress).mockResolvedValue(backlog);
    const { container } = ui();

    expect(await screen.findByText(/thinking fragment/)).toBeInTheDocument();
    expect(screen.getByText(/shell_exec/)).toBeInTheDocument();
    // seeded demo line must be gone
    expect(screen.queryByText(/Connected to /)).not.toBeInTheDocument();
    expect(container.querySelectorAll('.stream .ln').length).toBe(2);
  });

  it('drawer_liveFrames_append_afterBacklog', async () => {
    vi.mocked(listRuns).mockResolvedValue([runningRun]);
    vi.mocked(getRunProgress).mockResolvedValue(backlog);
    const { container } = ui();

    expect(await screen.findByText(/thinking fragment/)).toBeInTheDocument();
    expect(container.querySelectorAll('.stream .ln').length).toBe(2);

    act(() => {
      push({ type: 'run.progress', payload: { runId: 'r-1', agentId: 'a-1', kind: 'TOOL_RESULT', content: 'live output', seq: 3 }, timestamp: '2026-09-06T06:00:03Z' });
    });
    expect(await screen.findByText(/live output/)).toBeInTheDocument();
    expect(container.querySelectorAll('.stream .ln').length).toBe(3);

    // duplicate seq must be deduped, not re-rendered
    act(() => {
      push({ type: 'run.progress', payload: { runId: 'r-1', agentId: 'a-1', kind: 'TOOL_RESULT', content: 'live output', seq: 3 }, timestamp: '2026-09-06T06:00:04Z' });
    });
    expect(container.querySelectorAll('.stream .ln').length).toBe(3);
  });

  // Issue #103: the persisted/replayed ANSWER row renders on its own affordance,
  // next to the thinking row of the same run — the REST replay path uses the very
  // same kind table as the live WS fold.
  it('drawer_replaysAnAnswerRow_distinctlyFromThinking', async () => {
    const replay: RunProgressEntry[] = [
      { id: 'pa-1', runId: 'r-1', agentId: 'a-1', iteration: 1, kind: 'THINKING', seq: 1, content: 'outlining the essay', toolName: null, createdAt: '2026-09-06T06:00:01Z' },
      { id: 'pa-2', runId: 'r-1', agentId: 'a-1', iteration: 1, kind: 'ANSWER', seq: 2, content: 'Consensus needs a majority.', toolName: null, createdAt: '2026-09-06T06:00:02Z' },
    ];
    vi.mocked(listRuns).mockResolvedValue([runningRun]);
    vi.mocked(getRunProgress).mockResolvedValue(replay);
    const { container } = ui();

    expect(await screen.findByText('outlining the essay')).toBeInTheDocument();
    expect(screen.getByText('Consensus needs a majority.')).toBeInTheDocument();
    expect(screen.getByText('THINK')).toBeInTheDocument();
    expect(screen.getByText('ANSWER')).toBeInTheDocument();
    expect(screen.getByText('Agent Progress · answer')).toBeInTheDocument();
    expect(container.querySelectorAll('.stream .tag.answer')).toHaveLength(1);
    expect(container.querySelectorAll('.stream .tag.think')).toHaveLength(1);
    expect(container.querySelectorAll('.stream .ln')).toHaveLength(2);
  });

  // Lane H2 finding 3: the persisted ANSWER/THINKING row is the WHOLE observation
  // (the 200-char cut in progressToEntry predates that). The operator must be able to
  // read the stored text in the detail block; only the live WS frame is bounded.
  it('drawer_replaysALongAnswerInFull_insideTheScrollableStream', async () => {
    const longAnswer = 'A'.repeat(620) + ' ANSWER-TAIL';
    const longThinking = 'thinking: '.repeat(60) + 'THINKING-TAIL';
    const replay: RunProgressEntry[] = [
      { id: 'pl-1', runId: 'r-1', agentId: 'a-1', iteration: 1, kind: 'THINKING', seq: 1, content: longThinking, toolName: null, createdAt: '2026-09-06T06:00:01Z' },
      { id: 'pl-2', runId: 'r-1', agentId: 'a-1', iteration: 1, kind: 'ANSWER', seq: 2, content: longAnswer, toolName: null, createdAt: '2026-09-06T06:00:02Z' },
    ];
    vi.mocked(listRuns).mockResolvedValue([runningRun]);
    vi.mocked(getRunProgress).mockResolvedValue(replay);
    const { container } = ui();

    const answer = await waitFor(() => {
      const el = container.querySelector('.stream .ln-detail .answer');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    // Equality, not "contains": the rendered text IS the stored observation, whole.
    expect(answer.textContent).toBe(longAnswer);
    expect(answer.textContent!.length).toBeGreaterThan(500);
    expect(answer.textContent).toContain('ANSWER-TAIL');
    expect(container.querySelector('.stream .ln-detail .think')!.textContent).toBe(longThinking);
    // The whole block lives inside the existing fixed-height scrollable stream.
    expect(container.querySelector('.stream')).toContainElement(answer);
  });

  // Issue #103: the REST backlog is the ordered log of OBSERVATIONS, so one part that
  // grew is two rows with the same partId. The replay must therefore show the same
  // single line the live stream showed — the client merge is the only place that
  // collapses them.
  it('drawer_replaysOnePart_asOneLineCarryingItsNewestObservation', async () => {
    const replay: RunProgressEntry[] = [
      { id: 'pa-1', runId: 'r-1', agentId: 'a-1', iteration: 1, kind: 'ANSWER', seq: 1, content: 'Consensus needs', toolName: null, partId: 'prt_1', createdAt: '2026-09-06T06:00:01Z' },
      { id: 'pa-2', runId: 'r-1', agentId: 'a-1', iteration: 1, kind: 'ANSWER', seq: 2, content: 'Consensus needs a majority of the voters.', toolName: null, partId: 'prt_1', createdAt: '2026-09-06T06:00:02Z' },
      { id: 'pa-3', runId: 'r-1', agentId: 'a-1', iteration: 1, kind: 'TOOL_RESULT', seq: 3, content: '3 tests passed', toolName: 'bash', partId: 'prt_2', createdAt: '2026-09-06T06:00:03Z' },
    ];
    vi.mocked(listRuns).mockResolvedValue([runningRun]);
    vi.mocked(getRunProgress).mockResolvedValue(replay);
    const { container } = ui();

    expect(await screen.findByText('Consensus needs a majority of the voters.')).toBeInTheDocument();
    // The opening observation is not a second line, and it is not on screen either.
    expect(container.querySelectorAll('.stream .ln')).toHaveLength(2);
    expect(screen.queryByText('Consensus needs')).not.toBeInTheDocument();
    expect(container.querySelectorAll('.stream .tag.answer')).toHaveLength(1);
    expect(screen.getByText(/3 tests passed/)).toBeInTheDocument();
  });

  // Lane H: the live WS frame is bounded (500 chars + '...') while the persisted row is
  // the whole observation. A part first seen through its bounded live frame must be
  // completed by the fuller backlog row of the same part -- one line, whole text.
  it('drawer_boundedLiveFrame_thenFullerBacklogRow_rendersTheWholeTextOnce', async () => {
    const full = 'T'.repeat(700) + 'FULL-TAIL';
    const bounded = full.slice(0, 500) + '...';
    let resolveBacklog!: (v: RunProgressEntry[]) => void;
    vi.mocked(listRuns).mockResolvedValue([runningRun]);
    vi.mocked(getRunProgress).mockImplementation(
      () => new Promise<RunProgressEntry[]>((res) => { resolveBacklog = res; }),
    );
    const { container } = ui();
    await waitFor(() => expect(screen.getByRole('button', { name: /collapse/i })).toBeInTheDocument());

    // The bounded frame reaches the drawer while the backlog fetch is still in flight.
    act(() => {
      push({ type: 'run.progress', payload: { runId: 'r-1', agentId: 'a-1', kind: 'TOOL_RESULT', content: bounded, partId: 'prt-9', seq: 5 }, timestamp: '2026-09-06T06:00:05Z' });
    });
    expect(container.querySelectorAll('.stream .ln')).toHaveLength(1);

    // The backlog row of the same part is older (seq 4) but whole: it must win the text.
    await act(async () => {
      resolveBacklog([
        { id: 'p-full', runId: 'r-1', agentId: 'a-1', iteration: 1, kind: 'TOOL_RESULT', seq: 4, content: full, toolName: null, partId: 'prt-9', createdAt: '2026-09-06T06:00:04Z' },
      ]);
    });

    expect(container.querySelectorAll('.stream .ln')).toHaveLength(1);
    expect(container.querySelector('.stream .ln .ln-detail .res')!.textContent).toBe('✓ ' + full);
    expect(screen.getByText(/FULL-TAIL/)).toBeInTheDocument();
  });

  // Lane H: the bound must not erase content in the other direction either -- a newer
  // live frame that carries only the bounded prefix of a part already shown in full
  // leaves the fuller line on screen (still one line).
  it('drawer_fullFrame_thenAShorterLiveFrame_keepsTheFullerContent', async () => {
    const full = 'T'.repeat(700) + 'FULL-TAIL';
    const bounded = full.slice(0, 500) + '...';
    vi.mocked(listRuns).mockResolvedValue([]);
    vi.mocked(getRunProgress).mockResolvedValue([]);
    const { container } = ui();
    await waitFor(() => expect(screen.getByRole('button', { name: /collapse/i })).toBeInTheDocument());

    act(() => {
      push({ type: 'run.progress', payload: { runId: 'r-1', agentId: 'a-1', kind: 'TOOL_RESULT', content: full, partId: 'prt-9', seq: 4 }, timestamp: '2026-09-06T06:00:04Z' });
    });
    expect(container.querySelector('.stream .ln .ln-detail .res')!.textContent).toBe('✓ ' + full);

    act(() => {
      push({ type: 'run.progress', payload: { runId: 'r-1', agentId: 'a-1', kind: 'TOOL_RESULT', content: bounded, partId: 'prt-9', seq: 5 }, timestamp: '2026-09-06T06:00:05Z' });
    });

    expect(container.querySelectorAll('.stream .ln')).toHaveLength(1);
    expect(container.querySelector('.stream .ln .ln-detail .res')!.textContent).toBe('✓ ' + full);
  });

  it('drawer_failedRun_isNotActiveRun', async () => {
    vi.mocked(listRuns).mockResolvedValue([failedRun]);
    ui();

    await waitFor(() => expect(screen.getByText(/Idle — awaiting work/)).toBeInTheDocument());
    expect(screen.queryByText('Active Run')).not.toBeInTheDocument();
  });

  it('drawer_noPumpStubLine', async () => {
    ui();
    await waitFor(() => expect(screen.getByRole('button', { name: /collapse/i })).toBeInTheDocument());
    expect(screen.queryByText(/GET \/session\/:id\/message/)).not.toBeInTheDocument();
  });

  it('drawer_tokenBarsRemoved', async () => {
    vi.mocked(listRuns).mockResolvedValue([runningRun]);
    ui();

    // The Active Run block shows the honest iteration counter (replaces the
    // removed token/context cards); tokens are never fabricated.
    await waitFor(() => expect(screen.getByText('Iter 3 / 15')).toBeInTheDocument());
    expect(screen.queryByText('Tokens')).not.toBeInTheDocument();
    expect(screen.queryByText('Context')).not.toBeInTheDocument();
    expect(screen.queryByText(/^cap /)).not.toBeInTheDocument();
    expect(screen.queryByText(/\/ 200k/)).not.toBeInTheDocument();
  });

  // Review fix: the backlog fetch resolution must MERGE with the stream, not
  // replace it — a live frame folded mid-fetch used to be wiped and never return.
  it('drawer_liveFrame_duringBacklogFetch_notDropped', async () => {
    // Deferred promise: the backlog fetch stays pending so we can land a live
    // WS frame inside the race window deterministically.
    let resolveBacklog!: (v: RunProgressEntry[]) => void;
    vi.mocked(listRuns).mockResolvedValue([runningRun]);
    vi.mocked(getRunProgress).mockImplementation(
      () => new Promise<RunProgressEntry[]>((res) => { resolveBacklog = res; }),
    );
    const { container } = ui();
    await waitFor(() => expect(screen.getByRole('button', { name: /collapse/i })).toBeInTheDocument());

    // Live frame (seq above the backlog max) folds while the fetch is pending.
    act(() => {
      push({ type: 'run.progress', payload: { runId: 'r-1', agentId: 'a-1', kind: 'TOOL_RESULT', content: 'live during fetch', seq: 5 }, timestamp: '2026-09-06T06:00:05Z' });
    });
    expect(await screen.findByText(/live during fetch/)).toBeInTheDocument();
    expect(container.querySelectorAll('.stream .ln').length).toBe(1);

    // Backlog resolves late: it must be PREPENDED onto the live line, not
    // replace it.
    await act(async () => {
      resolveBacklog(backlog);
    });
    expect(await screen.findByText(/thinking fragment/)).toBeInTheDocument();
    expect(screen.getByText(/shell_exec/)).toBeInTheDocument();
    expect(screen.getByText(/live during fetch/)).toBeInTheDocument();
    expect(container.querySelectorAll('.stream .ln').length).toBe(3);
  });

  // Review fix: when a run completes, query invalidation makes activeRun
  // undefined — the replay id (lastRunIdRef) must keep the history on screen.
  it('drawer_completion_keepsHistory', async () => {
    vi.mocked(listRuns).mockResolvedValue([runningRun]);
    vi.mocked(getRunProgress).mockResolvedValue(backlog);
    ui();

    expect(await screen.findByText(/thinking fragment/)).toBeInTheDocument();

    // Run completes: lifecycle event invalidates the runs query; the refetched
    // list no longer holds an active run, but the stream must survive.
    vi.mocked(listRuns).mockResolvedValue([
      { ...runningRun, status: 'COMPLETED', finalOutput: 'done', completedAt: '2026-09-06T06:01:00Z' },
    ]);
    act(() => {
      push({ type: 'run.completed', payload: { runId: 'r-1', agentId: 'a-1', status: 'COMPLETED' }, timestamp: '2026-09-06T06:01:00Z' });
    });
    await waitFor(() => expect(screen.getByText(/Idle — awaiting work/)).toBeInTheDocument());
    expect(screen.getByText(/thinking fragment/)).toBeInTheDocument();
    expect(screen.getByText(/shell_exec/)).toBeInTheDocument();
  });
});

// Defect D5: the Live Activity Stream must keep — and re-seed — history for the
// agent's latest run even when that run already COMPLETED between polls.
describe('AgentDrawer completed-run history (D5)', () => {
  const completedRun: Run = {
    id: 'r-3', agentId: 'a-1', status: 'COMPLETED', promptSeed: 'Finished work',
    maxIterations: 15, totalTokensUsed: 900, iterationCount: 5,
    errorMessage: null, finalOutput: 'Delivered the thing',
    createdAt: '2026-09-06T06:04:00Z', completedAt: '2026-09-06T06:05:00Z',
  };
  const failedRun: Run = {
    id: 'r-4', agentId: 'a-1', status: 'FAILED', promptSeed: 'Broken work',
    maxIterations: 15, totalTokensUsed: 40, iterationCount: 2,
    errorMessage: 'provider exploded', finalOutput: null,
    createdAt: '2026-09-06T06:00:00Z', completedAt: '2026-09-06T06:02:00Z',
  };
  const backlog: RunProgressEntry[] = [
    { id: 'pc-1', runId: 'r-3', agentId: 'a-1', iteration: 1, kind: 'THINKING', seq: 1, content: 'historical thinking', toolName: null, createdAt: '2026-09-06T06:00:01Z' },
    { id: 'pc-2', runId: 'r-3', agentId: 'a-1', iteration: 1, kind: 'TOOL_CALL', seq: 2, content: 'historical output', toolName: 'shell_exec', createdAt: '2026-09-06T06:00:02Z' },
  ];

  beforeEach(() => {
    // Call history must not leak across tests: this describe asserts how many
    // times the backlog fetch ran.
    vi.clearAllMocks();
    mockCtx.lastMessage = null;
    mockCtx.isConnected = false;
    wsHandlers = [];
    drawerState.open = true;
    drawerState.agentId = 'a-1';
    vi.mocked(listRuns).mockResolvedValue([]);
    vi.mocked(getRunProgress).mockResolvedValue([]);
  });

  it('agentDrawer_completedRun_replaysPersistedBacklog', async () => {
    vi.mocked(listRuns).mockResolvedValue([completedRun]);
    vi.mocked(getRunProgress).mockResolvedValue(backlog);
    const { container } = ui();

    expect(await screen.findByText(/historical thinking/)).toBeInTheDocument();
    expect(screen.getByText(/shell_exec/)).toBeInTheDocument();
    expect(vi.mocked(getRunProgress)).toHaveBeenCalledWith('r-3');
    expect(container.querySelectorAll('.stream .ln').length).toBe(2);
  });

  it('agentDrawer_reopen_keepsHistoryAndReseedsBacklog', async () => {
    vi.mocked(listRuns).mockResolvedValue([completedRun]);
    vi.mocked(getRunProgress).mockResolvedValue(backlog);
    const { container, qc, rerender } = ui();
    expect(await screen.findByText(/historical thinking/)).toBeInTheDocument();
    expect(container.querySelectorAll('.stream .ln').length).toBe(2);

    // Close the drawer: the agent target stays, only `open` flips.
    drawerState.open = false;
    await act(async () => {
      rerenderDrawer(rerender, qc);
    });
    // Reopen: the buffer must survive the round-trip (it used to be wiped on
    // close) and the persisted backlog must be re-seeded on open.
    drawerState.open = true;
    await act(async () => {
      rerenderDrawer(rerender, qc);
    });

    expect(await screen.findByText(/historical thinking/)).toBeInTheDocument();
    expect(screen.getByText(/shell_exec/)).toBeInTheDocument();
    expect(container.querySelectorAll('.stream .ln').length).toBe(2);
    expect(vi.mocked(getRunProgress)).toHaveBeenCalledTimes(2);
  });

  it('agentDrawer_completedRun_showsFinalOutput', async () => {
    vi.mocked(listRuns).mockResolvedValue([completedRun]);
    ui();

    // The old gate (activeRun.status === 'COMPLETED') was unreachable because
    // activeRun only ever holds RUNNING/INITIALIZING/PAUSED.
    expect(await screen.findByText('Run Result')).toBeInTheDocument();
    expect(await screen.findByText('Delivered the thing')).toBeInTheDocument();
  });

  it('agentDrawer_failedRun_showsErrorMessage', async () => {
    vi.mocked(listRuns).mockResolvedValue([failedRun]);
    ui();

    expect(await screen.findByText('Run Failed')).toBeInTheDocument();
    expect(await screen.findByText('provider exploded')).toBeInTheDocument();
  });

  it('agentDrawer_failedRun_usesTheServedSurfaceForTheRepairAction', async () => {
    // The wording avoids every legacy text matcher: only the persisted surface
    // can produce the Configure action here.
    vi.mocked(listRuns).mockResolvedValue([{
      ...failedRun,
      errorMessage: 'The operator credential for this core is missing.',
      errorSurface: 'LLM_PROVIDERS',
      errorCode: 'RUNTIME_CREDENTIAL_NOT_CONFIGURED',
    }]);
    ui();

    expect(await screen.findByText('Run Failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Configure → LLM Providers' }))
      .toBeInTheDocument();
  });

  it('agentDrawer_replaysNewestRun_whenListIsUnsorted', async () => {
    // GET /api/v1/runs returns rows unsorted: the OLDEST run (failed) comes
    // first. The replay target must still be the newest run (completed).
    vi.mocked(listRuns).mockResolvedValue([failedRun, completedRun]);
    vi.mocked(getRunProgress).mockResolvedValue(backlog);
    const { container } = ui();

    expect(await screen.findByText(/historical thinking/)).toBeInTheDocument();
    expect(vi.mocked(getRunProgress)).toHaveBeenCalledWith('r-3');
    expect(vi.mocked(getRunProgress)).not.toHaveBeenCalledWith('r-4');
    expect(screen.queryByText('provider exploded')).not.toBeInTheDocument();
    expect(container.querySelectorAll('.stream .ln').length).toBe(2);
  });
});

// Wave 2 D4: the live drawer chrome and its sections are token surfaces; the
// `.agent-drawer` / `.stream` / `.ln` hooks and the stream behaviour stay.
describe('AgentDrawer token shell (Wave 2 D4)', () => {
  beforeEach(() => {
    mockCtx.lastMessage = null;
    mockCtx.isConnected = false;
    wsHandlers = [];
    drawerState.open = true;
    drawerState.agentId = 'a-1';
  });

  it('renders the drawer chrome and its sections on token surfaces', async () => {
    const { container } = ui();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /collapse/i })).toBeInTheDocument(),
    );

    const drawer = container.querySelector('.agent-drawer') as HTMLElement;
    expect(drawer).toHaveAttribute('data-slot', 'sheet-content');
    expect(drawer.querySelector('[data-slot="sheet-header"]')).not.toBeNull();
    expect(drawer.querySelector('[data-slot="sheet-footer"]')).not.toBeNull();
    expect(drawer.querySelector('[data-slot="card"]')).not.toBeNull();
    expect(drawer.querySelector('.stream')).not.toBeNull();
    expect(drawer.querySelector('.stream .ln')).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Task 10 (C migration): correct-object selection, the C reading scale, the
// honest run-state labels, 44px touch actions, focus return and the nested
// stop confirmation. Geometry is asserted as emitted class names; painted
// values are the coordinator's browser gate (NOT RUN here).
// ---------------------------------------------------------------------------
describe('AgentDrawer C agent selection (Task 10)', () => {
  const agentOne = {
    id: 'a-1', name: 'Atlas One', role: 'dev', agentType: 'ADK',
    healthStatus: 'HEALTHY', description: '', model: 'gpt-5', provider: 'opencode',
    adkProvider: 'opencode', executionMode: 'HOST', createdAt: '2026-01-01T00:00:00Z',
    lastProbedAt: '2026-01-02T00:00:00Z',
  };
  const agentTwo = {
    id: 'a-2', name: 'Beacon Two', role: 'ba', agentType: 'ADK',
    healthStatus: 'DEGRADED', description: '', model: 'gpt-5', provider: 'opencode',
    adkProvider: 'opencode', executionMode: 'HOST', createdAt: '2026-01-01T00:00:00Z',
    lastProbedAt: '2026-01-02T00:00:00Z',
  };
  const runA: Run = {
    id: 'run-alpha', agentId: 'a-1', status: 'RUNNING', promptSeed: 'Alpha mission',
    maxIterations: 5, totalTokensUsed: 0, iterationCount: 1,
    errorMessage: null, finalOutput: null, createdAt: '2026-09-06T06:00:00Z', completedAt: null,
  };
  const runB: Run = {
    id: 'run-beta', agentId: 'a-2', status: 'RUNNING', promptSeed: 'Beta mission',
    maxIterations: 8, totalTokensUsed: 0, iterationCount: 2,
    errorMessage: null, finalOutput: null, createdAt: '2026-09-06T06:01:00Z', completedAt: null,
  };
  const backlogA: RunProgressEntry[] = [
    { id: 'pa', runId: 'run-alpha', agentId: 'a-1', iteration: 1, kind: 'THINKING', seq: 1, content: 'alpha stream line', toolName: null, createdAt: '2026-09-06T06:00:01Z' },
  ];
  const backlogB: RunProgressEntry[] = [
    { id: 'pb', runId: 'run-beta', agentId: 'a-2', iteration: 1, kind: 'THINKING', seq: 1, content: 'beta stream line', toolName: null, createdAt: '2026-09-06T06:01:01Z' },
  ];

  beforeEach(() => {
    mockCtx.lastMessage = null;
    mockCtx.isConnected = false;
    wsHandlers = [];
    drawerState.open = true;
    drawerState.agentId = 'a-1';
    agentFixture.byId = { 'a-1': agentOne, 'a-2': agentTwo };
    vi.mocked(listRuns).mockResolvedValue([runA, runB]);
    vi.mocked(getRunProgress).mockImplementation(async (rid) =>
      rid === 'run-beta' ? backlogB : backlogA,
    );
  });

  afterEach(() => {
    agentFixture.byId = {};
    vi.mocked(listRuns).mockResolvedValue([]);
    vi.mocked(getRunProgress).mockResolvedValue([]);
  });

  it('re-selects a different agent without leaking the first agent title or activity', async () => {
    const { container, qc, rerender } = ui();
    expect(await screen.findByRole('heading', { name: 'Atlas One' })).toBeInTheDocument();
    expect(await screen.findByText('alpha stream line')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Beacon Two' })).not.toBeInTheDocument();
    expect(screen.queryByText('beta stream line')).not.toBeInTheDocument();

    drawerState.agentId = 'a-2';
    await act(async () => {
      rerenderDrawer(rerender, qc);
    });

    const second = await screen.findByRole('heading', { name: 'Beacon Two' });
    // C reading scale: the object name wraps to two lines before truncation and
    // keeps the full value available in its title.
    expect(second).toHaveClass('line-clamp-2', 'break-words');
    expect(second).not.toHaveClass('truncate');
    expect(second.getAttribute('title')).toBe('Beacon Two');
    expect(await screen.findByText('beta stream line')).toBeInTheDocument();

    // No first-agent leak: identity, prompt and stream activity are gone.
    expect(screen.queryByRole('heading', { name: 'Atlas One' })).not.toBeInTheDocument();
    expect(screen.queryByText('Alpha mission')).not.toBeInTheDocument();
    expect(screen.queryByText('alpha stream line')).not.toBeInTheDocument();
    // Exactly the second agent's single replayed line is on screen.
    expect(container.querySelectorAll('.stream .ln')).toHaveLength(1);
  });

  it('renders a long agent name and prompt on two wrapping lines, never a clipped label', async () => {
    const longName = 'Reconciliation and Settlement Supervisor for the International Ledger';
    const longPrompt = `Reconcile the ${'quarterly-partner-export-'.repeat(12)}tail marker`;
    agentFixture.byId = { 'a-1': { ...agentOne, name: longName } };
    vi.mocked(listRuns).mockResolvedValue([{ ...runA, promptSeed: longPrompt }]);
    ui();

    const heading = await screen.findByRole('heading', { name: longName });
    expect(heading).toHaveClass('line-clamp-2', 'break-words');
    expect(heading).not.toHaveClass('truncate');
    expect(heading.getAttribute('title')).toBe(longName);

    const prompt = await screen.findByText(/tail marker/);
    expect(prompt).toHaveClass('line-clamp-2', 'break-words', 'text-sm', 'leading-[22px]');
  });

  it('renders the idle state at the C reading scale when the agent has no active run', async () => {
    vi.mocked(listRuns).mockResolvedValue([]);
    vi.mocked(getRunProgress).mockResolvedValue([]);
    ui();

    const idle = await screen.findByText('Idle — awaiting work');
    expect(idle).toHaveClass('text-sm', 'leading-[22px]');
    expect(screen.queryByText('Active Run')).not.toBeInTheDocument();
  });

  // Review (Medium): the drawer health must be the CENTRAL StatusBadge mapping,
  // not a heading-only or stream-only claim. Each stored enum resolves to its
  // sentence-case label and semantic tone, and an unmapped value is Unknown.
  it.each([
    ['HEALTHY', 'Healthy', 'success'],
    ['DEGRADED', 'Degraded', 'warning'],
    ['UNHEALTHY', 'Unhealthy', 'danger'],
    ['PROBING', 'Unknown', 'neutral'],
  ])(
    'renders the central health mapping for %s as "%s" on the %s tone',
    async (status, label, tone) => {
      agentFixture.byId = { 'a-1': { ...agentOne, healthStatus: status } };
      const { container } = ui();
      await screen.findByRole('heading', { name: 'Atlas One' });

      const header = container.querySelector('.agent-drawer header') as HTMLElement;
      const badges = header.querySelectorAll('.status-badge');
      // Exactly the health badge: the runtime badge uses its own hook.
      expect(badges).toHaveLength(1);
      expect(badges[0].textContent).toBe(label);
      expect(badges[0]).toHaveAttribute('data-tone', tone);
      // The stored enum is never the presented label.
      expect(screen.queryByText(status)).not.toBeInTheDocument();
    },
  );

  it('shows Not checked in the drawer for a HEALTHY agent with no recorded probe', async () => {
    agentFixture.byId = { 'a-1': { ...agentOne, lastProbedAt: null } };
    const { container } = ui();
    await screen.findByRole('heading', { name: 'Atlas One' });

    const badge = container.querySelector('.agent-drawer header .status-badge') as HTMLElement;
    expect(badge.textContent).toBe('Not checked');
    expect(badge).toHaveAttribute('data-tone', 'neutral');
  });

  it('labels an active run with the human fallback, never its internal id, when the prompt is empty', async () => {
    vi.mocked(listRuns).mockResolvedValue([{ ...runA, id: 'run-0badf00d-2', promptSeed: '' }]);
    ui();

    expect(await screen.findByText('Active Run')).toBeInTheDocument();
    expect(screen.getByText(/Untitled run · started/)).toBeInTheDocument();
    expect(screen.queryByText(/0badf00d/)).not.toBeInTheDocument();
  });

  it('labels a queued run with its human status, not the raw enum', async () => {
    vi.mocked(listRuns).mockResolvedValue([{ ...runA, status: 'INITIALIZING', iterationCount: 0 }]);
    ui();

    expect(await screen.findByText('Active Run')).toBeInTheDocument();
    expect(screen.getByText('Initializing')).toBeInTheDocument();
    expect(screen.queryByText('INITIALIZING')).not.toBeInTheDocument();
    expect(screen.getByText('Iter 0 / 5')).toBeInTheDocument();
  });

  it('labels a running run with its status, honest iteration counter and no raw run id', async () => {
    vi.mocked(listRuns).mockResolvedValue([runA]);
    ui();

    expect(await screen.findByText('Active Run')).toBeInTheDocument();
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.queryByText('RUNNING')).not.toBeInTheDocument();
    expect(screen.getByText('Iter 1 / 5')).toBeInTheDocument();
    expect(screen.getByText('Alpha mission')).toBeInTheDocument();
    expect(screen.queryByText('run-alpha')).not.toBeInTheDocument();
  });

  it('shows a failed run on the destructive evidence surface without a raw id title', async () => {
    const failed: Run = {
      ...runA, id: 'run-0badf00d-1', status: 'FAILED', promptSeed: '',
      errorMessage: 'provider exploded during tool call', finalOutput: null,
    };
    vi.mocked(listRuns).mockResolvedValue([failed]);
    ui();

    const failedHeading = await screen.findByText('Run Failed');
    expect(failedHeading).toHaveClass('text-[12px]', 'leading-[18px]');
    expect(screen.getByText(/provider exploded/)).toBeInTheDocument();
    // A failed run is not an active run; an empty prompt must not fall back to the id.
    expect(screen.queryByText('Active Run')).not.toBeInTheDocument();
    expect(screen.queryByText(/0badf00d/)).not.toBeInTheDocument();
  });

  it('renders actions as native controls with 44px touch targets', async () => {
    vi.mocked(listRuns).mockResolvedValue([runA]);
    const { container } = ui();
    await screen.findByText('Active Run');

    const footer = container.querySelector('footer') as HTMLElement;
    const footerButtons = Array.from(footer.querySelectorAll('button'));
    expect(footerButtons.length).toBeGreaterThanOrEqual(4);
    for (const button of footerButtons) {
      expect(button).toHaveClass('min-h-11');
    }
    // The close control is a real button, not a clickable div.
    expect(container.querySelector('.agent-drawer header .close')!.tagName).toBe('BUTTON');
    // Order presets are real buttons, not clickable spans, and are 44px tall.
    const focusChip = screen.getByRole('button', { name: /Focus highest priority/i });
    expect(focusChip.tagName).toBe('BUTTON');
    expect(focusChip).toHaveClass('min-h-11');
    expect(screen.getByRole('button', { name: /Stop run/i })).toHaveClass('min-h-11');
  });
});

describe('AgentDrawer focus return and stop confirmation (Task 10)', () => {
  const runningRun: Run = {
    id: 'run-stop', agentId: 'a-1', status: 'RUNNING', promptSeed: 'Hold the line',
    maxIterations: 5, totalTokensUsed: 0, iterationCount: 1,
    errorMessage: null, finalOutput: null, createdAt: '2026-09-06T06:00:00Z', completedAt: null,
  };

  beforeEach(() => {
    mockCtx.lastMessage = null;
    mockCtx.isConnected = false;
    wsHandlers = [];
    drawerState.open = true;
    drawerState.agentId = 'a-1';
    agentFixture.byId = {};
    vi.mocked(listRuns).mockResolvedValue([]);
    vi.mocked(getRunProgress).mockResolvedValue([]);
    vi.mocked(cancelRun).mockClear();
    drawerFns.closeAgentDrawer.mockClear();
  });

  afterEach(() => {
    agentFixture.byId = {};
    drawerState.open = true;
    drawerState.agentId = 'a-1';
  });

  it('moves focus to the agent heading on open and returns it to the opener on close', async () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open agent';
    document.body.append(opener);
    try {
      drawerState.open = false;
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const utils = render(drawerTree(qc));
      opener.focus();
      expect(opener).toHaveFocus();

      drawerState.open = true;
      act(() => {
        utils.rerender(drawerTree(qc));
      });
      const heading = await screen.findByRole('heading', { name: 'SDD DEV Agent' });
      await waitFor(() => expect(heading).toHaveFocus());

      drawerState.open = false;
      act(() => {
        utils.rerender(drawerTree(qc));
      });
      await waitFor(() => expect(opener).toHaveFocus());
    } finally {
      opener.remove();
    }
  });

  it('closes the drawer when Escape is pressed on the focused heading', async () => {
    ui();
    const heading = await screen.findByRole('heading', { name: 'SDD DEV Agent' });
    await waitFor(() => expect(heading).toHaveFocus());

    fireEvent.keyDown(heading, { key: 'Escape' });

    expect(drawerFns.closeAgentDrawer).toHaveBeenCalledTimes(1);
  });

  it('requires an explicit confirmation before stopping a running run', async () => {
    vi.mocked(listRuns).mockResolvedValue([runningRun]);
    const { container } = ui();
    await screen.findByText('Active Run');

    const footer = container.querySelector('footer') as HTMLElement;
    const stop = within(footer).getByRole('button', { name: /stop/i });
    // A real pointer click focuses the destructive opener; jsdom's fireEvent does
    // not, so set it explicitly — the confirmation captures it as the durable opener.
    stop.focus();
    fireEvent.click(stop);

    // Nothing is cancelled until the operator confirms.
    expect(cancelRun).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog', { name: /Stop run/i });
    expect(dialog).toBeInTheDocument();

    // A danger dialog focuses the safe exit first.
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus(),
    );

    // Escape dismisses only the confirmation, without mutating, and returns focus.
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(cancelRun).not.toHaveBeenCalled();
    await waitFor(() => expect(stop).toHaveFocus());

    // The explicit Confirm is the only path that stops the run.
    fireEvent.click(stop);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(cancelRun).toHaveBeenCalledWith('run-stop'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  // Review (Medium): the confirmation PINS the run it was opened for. While it is
  // open the pinned run must still be cancelled when it is still the active run...
  it('stops exactly the pinned run when it is still the active run at Confirm', async () => {
    vi.mocked(listRuns).mockResolvedValue([runningRun]);
    const { container } = ui();
    await screen.findByText('Active Run');

    const footer = container.querySelector('footer') as HTMLElement;
    const stop = within(footer).getByRole('button', { name: /stop/i });
    stop.focus();
    fireEvent.click(stop);

    const dialog = await screen.findByRole('dialog', { name: /Stop run/i });
    // The dialog names the pinned run, so confirmation is about one known object.
    expect(within(dialog).getByText(/"Hold the line"/)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(cancelRun).toHaveBeenCalledWith('run-stop'));
    expect(cancelRun).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  // ...and never the run that took over the active slot (nor a silent no-op) when
  // the pinned run ended while the dialog was open.
  it('never cancels a newer run and reports honestly when the pinned run changed before Confirm', async () => {
    const nextRun: Run = {
      id: 'run-next', agentId: 'a-1', status: 'RUNNING', promptSeed: 'Next mission',
      maxIterations: 5, totalTokensUsed: 0, iterationCount: 1,
      errorMessage: null, finalOutput: null,
      createdAt: '2026-09-06T06:02:00Z', completedAt: null,
    };
    vi.mocked(listRuns).mockResolvedValue([runningRun]);
    const { container } = ui();
    await screen.findByText('Active Run');

    const footer = container.querySelector('footer') as HTMLElement;
    const stop = within(footer).getByRole('button', { name: /stop/i });
    stop.focus();
    fireEvent.click(stop);
    const dialog = await screen.findByRole('dialog', { name: /Stop run/i });

    // The pinned run ends and a NEWER run takes the active slot while the dialog
    // is open: a lifecycle frame invalidates the runs query.
    vi.mocked(listRuns).mockResolvedValue([nextRun]);
    act(() => {
      push({
        type: 'run.started',
        payload: { runId: 'run-next', agentId: 'a-1' },
        timestamp: '2026-09-06T06:02:00Z',
      });
    });
    expect(await screen.findByText('Next mission')).toBeInTheDocument();
    // The dialog admits the pinned run is gone instead of implying it can stop it.
    expect(within(dialog).getByText(/no longer running/i)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // The newer run was never cancelled, and the gate did not fail silently.
    expect(cancelRun).not.toHaveBeenCalled();
    expect(await screen.findByText(/Stop not sent/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing was cancelled/)).toBeInTheDocument();
  });

  it('retires a non-Aria agent only after confirmation', async () => {
    const mockedRetire = vi.mocked(retireAgent);
    const user = userEvent.setup();
    ui();
    await screen.findByRole('heading', { name: 'SDD DEV Agent' });

    await user.click(screen.getByRole('button', { name: 'Retire agent' }));
    expect(mockedRetire).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: /Retire agent/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(mockedRetire).toHaveBeenCalledWith('a-1'));
    await waitFor(() => expect(drawerFns.closeAgentDrawer).toHaveBeenCalled());
  });

  it('does not offer Retire agent for the Aria agent', async () => {
    agentFixture.byId = { 'a-1': { ...agentFixture.fallback, name: 'Aria' } };
    ui();
    await screen.findByRole('heading', { name: 'Aria' });

    expect(screen.queryByRole('button', { name: 'Retire agent' })).not.toBeInTheDocument();
  });

  it('keeps the order draft when Escape is pressed inside the order textarea', async () => {
    vi.mocked(listRuns).mockResolvedValue([runningRun]);
    ui();
    const box = await screen.findByLabelText('Order instruction');
    fireEvent.change(box, { target: { value: 'Draft instruction that must survive' } });

    fireEvent.keyDown(box, { key: 'Escape' });

    expect(drawerFns.closeAgentDrawer).not.toHaveBeenCalled();
    expect(box).toHaveValue('Draft instruction that must survive');
  });
});

// CREW-F12: the persisted `config` column is text, so the drawer must parse a
// JSON-string config instead of showing every value as "—".
describe('AgentDrawer config display (CREW-F12)', () => {
  afterEach(() => {
    drawerState.open = true;
    drawerState.agentId = 'a-1';
    agentFixture.byId = {};
  });

  it('parses a JSON-string config and shows its values', async () => {
    drawerState.open = true;
    drawerState.agentId = 'a-2';
    agentFixture.byId = {
      'a-2': {
        ...agentFixture.fallback,
        id: 'a-2',
        name: 'Config Agent',
        config: '{"maxToolCallRounds":15,"temperature":0.2}',
      },
    };
    ui();

    const summary = await screen.findByText('Config');
    const details = summary.closest('details') as HTMLElement;
    expect(details).not.toBeNull();
    expect(within(details).getByText('15')).toBeInTheDocument();
    expect(within(details).getByText('temperature')).toBeInTheDocument();
    expect(within(details).getByText('0.2')).toBeInTheDocument();
  });
});
