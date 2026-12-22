import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import OrcaMonitorPanel from '../OrcaMonitorPanel';
import { getOrcaMonitor } from '../../api/orcaRuntime';

vi.mock('../../api/orcaRuntime', async () => ({
  ...(await vi.importActual<typeof import('../../api/orcaRuntime')>('../../api/orcaRuntime')),
  getOrcaMonitor: vi.fn(),
}));

const mockedMonitor = vi.mocked(getOrcaMonitor);

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={qc}>
        <OrcaMonitorPanel />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('OrcaMonitorPanel', () => {
  it('renders worktrees, active agents, workers and memory diagnostics', async () => {
    mockedMonitor.mockResolvedValue({
      ok: true,
      worktrees: { processes: [{ id: 'proc-1', path: '/orca-workspaces/aria-main', status: 'running' }] },
      agents: { agents: [{ sessionId: 'orca-sess-1', agentId: 'opencode', status: 'running' }] },
      workers: { workers: [] },
      memory: { usedBytes: 1234 },
      checkedAt: '2026-12-22T10:00:00Z',
    });
    ui();

    expect(await screen.findByRole('heading', { name: /Orca Live Monitor/i })).toBeInTheDocument();
    const worktrees = await screen.findByTestId('orca-monitor-worktrees');
    expect(within(worktrees).getByText('/orca-workspaces/aria-main')).toBeInTheDocument();
    expect(within(worktrees).getByText(/status: running/)).toBeInTheDocument();

    const agents = screen.getByTestId('orca-monitor-agents');
    expect(within(agents).getByText('orca-sess-1')).toBeInTheDocument();
    expect(within(agents).getByText(/agentId: opencode/)).toBeInTheDocument();

    expect(within(screen.getByTestId('orca-monitor-workers')).getByText('No workers reported.')).toBeInTheDocument();
    const memory = screen.getByTestId('orca-monitor-memory');
    expect(within(memory).getByText('usedBytes')).toBeInTheDocument();
    expect(within(memory).getByText('1234')).toBeInTheDocument();
  });

  it('renders worktree processes from unwrapped monitor payloads', async () => {
    mockedMonitor.mockResolvedValue({
      ok: true,
      worktrees: { worktrees: [{ id: 'wt-1', path: '/orca-workspaces/aria-main', status: 'running' }] },
      agents: { agents: [] },
      workers: { workers: [] },
      memory: { usedBytes: 1234 },
      checkedAt: '2026-12-22T10:00:00Z',
    });
    ui();

    const worktrees = await screen.findByTestId('orca-monitor-worktrees');
    expect(within(worktrees).getByText('/orca-workspaces/aria-main')).toBeInTheDocument();
    expect(within(worktrees).getByText(/status: running/)).toBeInTheDocument();
  });

  it('formats diagnostics memory as a MB/CPU summary card', async () => {
    mockedMonitor.mockResolvedValue({
      ok: true,
      worktrees: { worktrees: [] },
      agents: { agents: [] },
      workers: { workers: [] },
      memory: {
        app: {
          main: { cpu: 0, memory: 0 },
          renderer: { cpu: 0, memory: 0 },
          other: { cpu: 0, memory: 83206144 },
          cpu: 0,
          memory: 83206144,
          history: [],
        },
      },
      checkedAt: '2026-12-22T10:00:00Z',
    });
    ui();

    const memory = await screen.findByTestId('orca-monitor-memory');
    expect(within(memory).getByText('CPU 0%')).toBeInTheDocument();
    const summary = within(memory).getByTestId('orca-monitor-memory-summary');
    for (const label of ['Total', 'Main', 'Renderer', 'Other']) {
      expect(within(summary).getByText(label)).toBeInTheDocument();
    }
    expect(within(summary).getAllByText('79.4 MB')).toHaveLength(2);
    expect(within(summary).getAllByText('0 MB')).toHaveLength(2);
    expect(within(memory).queryByText(/"app":/)).not.toBeInTheDocument();
  });

  it('degrades per-section errors without hiding healthy sections', async () => {
    mockedMonitor.mockResolvedValue({
      ok: true,
      worktrees: { processes: [{ id: 'proc-1' }] },
      agents: { error: 'orca-ide exited with code 1' },
      workers: { error: 'orca-ide returned invalid JSON' },
      memory: { usedBytes: 42 },
      checkedAt: '2026-12-22T10:00:00Z',
    });
    ui();

    const agents = await screen.findByTestId('orca-monitor-agents');
    expect(within(agents).getByText(/Unavailable — orca-ide exited with code 1/)).toBeInTheDocument();
    expect(within(screen.getByTestId('orca-monitor-workers')).getByText(/Unavailable —/)).toBeInTheDocument();
    expect(within(screen.getByTestId('orca-monitor-worktrees')).getByText('proc-1')).toBeInTheDocument();
    expect(within(screen.getByTestId('orca-monitor-memory')).getByText('42')).toBeInTheDocument();
  });

  it('refreshes on demand and surfaces an unavailable monitor', async () => {
    mockedMonitor
      .mockResolvedValueOnce({
        ok: true,
        worktrees: { processes: [] },
        agents: { agents: [] },
        workers: { workers: [] },
        memory: null,
        checkedAt: '2026-12-22T10:00:00Z',
      })
      .mockResolvedValueOnce({
        ok: true,
        worktrees: { processes: [{ id: 'proc-2' }] },
        agents: { agents: [] },
        workers: { workers: [] },
        memory: null,
        checkedAt: '2026-12-22T10:01:00Z',
      });
    ui();
    await screen.findByTestId('orca-monitor-panel');
    await waitFor(() => expect(mockedMonitor).toHaveBeenCalledTimes(1));

    await userEvent.click(screen.getByRole('button', { name: 'Reload Orca monitor' }));

    await waitFor(() => expect(mockedMonitor).toHaveBeenCalledTimes(2));
    expect(await within(screen.getByTestId('orca-monitor-worktrees')).findByText('proc-2')).toBeInTheDocument();
  });

  it('shows a graceful error when the monitor request fails', async () => {
    mockedMonitor.mockRejectedValue({
      response: { status: 503, data: { message: 'Orca runtime is unreachable at http://localhost:19478' } },
    });
    ui();

    expect(await screen.findByText(/Orca runtime is unreachable/)).toBeInTheDocument();
  });
});
