import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfigureModal } from '../ConfigureModal';
import { listAgents, applyFleetRuntime } from '../../api/agents';
import { listAdkProviders } from '../../api/adk';
import { createOrcaPairing, getOrcaCapabilities, type OrcaCapabilities } from '../../api/orcaRuntime';
import { HIDDEN_ORCA_AGENTS_KEY } from '../../utils/hiddenOrcaAgents';

vi.mock('../../api/agents', async () => ({
  ...(await vi.importActual<typeof import('../../api/agents')>('../../api/agents')),
  listAgents: vi.fn(),
  applyFleetRuntime: vi.fn(),
}));
vi.mock('../../api/adk', () => ({
  listAdkProviders: vi.fn(),
}));
vi.mock('../../api/systemConfig', () => ({
  listConfig: vi.fn().mockResolvedValue([]),
  updateConfig: vi.fn(),
  resetConfig: vi.fn(),
}));
vi.mock('../../api/mcpServers', () => ({
  listMcpServers: vi.fn().mockResolvedValue([]),
  createMcpServer: vi.fn(),
  deleteMcpServer: vi.fn(),
  healthCheckMcpServer: vi.fn(),
}));
vi.mock('../../api/orcaRuntime', async () => ({
  ...(await vi.importActual<typeof import('../../api/orcaRuntime')>('../../api/orcaRuntime')),
  getOrcaCapabilities: vi.fn(),
  createOrcaPairing: vi.fn(),
}));

const mockedCapabilities = vi.mocked(getOrcaCapabilities);
const mockedPairing = vi.mocked(createOrcaPairing);

const CAPABILITIES: OrcaCapabilities = {
  ok: true,
  orcaVersion: '1.4.318',
  runtimeState: 'running',
  agents: [
    { id: 'opencode', name: 'OpenCode' },
    { id: 'qoder', name: 'Qoder' },
  ],
  modelsByAgent: {
    opencode: [{ id: 'oc-model-1', label: 'OpenCode Model 1' }],
    qoder: [{ id: 'qoder-efficient' }],
  },
  worktrees: [{ id: 'wt-1', path: '/orca-workspaces/aria-main' }],
  pairedDeviceCount: 2,
  cachedAt: '2026-12-22T10:00:00Z',
};

async function renderOpenedModal() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ConfigureModal initialTab="runtime" />
    </QueryClientProvider>,
  );
  window.dispatchEvent(new Event('act:open-configure'));
  await screen.findByRole('dialog', { name: /configure/i });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  vi.mocked(listAgents).mockResolvedValue([]);
  vi.mocked(applyFleetRuntime).mockResolvedValue({
    runtime: { adkProvider: 'orca', executionMode: 'HOST' },
    updated: 0,
  });
  vi.mocked(listAdkProviders).mockResolvedValue([]);
  mockedCapabilities.mockResolvedValue(CAPABILITIES);
});

describe('ConfigureModal Orca runtime card and discovery catalog', () => {
  it('shows version, readiness and paired devices, and lists agents with model counts', async () => {
    await renderOpenedModal();

    expect(await screen.findByTestId('orca-version')).toHaveTextContent('1.4.318');
    expect(screen.getByTestId('orca-readiness-badge')).toHaveTextContent('ready');
    expect(screen.getByTestId('orca-paired-devices')).toHaveTextContent('2');

    const list = await screen.findByTestId('orca-agent-list');
    expect(within(list).getByTestId('orca-agent-opencode')).toHaveTextContent('OpenCode (opencode)');
    expect(within(within(list).getByTestId('orca-agent-opencode')).getByText('1 model')).toBeInTheDocument();
    expect(within(list).getByTestId('orca-agent-qoder')).toHaveTextContent('Qoder (qoder)');
    expect(within(list).getByText('qoder-efficient')).toBeInTheDocument();
  });

  it('toggles a discovered agent hidden state, persists it, and reflects it on the card', async () => {
    await renderOpenedModal();
    const toggle = await screen.findByTestId('orca-agent-toggle-opencode');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(toggle).toHaveTextContent('Shown');

    await userEvent.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'false'));
    expect(toggle).toHaveTextContent('Hidden');
    expect(screen.getByTestId('orca-agent-opencode')).toHaveClass('opacity-60');
    expect(JSON.parse(localStorage.getItem(HIDDEN_ORCA_AGENTS_KEY) ?? '[]')).toEqual(['opencode']);

    await userEvent.click(toggle);

    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(toggle).toHaveTextContent('Shown');
    expect(screen.getByTestId('orca-agent-opencode')).not.toHaveClass('opacity-60');
    expect(JSON.parse(localStorage.getItem(HIDDEN_ORCA_AGENTS_KEY) ?? '[]')).toEqual([]);
  });

  it('generates desktop pairing ephemerally, never persists it, and clears it on demand', async () => {
    mockedPairing.mockResolvedValue({
      ok: true,
      endpoint: '100.122.154.65:19478',
      scope: 'desktop',
      url: 'orca://pair/PAIR-LINK-SECRET',
      qr: 'QR-CODE-SECRET',
    });
    await renderOpenedModal();
    await screen.findByTestId('orca-agent-list');

    await userEvent.click(screen.getByRole('button', { name: 'Generate Desktop Pairing Link' }));

    await waitFor(() => expect(mockedPairing).toHaveBeenCalledWith({ mobile: false }));
    expect(await screen.findByTestId('orca-pairing-url')).toHaveTextContent('orca://pair/PAIR-LINK-SECRET');
    expect(screen.getByTestId('orca-pairing-qr')).toHaveTextContent('QR-CODE-SECRET');
    expect(localStorage.length).toBe(0);

    await userEvent.click(screen.getByRole('button', { name: 'Clear pairing' }));
    expect(screen.queryByTestId('orca-pairing-view')).not.toBeInTheDocument();
  });

  it('generates a mobile pairing payload on demand', async () => {
    mockedPairing.mockResolvedValue({
      ok: true,
      endpoint: '100.122.154.65',
      scope: 'mobile',
      url: 'orca://pair/MOBILE-LINK',
    });
    await renderOpenedModal();
    await screen.findByTestId('orca-agent-list');

    await userEvent.click(screen.getByRole('button', { name: 'Generate Mobile Pairing' }));

    await waitFor(() => expect(mockedPairing).toHaveBeenCalledWith({ mobile: true }));
    expect(await screen.findByTestId('orca-pairing-url')).toHaveTextContent('orca://pair/MOBILE-LINK');
  });

  it('refreshes the discovered catalog with the refresh flag', async () => {
    mockedCapabilities
      .mockResolvedValueOnce(CAPABILITIES)
      .mockResolvedValueOnce({
        ...CAPABILITIES,
        agents: [{ id: 'opencode', name: 'OpenCode' }],
        modelsByAgent: { opencode: [{ id: 'oc-model-1' }, { id: 'oc-model-2' }] },
      });
    await renderOpenedModal();
    await screen.findByTestId('orca-agent-qoder');

    await userEvent.click(screen.getByRole('button', { name: /Refresh discovered agents/i }));

    await waitFor(() => expect(mockedCapabilities).toHaveBeenCalledWith(true));
    await waitFor(() => expect(screen.queryByTestId('orca-agent-qoder')).not.toBeInTheDocument());
    expect(screen.getByTestId('orca-agent-opencode')).toHaveTextContent('2 models');
  });

  it('shows a neutral Checking state while capabilities are pending, not unavailable', async () => {
    let resolve!: (value: OrcaCapabilities) => void;
    mockedCapabilities.mockReturnValue(new Promise<OrcaCapabilities>((r) => { resolve = r; }));
    await renderOpenedModal();

    expect(await screen.findByTestId('orca-readiness-badge')).toHaveTextContent('Checking…');
    expect(screen.getByTestId('orca-readiness-badge')).not.toHaveTextContent('unavailable');
    expect(screen.getByTestId('orca-version')).toHaveTextContent('Checking…');
    expect(screen.getByTestId('orca-paired-devices')).toHaveTextContent('Checking…');
    expect(screen.queryByText('No agents discovered.')).not.toBeInTheDocument();

    resolve(CAPABILITIES);
    await waitFor(() =>
      expect(screen.getByTestId('orca-readiness-badge')).toHaveTextContent('ready'),
    );
  });

  it('renders the unavailable state when capabilities cannot be read', async () => {
    mockedCapabilities.mockRejectedValue({
      response: { status: 503, data: { message: 'Orca runtime is unreachable' } },
    });
    await renderOpenedModal();

    await waitFor(() =>
      expect(screen.getByTestId('orca-readiness-badge')).toHaveTextContent('unavailable'),
    );
    expect(await screen.findByText(/Orca runtime is unreachable/)).toBeInTheDocument();
    expect(screen.getByText('Discovery unavailable.')).toBeInTheDocument();
  });
});
