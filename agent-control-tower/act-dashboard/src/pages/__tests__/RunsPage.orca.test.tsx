import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { RunsPage } from '../RunsPage';
import { listRuns } from '../../api/runs';
import { listAgents } from '../../api/agents';

vi.mock('../../api/runs', () => ({
  listRuns: vi.fn(),
  createRun: vi.fn(),
  cancelRun: vi.fn(),
  pauseRun: vi.fn(),
  resumeRun: vi.fn(),
  getRunTrajectory: vi.fn().mockResolvedValue([]),
  getRunToolCalls: vi.fn().mockResolvedValue([]),
  injectRunMessage: vi.fn(),
}));
vi.mock('../../api/agents', () => ({ listAgents: vi.fn() }));
vi.mock('../../api/memory', () => ({
  runContextManifest: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../components/Layout', () => ({
  useWebSocketContext: () => ({ lastMessage: null, isConnected: false }),
}));

const mockedListRuns = vi.mocked(listRuns);
const mockedListAgents = vi.mocked(listAgents);

function runFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 'r-orca',
    agentId: 'a-1',
    status: 'COMPLETED',
    promptSeed: 'do the orca thing',
    maxIterations: 10,
    iterationCount: 2,
    totalTokensUsed: null,
    usageState: 'NOT_REPORTED',
    errorMessage: null,
    finalOutput: 'done',
    createdAt: '2026-12-22T10:00:00Z',
    completedAt: '2026-12-22T10:05:00Z',
    conversationId: null,
    coreId: 'orca',
    executionMode: 'HOST',
    orcaSessionId: 'orca-sess-42',
    ...overrides,
  };
}

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <RunsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedListAgents.mockResolvedValue([
    { id: 'a-1', name: 'Orca Scribe', role: 'dev', healthStatus: 'HEALTHY' } as never,
  ]);
});

describe('RunsPage Orca metadata and token display', () => {
  it('shows the orcaSessionId badge and renders — with an Orca tooltip instead of 0', async () => {
    mockedListRuns.mockResolvedValue([runFixture() as never]);
    ui();

    const row = (await screen.findByTestId('run-row-r-orca')) as HTMLElement;
    expect(screen.getByTestId('orca-session-badge-r-orca')).toHaveTextContent('Orca · orca-sess-42');
    expect(row).toHaveTextContent('—');
    expect(row).not.toHaveTextContent('— (Orca managed)');
    expect(row).not.toHaveTextContent(/not reported/);
    const tokensCell = row.querySelectorAll('td')[4] as HTMLElement;
    expect(tokensCell).toHaveTextContent('—');
    expect(tokensCell.getAttribute('title') ?? '').toMatch(/Orca manages this run/i);
  });

  it('shows the Orca-managed token label in the detail view and the session metadata', async () => {
    mockedListRuns.mockResolvedValue([runFixture() as never]);
    ui();

    const row = (await screen.findByTestId('run-row-r-orca')) as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Details' }));

    const tokens = (await screen.findByText('Tokens Used')).closest('.detail-info-item') as HTMLElement;
    expect(tokens).toHaveTextContent('—');
    expect(tokens).not.toHaveTextContent('— (Orca managed)');
    expect(tokens.querySelector('[title]')?.getAttribute('title') ?? '').toMatch(/Orca manages this run/i);
    expect(screen.getByTestId('orca-session-detail-r-orca')).toHaveTextContent('orca-sess-42');
  });

  it('keeps showing reported token totals for Orca-managed runs', async () => {
    mockedListRuns.mockResolvedValue([
      runFixture({ totalTokensUsed: 1500, usageState: 'REPORTED' }) as never,
    ]);
    ui();

    const row = (await screen.findByTestId('run-row-r-orca')) as HTMLElement;
    expect(row).toHaveTextContent('1,500');
    expect(row).not.toHaveTextContent('— (Orca managed)');
  });

  it('sizes the runs table by content and keeps Duration on one line so Actions cannot overlap it', async () => {
    mockedListRuns.mockResolvedValue([
      runFixture({
        id: 'r-overlap',
        status: 'RUNNING',
        createdAt: '2026-12-22T10:00:00Z',
        completedAt: '2026-12-22T10:02:02Z',
        finalOutput: null,
      }) as never,
    ]);
    ui();

    const row = (await screen.findByTestId('run-row-r-overlap')) as HTMLElement;
    const table = row.closest('table') as HTMLElement;
    expect(table).not.toBeNull();
    expect(table.className).toContain('table-auto');
    expect(table.className).not.toContain('table-fixed');

    const cells = within(row).getAllByRole('cell');
    const durationCell = cells[6];
    expect(durationCell).toHaveTextContent('2m 2s');
    expect(durationCell.className).toContain('whitespace-nowrap');

    const actionsCell = cells[7];
    expect(actionsCell).toHaveClass('action-cell');
    expect(within(actionsCell).getByRole('button', { name: /Copy reference for run/i })).toBeInTheDocument();
    expect(within(actionsCell).getByText('Open run')).toBeInTheDocument();
    expect(within(actionsCell).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('gives the Agent column enough width so agent names are not severely truncated at 1280px', async () => {
    mockedListAgents.mockResolvedValue([
      { id: 'a-1', name: 'ux-dev-opencode', role: 'dev', healthStatus: 'HEALTHY' } as never,
    ]);
    mockedListRuns.mockResolvedValue([runFixture() as never]);
    ui();

    const row = (await screen.findByTestId('run-row-r-orca')) as HTMLElement;
    const agentCell = within(row).getAllByRole('cell')[0];
    expect(agentCell).toHaveClass('min-w-[160px]');
    expect(agentCell).toHaveTextContent('ux-dev-opencode');

    const agentHeader = screen.getByRole('columnheader', { name: 'Agent' });
    expect(agentHeader).toHaveClass('min-w-[160px]', 'whitespace-nowrap');
  });

  it('keeps actions on one line and switches the detail pane to xl columns so 1280px viewports do not overflow', async () => {
    mockedListRuns.mockResolvedValue([runFixture() as never]);
    ui();

    const row = (await screen.findByTestId('run-row-r-orca')) as HTMLElement;
    const table = row.closest('table') as HTMLElement;
    expect(table.className).toContain('min-w-[880px]');
    expect(table.className).not.toContain('min-w-[1040px]');

    const cells = within(row).getAllByRole('cell');
    const actions = cells[7].querySelector('div') as HTMLElement;
    expect(cells[7].className).toContain('whitespace-nowrap');
    expect(actions.className).toContain('flex-nowrap');
    expect(actions.className).toContain('justify-end');
    expect(actions.className).toContain('whitespace-nowrap');
    expect(actions.className).not.toContain('flex-wrap');

    fireEvent.click(within(row).getByRole('button', { name: 'Details' }));
    const grid = await waitFor(() => {
      const el = document.querySelector('.detail-columns') as HTMLElement | null;
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(grid.className).toContain('xl:grid-cols-');
    expect(grid.className).not.toContain('lg:grid-cols-');
    expect(grid.className).toContain('min-w-0');
    expect(grid.className).toContain('max-w-full');

    const panel = grid.closest('.run-detail-panel') as HTMLElement;
    expect(panel.className).toContain('min-w-0');
    expect(panel.className).toContain('max-w-full');
    const detailCell = panel.closest('td');
    expect(detailCell?.className).toContain('min-w-0');
  });

  it('keeps the existing not-reported wording for runs with no Orca session', async () => {
    mockedListRuns.mockResolvedValue([
      runFixture({
        id: 'r-plain',
        coreId: null,
        orcaSessionId: null,
        totalTokensUsed: 0,
        usageState: 'NOT_REPORTED',
      }) as never,
    ]);
    ui();

    const row = (await screen.findByTestId('run-row-r-plain')) as HTMLElement;
    expect(row).toHaveTextContent('not reported');
    expect(row).not.toHaveTextContent('— (Orca managed)');
    expect(screen.queryByTestId('orca-session-badge-r-plain')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('run-row-r-plain')).toBeInTheDocument());
  });
});
