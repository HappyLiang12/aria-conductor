import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { AgentDrawer } from '../AgentDrawer';
import { getAgent, updateAgent } from '../../api/agents';
import { getOrcaCapabilities } from '../../api/orcaRuntime';

vi.mock('../../api/agents', () => ({
  getAgent: vi.fn(),
  updateAgent: vi.fn(),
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
vi.mock('../../api/llmProviders', () => ({
  listProviders: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../api/orcaRuntime', async () => ({
  ...(await vi.importActual<typeof import('../../api/orcaRuntime')>('../../api/orcaRuntime')),
  getOrcaCapabilities: vi.fn(),
}));
vi.mock('../Layout', () => ({
  useWebSocketContext: () => ({
    lastMessage: null,
    isConnected: false,
    subscribe: () => ({ unsubscribe: () => {} }),
  }),
}));
vi.mock('../DrawerContext', () => ({
  useDrawerContext: () => ({
    state: {
      agentDrawer: { open: true, agentId: 'a-1' },
      taskDrawer: { open: false, itemId: null },
    },
    openTaskDrawer: vi.fn(),
    closeTaskDrawer: vi.fn(),
    openAgentDrawer: vi.fn(),
    closeAgentDrawer: vi.fn(),
  }),
}));

const mockedGetAgent = vi.mocked(getAgent);
const mockedUpdateAgent = vi.mocked(updateAgent);
const mockedCapabilities = vi.mocked(getOrcaCapabilities);

function agentFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 'a-1',
    name: 'Orca Scribe',
    role: 'dev',
    agentType: 'ADK',
    healthStatus: 'HEALTHY',
    description: '',
    model: 'existing-model',
    provider: '',
    adkProvider: 'orca',
    executionMode: 'SANDBOX',
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  } as never;
}

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={qc}>
        <AgentDrawer />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedGetAgent.mockResolvedValue(agentFixture());
  mockedCapabilities.mockResolvedValue({
    ok: true,
    orcaVersion: '1.4.318',
    agents: [
      { id: 'opencode', name: 'OpenCode' },
      { id: 'qoder', name: 'Qoder' },
    ],
    modelsByAgent: {
      qoder: [{ id: 'qoder-efficient', label: 'Qoder Efficient' }],
    },
    worktrees: [{ id: 'wt-1', path: '/orca-workspaces/aria-main' }],
    pairedDeviceCount: 1,
  });
});

describe('AgentDrawer Orca routing editor', () => {
  it('shows the Orca agent and model in the drawer header, not the host model', async () => {
    mockedGetAgent.mockResolvedValue(agentFixture({
      orcaAgentId: 'qoder',
      orcaModelId: 'qoder-efficient',
    }));
    ui();

    await screen.findByRole('heading', { name: 'Orca Scribe' });
    expect(screen.getByText('dev · qoder · qoder-efficient')).toBeInTheDocument();
    expect(screen.queryByText(/existing-model/)).not.toBeInTheDocument();
  });

  it('shows a terminal-only and auth hint when Qoder is selected', async () => {
    ui();

    await screen.findByRole('heading', { name: 'Orca Scribe' });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit routing' }));

    const form = await screen.findByTestId('agent-orca-edit-form');
    await within(form).findByRole('option', { name: 'Qoder (qoder)' });
    expect(within(form).queryByLabelText('Model (optional)')).not.toBeInTheDocument();
    expect(within(form).queryByTestId('edit-agent-a-1-orca-qoder-hint')).not.toBeInTheDocument();

    await user.selectOptions(within(form).getByLabelText('Orca CLI'), 'qoder');

    const hint = within(form).getByTestId('edit-agent-a-1-orca-qoder-hint');
    expect(hint).toHaveTextContent(/terminal-only/i);
    expect(hint).toHaveTextContent(/auth|sign in|login/i);
  });

  it('edits and saves Orca routing via PUT /api/v1/agents/{id}', async () => {
    mockedUpdateAgent.mockResolvedValue(agentFixture({
      orcaAgentId: 'qoder',
      orcaModelId: 'qoder-efficient',
      orcaEffort: 'xhigh',
      worktreeMode: 'PERSISTENT',
      worktreeSelector: 'aria-main',
    }));
    ui();

    await screen.findByRole('heading', { name: 'Orca Scribe' });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit routing' }));

    const form = await screen.findByTestId('agent-orca-edit-form');
    await within(form).findByRole('option', { name: 'Qoder (qoder)' });

    await user.selectOptions(within(form).getByLabelText('Orca CLI'), 'qoder');
    await user.selectOptions(within(form).getByLabelText('Orca model'), 'orca:qoder-efficient');
    await user.selectOptions(within(form).getByLabelText('Effort'), 'xhigh');
    await user.selectOptions(within(form).getByLabelText('Worktree policy'), 'PERSISTENT');
    await user.type(within(form).getByLabelText('Persistent worktree folder'), 'aria-main');
    await user.click(within(form).getByRole('button', { name: 'Save routing' }));

    await waitFor(() => expect(mockedUpdateAgent).toHaveBeenCalledTimes(1));
    expect(mockedUpdateAgent).toHaveBeenCalledWith('a-1', {
      model: 'existing-model',
      orcaAgentId: 'qoder',
      orcaModelId: 'qoder-efficient',
      orcaEffort: 'xhigh',
      worktreeMode: 'PERSISTENT',
      worktreeSelector: 'aria-main',
    });
  });
});
