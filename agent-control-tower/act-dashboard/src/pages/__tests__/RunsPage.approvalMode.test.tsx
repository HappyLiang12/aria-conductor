import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { RunsPage } from '../RunsPage';
import { createRun } from '../../api/runs';

vi.mock('../../api/runs', () => ({
  listRuns: vi.fn().mockResolvedValue([]),
  createRun: vi.fn().mockResolvedValue({ id: 'r-1' }),
  cancelRun: vi.fn().mockResolvedValue({}),
  pauseRun: vi.fn().mockResolvedValue({}),
  resumeRun: vi.fn().mockResolvedValue({}),
  getRunTrajectory: vi.fn().mockResolvedValue([]),
  getRunToolCalls: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../api/agents', () => ({
  listAgents: vi.fn().mockResolvedValue([
    {
      id: 'a-1',
      name: 'Builder',
      role: 'dev',
      agentType: 'ADK',
      healthStatus: 'HEALTHY',
      description: '',
      model: '',
      provider: 'opencode',
      createdAt: '2026-01-01T00:00:00Z',
    },
  ]),
}));
vi.mock('../../api/memory', () => ({
  runContextManifest: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../components/Layout', () => ({
  useWebSocketContext: () => ({ lastMessage: null, isConnected: false }),
}));

const mockedCreateRun = vi.mocked(createRun);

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

async function openStartRunForm() {
  ui();
  fireEvent.click(await screen.findByRole('button', { name: '+ Start Run' }));
  return screen.getByRole('radiogroup', { name: 'Approval mode' });
}

async function fillAndSubmitRun() {
  const agentSelect = screen.getByText('Select healthy agent...').closest('select') as HTMLSelectElement;
  fireEvent.change(agentSelect, { target: { value: 'a-1' } });
  fireEvent.change(screen.getByPlaceholderText(/describe what the agent should do/i), {
    target: { value: 'do the thing' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Start Run' }));
  await waitFor(() => expect(mockedCreateRun).toHaveBeenCalled());
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('RunsPage Start Run approval mode', () => {
  it('defaults Start Run to AUTO and sends it', async () => {
    const group = await openStartRunForm();
    expect(within(group).getByRole('radio', { name: /auto/i })).toBeChecked();

    await fillAndSubmitRun();

    expect(mockedCreateRun).toHaveBeenCalledWith(
      expect.objectContaining({ approvalMode: 'AUTO' }),
      expect.anything(),
    );
  });

  it('sends ASK when the operator picks it before starting', async () => {
    const group = await openStartRunForm();
    fireEvent.click(within(group).getByRole('radio', { name: /ask/i }));

    await fillAndSubmitRun();

    expect(mockedCreateRun).toHaveBeenCalledWith(
      expect.objectContaining({ approvalMode: 'ASK' }),
      expect.anything(),
    );
  });

  it('confirms FULL before it can be selected and sent', async () => {
    const group = await openStartRunForm();
    fireEvent.click(within(group).getByRole('radio', { name: /full/i }));

    const dialog = await screen.findByRole('dialog', { name: /full approval mode/i });
    expect(mockedCreateRun).not.toHaveBeenCalled();

    // Cancel leaves the checked segment where it was.
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(within(group).getByRole('radio', { name: /auto/i })).toBeChecked();

    // Confirm is the only path to FULL.
    fireEvent.click(within(group).getByRole('radio', { name: /full/i }));
    const again = await screen.findByRole('dialog', { name: /full approval mode/i });
    fireEvent.click(within(again).getByRole('button', { name: 'Confirm' }));
    expect(within(group).getByRole('radio', { name: /full/i })).toBeChecked();

    await fillAndSubmitRun();

    expect(mockedCreateRun).toHaveBeenCalledWith(
      expect.objectContaining({ approvalMode: 'FULL' }),
      expect.anything(),
    );
  });
});
