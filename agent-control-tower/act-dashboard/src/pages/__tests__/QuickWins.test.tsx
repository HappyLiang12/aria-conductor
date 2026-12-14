import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { render, screen } from '@testing-library/react';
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
vi.mock('../../components/Layout', () => ({
  useWebSocketContext: () => ({ lastMessage: null, isConnected: true }),
}));

const mockListRuns = listRuns as Mock;
const mockListAgents = listAgents as Mock;

const agent = (id: string, name: string) => ({
  id,
  name,
  description: '',
  agentType: 'ADK',
  role: 'dev',
  model: 'test-model',
  provider: 'opencode',
  healthStatus: 'HEALTHY',
});

const run = (id: string, agentId: string, status: string) => ({
  id,
  agentId,
  status,
  promptSeed: 'do the thing',
  maxIterations: 10,
  iterationCount: 1,
  totalTokensUsed: 0,
  errorMessage: null,
  finalOutput: null,
  createdAt: '2026-09-01T10:00:00Z',
  completedAt: null,
  conversationId: null,
});

function renderPage(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('RunsPage agent display names', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListAgents.mockResolvedValue([]);
    mockListRuns.mockResolvedValue([]);
  });

  it('renders the agent name when the agents list contains the run agentId', async () => {
    mockListAgents.mockResolvedValue([agent('a-known', 'Scribe')]);
    mockListRuns.mockResolvedValue([run('r-1', 'a-known', 'COMPLETED')]);

    renderPage(<RunsPage />);

    // Target the table cell specifically (the filter dropdown also has options).
    expect(await screen.findByRole('cell', { name: 'Scribe' })).toBeInTheDocument();
  });

  it('names unavailable agent context without exposing an internal fallback id', async () => {
    mockListAgents.mockResolvedValue([]);
    mockListRuns.mockResolvedValue([run('r-2', 'deadbeef-1234-5678-9abc-def012345678', 'FAILED')]);
    renderPage(<RunsPage />);

    expect(await screen.findByRole('cell', { name: 'Agent unavailable' })).toBeInTheDocument();
    expect(screen.queryByText('deadbeef', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByText('deadbeef')).not.toBeInTheDocument();
  });
});
