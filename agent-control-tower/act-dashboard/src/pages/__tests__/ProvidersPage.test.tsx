import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ProvidersPage } from '../ProvidersPage';

vi.mock('../../api/adk', () => ({
  listAdkProviders: vi.fn(),
  getAdkProviderHealth: vi.fn(),
}));
vi.mock('../../api/agents', () => ({
  listAgents: vi.fn(),
}));

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ProvidersPage />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  vi.clearAllMocks();
  const { listAdkProviders, getAdkProviderHealth } = await import('../../api/adk');
  const { listAgents } = await import('../../api/agents');
  (listAdkProviders as ReturnType<typeof vi.fn>).mockResolvedValue([
    {
      id: 'opencode',
      displayName: 'OpenCode',
      supportsTaskExecution: true,
      isDefault: true,
      executionModes: ['HOST', 'SANDBOX'],
    },
  ]);
  (getAdkProviderHealth as ReturnType<typeof vi.fn>).mockResolvedValue({
    providerId: 'opencode',
    healthy: true,
  });
  (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([
    {
      id: 'a-1',
      name: 'Atlas-7',
      adkProvider: 'opencode',
      executionMode: 'SANDBOX',
      healthStatus: 'HEALTHY',
    },
  ]);
});

describe('ProvidersPage (Wave 2 B2)', () => {
  it('renders the provider inventory on a token card surface', async () => {
    ui();

    const heading = await screen.findByRole('heading', { name: 'Agent Providers' });
    expect(heading).toBeInTheDocument();
    const [table] = await screen.findAllByRole('table');
    expect(table.className).toContain('data-table');
    expect(table.closest('[data-slot="card"]')).not.toBeNull();
  });

  it('keeps the per-agent backends block and its stored core/mode', async () => {
    ui();

    const block = await screen.findByText('Per-Agent Backends');
    expect(block.closest('[data-slot="card"]')).not.toBeNull();
    const row = (await screen.findByText('Atlas-7')).closest('tr') as HTMLElement;
    expect(within(row).getByText('opencode')).toBeInTheDocument();
    expect(within(row).getByText('SANDBOX')).toBeInTheDocument();
    expect(await within(row).findByText('Healthy')).toBeInTheDocument();
  });

  it('names an unregistered stored core as unsupported instead of substituting one', async () => {
    const { listAgents } = await import('../../api/agents');
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 'a-legacy',
        name: 'Legacy-1',
        adkProvider: 'langchain',
        executionMode: 'SANDBOX',
        healthStatus: 'HEALTHY',
      },
    ]);
    ui();

    expect(await screen.findByText('Unsupported core: langchain')).toBeInTheDocument();
  });
});

/**
 * Task 12: the read-only inventory is presentation-only. These cases pin the C
 * page/table/status anatomy and the honesty rule the C07 badge already follows:
 * an errored or pending probe is absence of evidence, never a verdict, and a
 * failed catalog read is not an empty catalog.
 */
describe('ProvidersPage C inventory (Task 12)', () => {
  const LONG_DISPLAY = 'OpenCode Community Distribution With An Extremely Long Readable Label';
  const LONG_AGENT = 'Atlas Seven With An Extremely Long Operator Assigned Display Name';
  const LONG_CORE = `core-${'x'.repeat(48)}`;

  it('leads with the C page header and points configuration at its actual location', async () => {
    const received: Array<{ tab?: string } | undefined> = [];
    const listener = (event: Event) => {
      received.push((event as CustomEvent<{ tab?: string }>).detail);
    };
    window.addEventListener('act:open-configure', listener);
    try {
      ui();

      const heading = await screen.findByRole('heading', { level: 1, name: 'Agent Providers' });
      expect(heading.closest('[data-slot="page-header"]')).not.toBeNull();
      expect(heading).toHaveClass('text-[26px]', 'leading-8');
      expect(screen.getByText(/read-only inventory/i)).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Open Configure → Runtime' }));
      expect(received).toEqual([{ tab: 'runtime' }]);
    } finally {
      window.removeEventListener('act:open-configure', listener);
    }
  });

  it('renders both tables and every status on the C type scale', async () => {
    ui();

    const headers = await screen.findAllByRole('columnheader');
    for (const header of headers) {
      expect(header).toHaveClass('text-xs', 'leading-[18px]', 'normal-case');
    }

    const providerRow = (await screen.findByText('OpenCode')).closest('tr') as HTMLElement;
    const displayCell = within(providerRow).getByText('OpenCode').closest('td') as HTMLElement;
    expect(displayCell).toHaveClass('text-sm', 'leading-[22px]');

    const healthy = await within(providerRow).findByText('Healthy');
    const healthBadge = healthy.closest('[data-slot="badge"]') as HTMLElement;
    expect(healthBadge).toHaveClass('text-xs!', 'leading-[18px]!', 'normal-case!', 'rounded-sm!');
    expect(healthBadge).toHaveAttribute('data-tone', 'success');

    const capability = within(providerRow).getByText('Task').closest('[data-slot="badge"]') as HTMLElement;
    expect(capability).toHaveClass('text-xs', 'leading-[18px]', 'normal-case');
  });

  // MOB-F2: below sm the Capability and Default columns are hidden so the
  // inventory fits a 390px viewport without horizontal scrolling; the ID stays
  // nowrap monospace and the remaining columns wrap.
  it('hides the Capability and Default columns below sm', async () => {
    ui();
    const providerRow = (await screen.findByText('OpenCode')).closest('tr') as HTMLElement;
    const headers = await screen.findAllByRole('columnheader');
    const capabilityHeader = headers.find((header) => header.textContent === 'Capability') as HTMLElement;
    const defaultHeader = headers.find((header) => header.textContent === 'Default') as HTMLElement;
    expect(capabilityHeader).toHaveClass('hidden', 'sm:table-cell');
    expect(defaultHeader).toHaveClass('hidden', 'sm:table-cell');

    const capabilityCell = within(providerRow).getByText('Task').closest('td') as HTMLElement;
    expect(capabilityCell).toHaveClass('hidden', 'sm:table-cell');
    const defaultCell = within(providerRow).getByText('Default').closest('td') as HTMLElement;
    expect(defaultCell).toHaveClass('hidden', 'sm:table-cell');

    const idValue = within(providerRow).getByText('opencode');
    expect(idValue).toHaveClass('font-mono', 'whitespace-nowrap');
  });

  it('wraps long provider, agent and core labels instead of truncating them', async () => {
    const { listAdkProviders } = await import('../../api/adk');
    const { listAgents } = await import('../../api/agents');
    (listAdkProviders as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 'opencode',
        displayName: LONG_DISPLAY,
        supportsTaskExecution: true,
        isDefault: true,
        executionModes: ['HOST', 'SANDBOX'],
      },
    ]);
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 'a-long',
        name: LONG_AGENT,
        adkProvider: 'opencode',
        executionMode: 'SANDBOX',
        healthStatus: 'HEALTHY',
      },
      {
        id: 'a-unsupported',
        name: 'Legacy-2',
        adkProvider: LONG_CORE,
        executionMode: 'SANDBOX',
        healthStatus: 'HEALTHY',
      },
    ]);
    ui();

    const display = await screen.findByText(LONG_DISPLAY);
    expect(display).toHaveAttribute('title', LONG_DISPLAY);
    expect(display).toHaveClass('break-words', 'wrap-anywhere');
    expect(display).not.toHaveClass('truncate');

    const agentName = await screen.findByText(LONG_AGENT);
    expect(agentName).toHaveAttribute('title', LONG_AGENT);
    expect(agentName).toHaveClass('break-words', 'wrap-anywhere');
    expect(agentName).not.toHaveClass('truncate');

    const unsupported = await screen.findByText(`Unsupported core: ${LONG_CORE}`);
    expect(unsupported).toHaveClass('whitespace-normal', 'break-words', 'wrap-anywhere');
    const unsupportedBadge = unsupported.closest('[data-slot="badge"]') as HTMLElement;
    expect(unsupportedBadge).toHaveClass('h-auto', 'max-w-full');
  });

  it('keeps a healthy or unhealthy verdict only when the probe answered', async () => {
    const { getAdkProviderHealth } = await import('../../api/adk');
    const { listAdkProviders } = await import('../../api/adk');
    const { listAgents } = await import('../../api/agents');
    (listAdkProviders as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'opencode', displayName: 'OpenCode', supportsTaskExecution: true, isDefault: true },
      { id: 'qoder', displayName: 'Qoder', supportsTaskExecution: true, isDefault: false },
    ]);
    (getAdkProviderHealth as ReturnType<typeof vi.fn>).mockImplementation(async (id: string) => ({
      providerId: id,
      healthy: id === 'opencode',
    }));
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'a-1', name: 'Atlas-7', adkProvider: 'opencode', executionMode: 'SANDBOX', healthStatus: 'HEALTHY' },
      { id: 'a-2', name: 'Beacon', adkProvider: 'qoder', executionMode: 'HOST', healthStatus: 'HEALTHY' },
    ]);
    ui();

    const opencodeRow = (await screen.findByText('OpenCode')).closest('tr') as HTMLElement;
    expect((await within(opencodeRow).findByText('Healthy')).closest('[data-slot="badge"]'))
      .toHaveAttribute('data-tone', 'success');
    const qoderRow = (await screen.findByText('Qoder')).closest('tr') as HTMLElement;
    expect((await within(qoderRow).findByText('Unhealthy')).closest('[data-slot="badge"]'))
      .toHaveAttribute('data-tone', 'danger');

    const atlasRow = (await screen.findByText('Atlas-7')).closest('tr') as HTMLElement;
    expect(await within(atlasRow).findByText('Healthy')).toBeInTheDocument();
    const beaconRow = (await screen.findByText('Beacon')).closest('tr') as HTMLElement;
    expect(await within(beaconRow).findByText('Unhealthy')).toBeInTheDocument();
  });

  it('renders a failed probe as Unverified, never Healthy or Unhealthy', async () => {
    const { getAdkProviderHealth } = await import('../../api/adk');
    (getAdkProviderHealth as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('probe refused'));
    ui();

    const providerRow = (await screen.findByText('OpenCode')).closest('tr') as HTMLElement;
    expect(await within(providerRow).findByText('Unverified')).toBeInTheDocument();
    expect(within(providerRow).queryByText('Healthy')).toBeNull();
    expect(within(providerRow).queryByText('Unhealthy')).toBeNull();

    const agentRow = (await screen.findByText('Atlas-7')).closest('tr') as HTMLElement;
    expect(await within(agentRow).findByText('Unverified')).toBeInTheDocument();
    expect(within(agentRow).queryByText('Healthy')).toBeNull();
    expect(within(agentRow).queryByText('Unhealthy')).toBeNull();
  });

  it('renders a probe that has not answered as not checked, never Healthy', async () => {
    const { getAdkProviderHealth } = await import('../../api/adk');
    (getAdkProviderHealth as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    ui();

    const providerRow = (await screen.findByText('OpenCode')).closest('tr') as HTMLElement;
    expect(within(providerRow).getByTitle('Health probe has not answered yet')).toBeInTheDocument();
    const agentRow = (await screen.findByText('Atlas-7')).closest('tr') as HTMLElement;
    expect(within(agentRow).getByTitle('Health probe has not answered yet')).toBeInTheDocument();
    expect(screen.queryByText('Healthy')).toBeNull();
    expect(screen.queryByText('Unhealthy')).toBeNull();
  });

  it('does not turn a failed catalog read into zero providers or an unsupported core', async () => {
    const { listAdkProviders } = await import('../../api/adk');
    (listAdkProviders as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('catalog down'));
    ui();

    expect(await screen.findByText('Provider catalog unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/No providers registered/i)).toBeNull();

    const agentRow = (await screen.findByText('Atlas-7')).closest('tr') as HTMLElement;
    expect(await within(agentRow).findByText('Unverified')).toBeInTheDocument();
    expect(within(agentRow).queryByText(/Unsupported core/i)).toBeNull();
    expect(screen.queryByText('Healthy')).toBeNull();
    expect(screen.queryByText('Unhealthy')).toBeNull();

    (listAdkProviders as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 'opencode',
        displayName: 'OpenCode',
        supportsTaskExecution: true,
        isDefault: true,
        executionModes: ['HOST', 'SANDBOX'],
      },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('OpenCode')).toBeInTheDocument();
    await waitFor(() => expect(listAdkProviders).toHaveBeenCalledTimes(2));
  });

  it('does not turn a failed agent read into zero agents', async () => {
    const { listAgents } = await import('../../api/agents');
    (listAgents as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('roster down'));
    ui();

    expect(await screen.findByText('Agent backends unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/No agents registered yet/i)).toBeNull();
    expect(await screen.findByText('OpenCode')).toBeInTheDocument();

    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'a-1', name: 'Atlas-7', adkProvider: 'opencode', executionMode: 'SANDBOX', healthStatus: 'HEALTHY' },
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Atlas-7')).toBeInTheDocument();
    await waitFor(() => expect(listAgents).toHaveBeenCalledTimes(2));
  });

  it('keeps a successful empty catalog as an authoritative empty state', async () => {
    const { listAdkProviders } = await import('../../api/adk');
    const { listAgents } = await import('../../api/agents');
    (listAdkProviders as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    ui();

    expect(await screen.findByText(/No providers registered/i)).toBeInTheDocument();
    expect(await screen.findByText(/No agents registered yet/i)).toBeInTheDocument();
    expect(screen.queryByText('Provider catalog unavailable')).toBeNull();
    expect(screen.queryByText('Agent backends unavailable')).toBeNull();
    expect(screen.queryAllByRole('table')).toHaveLength(0);
  });
});
