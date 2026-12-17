import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { RunsPage } from '../RunsPage';
import {
  createRun,
  cancelRun,
  pauseRun,
  resumeRun,
  getRunTrajectory,
  getRunToolCalls,
} from '../../api/runs';
import { listAgents } from '../../api/agents';
import type { WsEvent } from '../../types';

let runsData: unknown[] = [];
vi.mock('../../api/runs', () => ({
  listRuns: vi.fn().mockImplementation(() => Promise.resolve(runsData)),
  createRun: vi.fn().mockResolvedValue({ id: 'r-1' }),
  cancelRun: vi.fn().mockResolvedValue({}),
  pauseRun: vi.fn().mockResolvedValue({}),
  resumeRun: vi.fn().mockResolvedValue({}),
  getRunTrajectory: vi.fn().mockResolvedValue([]),
  getRunToolCalls: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../api/agents', () => ({
  listAgents: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../api/memory', () => ({
  runContextManifest: vi.fn().mockResolvedValue([]),
}));

let mockCtx: { lastMessage: WsEvent | null; isConnected: boolean } = {
  lastMessage: null,
  isConnected: false,
};
vi.mock('../../components/Layout', () => ({
  useWebSocketContext: () => mockCtx,
}));

function page(qc: QueryClient) {
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <RunsPage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function ui(qc: QueryClient) {
  return render(page(qc));
}

describe('RunsPage WS invalidation whitelist (S1)', () => {
  it('does not invalidate the runs list for high-frequency run.progress', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const { rerender } = ui(qc);

    act(() => {
      for (let i = 0; i < 10; i++) {
        mockCtx = {
          lastMessage: { type: 'run.progress', payload: { runId: 'r-1', kind: 'thinking', seq: i }, timestamp: 't' },
          isConnected: true,
        };
        rerender(page(qc));
      }
    });

    expect(spy.mock.calls.filter((c) => JSON.stringify(c[0]?.queryKey) === JSON.stringify(['runs'])))
      .toHaveLength(0);
  });

  it('still refreshes the runs list on lifecycle events', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(qc, 'invalidateQueries');
    const { rerender } = ui(qc);

    act(() => {
      mockCtx = { lastMessage: { type: 'run.completed', payload: { runId: 'r-1', status: 'FAILED' }, timestamp: 't' }, isConnected: true };
      rerender(page(qc));
    });

    const runCalls = spy.mock.calls.filter((c) => JSON.stringify(c[0]?.queryKey) === JSON.stringify(['runs']));
    expect(runCalls.length).toBeGreaterThanOrEqual(1);
  });
});

const runningRun = (id: string, status: string) => ({
  id, agentId: 'a-1', status, promptSeed: 'do the thing', maxIterations: 10,
  iterationCount: 1, totalTokensUsed: 0, errorMessage: null, finalOutput: null,
  createdAt: '2026-08-29T06:00:00Z', completedAt: null, conversationId: null,
});

describe('RunsPage iteration honesty', () => {
  beforeEach(() => {
    mockCtx = { lastMessage: null, isConnected: false };
    runsData = [runningRun('r-1', 'RUNNING')];
  });

  it('shows the observed iteration count without an unenforced cap', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);
    await waitFor(() => expect(screen.getAllByText('Details').length).toBe(1));

    expect(screen.queryByText('1/10')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '+ Start Run' }));
    expect(screen.queryByText('Max Iterations')).toBeNull();
  });
});

describe('RunsPage run-row keys (S1)', () => {
  beforeEach(() => {
    mockCtx = { lastMessage: null, isConnected: false };
    runsData = [runningRun('r-1', 'RUNNING'), runningRun('r-2', 'COMPLETED')];
  });

  it('renders multiple run rows without a React key warning', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);

    // let React commit both rows so any key warning is actually emitted.
    // This must be the first test in the file to render run rows: React caches
    // the missing-key warning per owning component, so a later test would see
    // an already-deduped console.error.
    await waitFor(() => expect(screen.getAllByText('Details').length).toBe(2));

    const keyWarnings = errorSpy.mock.calls.filter((call) =>
      String(call[0]).includes('unique "key" prop'),
    );
    expect(keyWarnings).toHaveLength(0);
    errorSpy.mockRestore();
  });
});

describe('RunsPage live trajectory (S3)', () => {
  beforeEach(() => {
    mockCtx = { lastMessage: null, isConnected: false };
    runsData = [runningRun('r-9', 'RUNNING')];
    (getRunTrajectory as ReturnType<typeof vi.fn>).mockClear();
  });
  afterEach(() => { vi.useRealTimers(); });

  it('refetches trajectory every 5s while the expanded run is RUNNING', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(page(qc));
    await waitFor(() => expect(screen.getAllByText('Details').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByText('Details')[0]);
    await waitFor(() => expect((getRunTrajectory as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0));
    const before = (getRunTrajectory as ReturnType<typeof vi.fn>).mock.calls.length;

    // real-time wait: react-query schedules refetchInterval with the timer
    // implementation captured at query start, so fake timers started later
    // would not fire it.
    await act(async () => { await new Promise((r) => setTimeout(r, 5500)); });
    expect((getRunTrajectory as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(before);
  }, 20000);

  it('stops refetching once the run reaches a terminal status', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(page(qc));
    await waitFor(() => expect(screen.getAllByText('Details').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByText('Details')[0]);
    await waitFor(() => expect((getRunTrajectory as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0));

    // run completes: lifecycle event refreshes the list, terminal status stops polling
    runsData = [runningRun('r-9', 'FAILED')];
    act(() => {
      mockCtx = { lastMessage: { type: 'run.completed', payload: { runId: 'r-9', status: 'FAILED' }, timestamp: 't' }, isConnected: true };
      rerender(page(qc));
    });
    await waitFor(() => expect(screen.getAllByText('Failed').length).toBeGreaterThan(0));
    const after = (getRunTrajectory as ReturnType<typeof vi.fn>).mock.calls.length;

    await act(async () => { await new Promise((r) => setTimeout(r, 6000)); });
    expect((getRunTrajectory as ReturnType<typeof vi.fn>).mock.calls.length).toBe(after);
  }, 20000);

  it('invalidates trajectory precisely for the expanded run only', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(page(qc));
    await waitFor(() => expect(screen.getAllByText('Details').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByText('Details')[0]);
    await waitFor(() => expect((getRunTrajectory as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(0));
    const before = (getRunTrajectory as ReturnType<typeof vi.fn>).mock.calls.length;

    // event for ANOTHER run: no refetch
    act(() => {
      mockCtx = { lastMessage: { type: 'run.iteration', payload: { runId: 'r-other', iteration: 1 }, timestamp: 't' }, isConnected: true };
      rerender(page(qc));
    });
    await act(async () => {});
    expect((getRunTrajectory as ReturnType<typeof vi.fn>).mock.calls.length).toBe(before);

    // event for the expanded run: precise refetch
    act(() => {
      mockCtx = { lastMessage: { type: 'run.iteration', payload: { runId: 'r-9', iteration: 2 }, timestamp: 't2' }, isConnected: true };
      rerender(page(qc));
    });
    await act(async () => {});
    expect((getRunTrajectory as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(before);
  });
});

// ---------------------------------------------------------------------------
// F9 (SDD hardening): qoder runs reported totalTokensUsed 0 because the core
// never reported usage. The list must show an explicit "not reported" state
// when the field is absent, and a genuine 0 when the core does report zero.
// ---------------------------------------------------------------------------

describe('RunsPage token usage (F9)', () => {
  beforeEach(() => {
    mockCtx = { lastMessage: null, isConnected: false };
    runsData = [
      { ...runningRun('r-null', 'COMPLETED'), totalTokensUsed: null },
      { ...runningRun('r-zero', 'COMPLETED'), totalTokensUsed: 0 },
    ];
  });

  it('renders "not reported" for absent usage and a real 0 for a reported zero', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);

    const absentRow = (await screen.findByTestId('run-row-r-null')) as HTMLElement;
    expect(within(absentRow).getByText('not reported')).toBeInTheDocument();
    expect(within(absentRow).queryByText('0')).not.toBeInTheDocument();

    const zeroRow = screen.getByTestId('run-row-r-zero') as HTMLElement;
    expect(within(zeroRow).getByText('0')).toBeInTheDocument();
    expect(within(zeroRow).queryByText('not reported')).not.toBeInTheDocument();
    // The run id is a technical attribute, never table text.
    expect(screen.queryByText('r-null')).not.toBeInTheDocument();
    expect(screen.queryByText('r-zero')).not.toBeInTheDocument();
  });

  it('treats a NOT_REPORTED usage state as not reported, not a zero', async () => {
    runsData = [{ ...runningRun('r-silent', 'COMPLETED'), totalTokensUsed: 0, usageState: 'NOT_REPORTED' }];
    (getRunTrajectory as ReturnType<typeof vi.fn>).mockResolvedValueOnce([{
      id: 't-1', runId: 'r-silent', turnNumber: 1, role: 'assistant', content: 'done',
      toolCalls: null, inputTokens: 0, outputTokens: 0, latencyMs: 12,
      createdAt: '2026-12-03T06:00:00Z',
    }]);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);

    const row = (await screen.findByTestId('run-row-r-silent')) as HTMLElement;
    expect(within(row).getByText('not reported')).toBeInTheDocument();

    fireEvent.click(within(row).getByText('Details'));
    const tokens = (await screen.findByText('Tokens Used')).closest('.detail-info-item') as HTMLElement;
    expect(within(tokens).getByText('usage not reported')).toBeInTheDocument();
    // An unmeasured turn is not a measured zero either.
    expect(await screen.findByText('tokens not reported')).toBeInTheDocument();
    expect(screen.queryByText('0 tokens')).not.toBeInTheDocument();
  });

  it('reports absence in the detail view instead of a zero', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);

    const absentRow = (await screen.findByTestId('run-row-r-null')) as HTMLElement;
    fireEvent.click(within(absentRow).getByText('Details'));

    const detail = (await screen.findByText('Tokens Used')).closest('.detail-info-item') as HTMLElement;
    expect(within(detail).getByText('usage not reported')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Wave 2 B3: the list is a token card/table and the status pill is the shared
// token badge. The list behaviour above is unchanged.
// ---------------------------------------------------------------------------
describe('RunsPage token surfaces (Wave 2 B3)', () => {
  beforeEach(() => {
    mockCtx = { lastMessage: null, isConnected: false };
    runsData = [runningRun('r-1', 'RUNNING')];
  });

  it('leads with the C PageHeader level-one title', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = ui(qc);
    await waitFor(() => expect(screen.getAllByText('Details').length).toBe(1));

    // Task 11: the legacy `.page-header h2` chrome is replaced by the shared
    // PageHeader, whose title is the route's level-one heading (26/32).
    const title = container.querySelector('h1');
    expect(title).not.toBeNull();
    expect(title).toHaveTextContent('Runs');
    expect(title).toHaveClass('text-[26px]', 'leading-8');
    expect(container.querySelector('.page-header')).toBeNull();
  });

  it('renders the runs table on a token card surface', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = ui(qc);
    await waitFor(() => expect(screen.getAllByText('Details').length).toBe(1));

    const table = container.querySelector('table.data-table') as HTMLElement;
    expect(table).not.toBeNull();
    expect(table.closest('[data-slot="card"]')).not.toBeNull();
  });

  it('renders the run status on the shared token badge', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);
    await waitFor(() => expect(screen.getAllByText('Details').length).toBe(1));

    // C07 display-label sweep: the stored enum stays RUNNING; the badge reads
    // the human state "Running" (the filter <option> keeps the raw enum).
    const row = (await screen.findByText('Running', { selector: 'td span' })).closest('tr') as HTMLElement;
    const badge = within(row).getByText('Running');
    expect(badge).toHaveAttribute('data-slot', 'badge');
    expect(badge.className).toContain('status-badge');
  });
});

// ---------------------------------------------------------------------------
// Task 11 (A3 Runs): PageHeader → FilterBar → table → per-record detail.
// The presentation moves to C, identity becomes human ("Agent unavailable"
// instead of a short uuid) and every handler keeps its existing authority.
// ---------------------------------------------------------------------------

const mockListAgents = vi.mocked(listAgents);
const mockCreateRun = vi.mocked(createRun);
const mockCancelRun = vi.mocked(cancelRun);
const mockPauseRun = vi.mocked(pauseRun);
const mockResumeRun = vi.mocked(resumeRun);
const mockGetRunTrajectory = vi.mocked(getRunTrajectory);
const mockGetRunToolCalls = vi.mocked(getRunToolCalls);

const rowRun = (
  id: string,
  agentId: string,
  status: string,
  extra: Record<string, unknown> = {},
) => ({ ...runningRun(id, status), agentId, ...extra });

const agentRecord = (id: string, name: string, healthStatus = 'HEALTHY') => ({
  id,
  name,
  description: '',
  agentType: 'ADK',
  role: 'dev',
  model: 'test-model',
  provider: 'opencode',
  healthStatus,
});

describe('RunsPage C composition (Task 11)', () => {
  beforeEach(() => {
    mockCtx = { lastMessage: null, isConnected: false };
    vi.clearAllMocks();
    mockListAgents.mockResolvedValue([]);
    mockCreateRun.mockResolvedValue({ id: 'r-new' } as never);
    mockCancelRun.mockResolvedValue({} as never);
    mockPauseRun.mockResolvedValue({} as never);
    mockResumeRun.mockResolvedValue({} as never);
    mockGetRunTrajectory.mockResolvedValue([]);
    mockGetRunToolCalls.mockResolvedValue([]);
    runsData = [];
  });

  it('composes the existing status and agent filters in the labelled FilterBar', async () => {
    mockListAgents.mockResolvedValue([
      agentRecord('a-1', 'Scribe'),
      agentRecord('a-2', 'Beacon'),
    ] as never);
    runsData = [rowRun('r-1', 'a-1', 'RUNNING'), rowRun('r-2', 'a-2', 'COMPLETED')];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);

    const region = await screen.findByRole('region', { name: 'Run filters' });
    expect(region).toHaveAttribute('data-slot', 'filter-bar');
    const status = within(region).getByLabelText('Status') as HTMLSelectElement;
    const agent = within(region).getByLabelText('Agent') as HTMLSelectElement;
    expect(await within(agent).findByRole('option', { name: 'Scribe' })).toBeInTheDocument();

    // Both filters keep their existing behaviour: the stored enums stay the
    // option values (only the displayed label is humanized in the table).
    fireEvent.change(status, { target: { value: 'COMPLETED' } });
    await waitFor(() => expect(screen.getAllByText('Details')).toHaveLength(1));
    expect(screen.getByTestId('run-row-r-2')).toBeInTheDocument();
    expect(screen.queryByTestId('run-row-r-1')).toBeNull();

    fireEvent.change(agent, { target: { value: 'a-1' } });
    await waitFor(() => expect(screen.queryAllByText('Details')).toHaveLength(0));

    fireEvent.change(status, { target: { value: '' } });
    await waitFor(() => expect(screen.getAllByText('Details')).toHaveLength(1));
    expect(screen.getByTestId('run-row-r-1')).toBeInTheDocument();
  });

  it('names an unavailable agent without exposing an internal fallback id', async () => {
    mockListAgents.mockResolvedValue([]);
    runsData = [rowRun('r-2', 'deadbeef-1234-5678-9abc-def012345678', 'FAILED')];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);

    expect(await screen.findByRole('cell', { name: 'Agent unavailable' }))
      .toBeInTheDocument();
    expect(screen.queryByText('deadbeef', { exact: true })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    const panel = document.querySelector('.run-detail-panel') as HTMLElement;
    expect(await within(panel).findByText('Agent unavailable')).toBeInTheDocument();
    expect(panel.textContent).not.toContain('deadbeef');
  });

  it('opens the evidence and task of the row that was selected', async () => {
    mockListAgents.mockResolvedValue([
      agentRecord('a-1', 'Scribe'),
      agentRecord('a-2', 'Beacon'),
    ] as never);
    runsData = [
      rowRun('r-1', 'a-1', 'RUNNING', { promptSeed: 'first task' }),
      rowRun('r-2', 'a-2', 'RUNNING', { promptSeed: 'second task' }),
    ];
    mockGetRunTrajectory.mockImplementation((runId: string) =>
      Promise.resolve([
        {
          id: `t-${runId}`,
          runId,
          turnNumber: 1,
          role: 'assistant',
          content: runId === 'r-2' ? 'second task happened' : 'first task happened',
          toolCalls: null,
          inputTokens: 1,
          outputTokens: 2,
          latencyMs: 3,
          createdAt: '2026-08-29T06:00:01Z',
        },
      ]));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);

    await waitFor(() => expect(screen.getAllByText('Details')).toHaveLength(2));
    const secondRow = screen.getByTestId('run-row-r-2').closest('tr') as HTMLElement;
    fireEvent.click(within(secondRow).getByRole('button', { name: 'Details' }));

    const panel = document.querySelector('.run-detail-panel') as HTMLElement;
    expect(panel).not.toBeNull();
    // The detail names the selected record's agent and task, never the other row's.
    expect(await within(panel).findByText('Beacon')).toBeInTheDocument();
    expect(within(panel).getByText('second task')).toBeInTheDocument();
    expect(within(panel).queryByText('first task')).toBeNull();
    expect(within(panel).queryByText('Scribe')).toBeNull();
    expect(await within(panel).findByText('second task happened')).toBeInTheDocument();
    expect(mockGetRunTrajectory).toHaveBeenLastCalledWith('r-2');
    // Only the selected row is expanded.
    expect(screen.getAllByText('Hide')).toHaveLength(1);
  });

  it('renders the start form on the shared field anatomy with its hooks and validation', async () => {
    mockListAgents.mockResolvedValue([agentRecord('a-1', 'Scribe')] as never);
    runsData = [];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = ui(qc);

    expect(await screen.findByText(/No runs yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '+ Start Run' }));

    const form = container.querySelector('form.form-card') as HTMLFormElement;
    expect(form).not.toBeNull();
    // E2E contract hooks stay: `.form-card h3`, `.form-card select/textarea`,
    // `.error-text`, and a `button[type="submit"]` named exactly "Start Run".
    expect(within(form).getByRole('heading', { level: 3, name: 'Start New Run' })).toBeInTheDocument();
    const agentSelect = within(form).getByLabelText('Agent *');
    expect(agentSelect).toHaveAttribute('data-slot', 'select');
    const prompt = within(form).getByLabelText('Prompt Seed *');
    expect(prompt).toHaveAttribute('data-slot', 'textarea');

    fireEvent.click(within(form).getByRole('button', { name: 'Start Run' }));
    expect(await within(form).findByText('Agent selection is required')).toBeInTheDocument();
    expect(within(form).getByText('Prompt seed is required')).toBeInTheDocument();
    expect(agentSelect).toHaveAttribute('aria-invalid', 'true');
    expect(prompt).toHaveAttribute('aria-invalid', 'true');
    const hook = container.querySelector('.error-text') as HTMLElement;
    expect(hook).not.toBeNull();
    expect(hook).toHaveTextContent('Agent selection is required');
    expect(mockCreateRun).not.toHaveBeenCalled();

    fireEvent.change(agentSelect, { target: { value: 'a-1' } });
    fireEvent.change(prompt, { target: { value: 'summarise the backlog' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Start Run' }));
    // react-query v5 passes (variables, context) to a mutationFn; the payload is
    // the same request the page always sent.
    await waitFor(() => expect(mockCreateRun).toHaveBeenCalled());
    expect(mockCreateRun.mock.calls[0][0]).toEqual({
      agentId: 'a-1',
      promptSeed: 'summarise the backlog',
      approvalMode: 'AUTO',
    });
  });

  it('keeps pause/resume/cancel authority on the shared buttons', async () => {
    mockListAgents.mockResolvedValue([agentRecord('a-1', 'Scribe')] as never);
    runsData = [
      rowRun('r-run', 'a-1', 'RUNNING'),
      rowRun('r-pause', 'a-1', 'PAUSED'),
      rowRun('r-pend', 'a-1', 'PENDING'),
      rowRun('r-done', 'a-1', 'COMPLETED'),
    ];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);
    await waitFor(() => expect(screen.getAllByText('Details')).toHaveLength(4));

    const rowOf = (id: string) => screen.getByTestId(`run-row-${id}`) as HTMLElement;

    const pause = within(rowOf('r-run')).getByRole('button', { name: 'Pause' });
    expect(pause).toHaveAttribute('data-slot', 'button');
    fireEvent.click(pause);
    await waitFor(() => expect(mockPauseRun).toHaveBeenCalled());
    expect(mockPauseRun.mock.calls[0][0]).toBe('r-run');

    const resume = within(rowOf('r-pause')).getByRole('button', { name: 'Resume' });
    expect(resume).toHaveAttribute('data-slot', 'button');
    fireEvent.click(resume);
    await waitFor(() => expect(mockResumeRun).toHaveBeenCalled());
    expect(mockResumeRun.mock.calls[0][0]).toBe('r-pause');

    const cancel = within(rowOf('r-pend')).getByRole('button', { name: 'Cancel' });
    expect(cancel).toHaveAttribute('data-slot', 'button');
    fireEvent.click(cancel);
    await waitFor(() => expect(mockCancelRun).toHaveBeenCalled());
    expect(mockCancelRun.mock.calls[0][0]).toBe('r-pend');

    // Terminal records expose no mutation, and each state keeps its one action.
    expect(within(rowOf('r-done')).queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(within(rowOf('r-done')).queryByRole('button', { name: 'Pause' })).toBeNull();
    expect(within(rowOf('r-run')).queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  it('disables Pause when a fresh RUNNING row is resolved to Orca via its agent runtime', async () => {
    mockListAgents.mockResolvedValue([
      { ...agentRecord('a-1', 'Orca Scribe'), adkProvider: 'orca', executionMode: 'HOST' },
    ] as never);
    // The create response omits the frozen core/mode; the row must still know
    // Pause is not supported for Orca and stay disabled instead of 409ing.
    runsData = [rowRun('r-orca', 'a-1', 'RUNNING')];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);
    await waitFor(() => expect(screen.getAllByText('Details')).toHaveLength(1));

    const row = screen.getByTestId('run-row-r-orca') as HTMLElement;
    const pause = within(row).getByRole('button', { name: 'Pause' });
    expect(pause).toBeDisabled();
    expect(pause).toHaveAttribute('title', 'Pause is not supported for Orca runs — use Cancel');
    fireEvent.click(pause);
    expect(mockPauseRun).not.toHaveBeenCalled();
  });

  it('keeps Pause enabled for a non-Orca RUNNING run', async () => {
    mockListAgents.mockResolvedValue([
      { ...agentRecord('a-1', 'OpenCode Scribe'), adkProvider: 'opencode', executionMode: 'HOST' },
    ] as never);
    runsData = [rowRun('r-oc', 'a-1', 'RUNNING', { coreId: 'opencode', executionMode: 'HOST' })];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);
    await waitFor(() => expect(screen.getAllByText('Details')).toHaveLength(1));

    const row = screen.getByTestId('run-row-r-oc') as HTMLElement;
    const pause = within(row).getByRole('button', { name: 'Pause' });
    expect(pause).toBeEnabled();
  });

  it('surfaces a refused row action without escaping the run', async () => {
    mockListAgents.mockResolvedValue([agentRecord('a-1', 'Scribe')] as never);
    mockCancelRun.mockRejectedValue({
      response: { status: 500, data: { message: 'cancel refused by the coordinator' } },
    });
    runsData = [rowRun('r-run', 'a-1', 'RUNNING')];
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);
    await waitFor(() => expect(screen.getAllByText('Details')).toHaveLength(1));

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('cancel refused by the coordinator')).toBeInTheDocument();
    // The row is still there: a refused cancel does not optimistically remove it.
    expect(screen.getByTestId('run-row-r-run')).toBeInTheDocument();
  });

  it('keeps the selected run evidence hooks, honest usage and collapse toggles', async () => {
    mockListAgents.mockResolvedValue([agentRecord('a-1', 'Scribe')] as never);
    runsData = [rowRun('r-9', 'a-1', 'RUNNING', { totalTokensUsed: null })];
    mockGetRunTrajectory.mockResolvedValue([
      {
        id: 't-1',
        runId: 'r-9',
        turnNumber: 1,
        role: 'assistant',
        content: 'trajectory line one',
        toolCalls: null,
        inputTokens: 2,
        outputTokens: 3,
        latencyMs: 4,
        createdAt: '2026-08-29T06:00:01Z',
      },
    ] as never);
    mockGetRunToolCalls.mockResolvedValue([
      {
        id: 'tc-1',
        runId: 'r-9',
        toolName: 'read_file',
        arguments: '{}',
        result: null,
        status: 'COMPLETED',
        latencyMs: 12,
        createdAt: '2026-08-29T06:00:02Z',
      },
    ] as never);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    ui(qc);
    await waitFor(() => expect(screen.getAllByText('Details')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));

    const panel = document.querySelector('.run-detail-panel') as HTMLElement;
    expect(await within(panel).findByRole('heading', { name: /Session Trajectory/ })).toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: /Tool Calls/ })).toBeInTheDocument();
    expect(await within(panel).findByText('usage not reported')).toBeInTheDocument();
    expect(await within(panel).findByText('trajectory line one')).toBeInTheDocument();
    expect(await within(panel).findByText('read_file')).toBeInTheDocument();
    expect(mockGetRunTrajectory).toHaveBeenCalledWith('r-9');
    expect(mockGetRunToolCalls).toHaveBeenCalledWith('r-9');

    const toggles = panel.querySelectorAll('.tgl');
    expect(toggles.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(toggles[0]);
    await waitFor(() => expect(within(panel).queryByText('trajectory line one')).toBeNull());
    fireEvent.click(toggles[0]);
    expect(await within(panel).findByText('trajectory line one')).toBeInTheDocument();
  });
});
