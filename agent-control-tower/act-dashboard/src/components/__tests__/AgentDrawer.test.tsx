import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactElement } from 'react';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AgentDrawer } from '../AgentDrawer';
import { listRuns, getRunProgress } from '../../api/runs';
import type { RunProgressEntry } from '../../api/runs';
import type { Run, WsEvent } from '../../types';

vi.mock('../../api/agents', () => ({
  getAgent: vi.fn().mockResolvedValue({
    id: 'a-1', name: 'SDD DEV Agent', role: 'dev', agentType: 'ADK',
    healthStatus: 'HEALTHY', description: '', model: '', provider: 'opencode',
    createdAt: '2026-01-01T00:00:00Z',
  }),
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
// drawer (the real DrawerContext drives this through Layout).
const drawerState = vi.hoisted(() => ({ open: true, agentId: 'a-1' }));
vi.mock('../DrawerContext', () => ({
  useDrawerContext: () => ({
    state: {
      agentDrawer: { open: drawerState.open, agentId: drawerState.agentId },
      taskDrawer: { open: false, itemId: null },
    },
    openTaskDrawer: vi.fn(),
    closeTaskDrawer: vi.fn(),
    openAgentDrawer: vi.fn(),
    closeAgentDrawer: vi.fn(),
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

    await waitFor(() => expect(screen.getByText(/3 turns/)).toBeInTheDocument());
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
