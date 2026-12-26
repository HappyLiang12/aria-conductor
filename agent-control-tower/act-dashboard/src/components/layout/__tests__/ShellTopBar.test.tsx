import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SidebarProvider } from '@/components/ui/sidebar';
import { ShellTopBar } from '../ShellTopBar';
import { WebSocketContext } from '@/components/Layout';
import { getSummary } from '@/api/dashboard';
import { getAdkProviderHealth, listAdkProviders } from '@/api/adk';
import { listAgents } from '@/api/agents';
import type { AdkProviderHealth, AdkProviderInfo, DashboardSummary } from '@/types';

vi.mock('@/api/dashboard', () => ({
  getSummary: vi.fn(),
}));
vi.mock('@/api/adk', () => ({
  listAdkProviders: vi.fn(),
  getAdkProviderHealth: vi.fn(),
}));
vi.mock('@/api/agents', () => ({ listAgents: vi.fn() }));

const mockedGetSummary = vi.mocked(getSummary);
const mockedListAdkProviders = vi.mocked(listAdkProviders);
const mockedGetAdkProviderHealth = vi.mocked(getAdkProviderHealth);
const mockedListAgents = vi.mocked(listAgents);

const OPENCODE: AdkProviderInfo = {
  id: 'opencode', displayName: 'OpenCode', supportsTaskExecution: true, isDefault: true,
};

const SUMMARY = {
  activeAgents: 4, healthyAgents: 3, degradedAgents: 1,
  runningRuns: 0, pendingDecisions: 0, pendingReviews: 0, totalTokensBurned: 0,
};

/** A probe that never settles: the honest badge must not guess while it is in flight. */
function pendingProbe(): Promise<AdkProviderHealth> {
  return new Promise<AdkProviderHealth>(() => {});
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedGetSummary.mockResolvedValue(SUMMARY as never);
  mockedListAdkProviders.mockResolvedValue([OPENCODE]);
  mockedListAgents.mockResolvedValue([]);
});

function mockSummary(overrides: Partial<DashboardSummary>) {
  mockedGetSummary.mockResolvedValue({
    activeAgents: 4, healthyAgents: 3, degradedAgents: 1,
    runningRuns: 0, pendingDecisions: 0, pendingReviews: 0, totalTokensBurned: 0, runsWithoutUsage: 0,
    runsWithoutUsageToday: 0,
    ...overrides,
  } as never);
}

function renderShellTopBar(isConnected?: boolean) {
  // A fresh cache per test: the shared query keys would otherwise leak verdicts
  // from one case into the next.
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const bar = (
    <MemoryRouter>
      <SidebarProvider>
        <ShellTopBar />
      </SidebarProvider>
    </MemoryRouter>
  );
  const result = render(
    <QueryClientProvider client={queryClient}>
      {isConnected === undefined ? bar : (
        <WebSocketContext.Provider
          value={{ lastMessage: null, isConnected, subscribe: () => ({ unsubscribe: () => {} }) }}
        >
          {bar}
        </WebSocketContext.Provider>
      )}
    </QueryClientProvider>,
  );
  return { ...result, queryClient };
}

describe('ShellTopBar mobile compactness (SHELL-F14)', () => {
  it('keeps status badges on one scrollable row and hides Local below sm', async () => {
    mockedGetAdkProviderHealth.mockResolvedValue({ providerId: 'opencode', healthy: true });
    renderShellTopBar(true);
    await waitFor(() => expect(document.body.textContent).toContain('Agent cores healthy'));

    const runtime = screen.getByTestId('runtime-badge');
    const statusRow = runtime.parentElement as HTMLElement;
    expect(statusRow.className).toContain('max-sm:basis-full');
    expect(statusRow.className).toContain('max-sm:flex-nowrap');
    expect(statusRow.className).toContain('max-sm:overflow-x-auto');
    expect(statusRow.className).toContain('max-sm:order-last');
    expect(runtime.className).toContain('whitespace-nowrap');
    expect(screen.getByTestId('ws-indicator').className).toContain('whitespace-nowrap');
    // The compact cores chip keeps the same 24px height as adjacent lint.
    const coresChip = screen.getByRole('button', { name: /Agent cores healthy/i });
    expect(coresChip).toHaveClass('min-h-0', 'h-6');
    // The Local subtitle stays in the DOM for desktop but is hidden on phones.
    expect(screen.getByText('Local').className).toContain('hidden');
  });
});

describe('ShellTopBar health signals', () => {
  it('does not claim System Healthy when every provider is unhealthy', async () => {
    mockedGetAdkProviderHealth.mockResolvedValue({ providerId: 'opencode', healthy: false });
    renderShellTopBar();
    await waitFor(() => expect(document.body.textContent).toContain('Agent cores unavailable'));
    expect(document.body.textContent).not.toContain('System Healthy');
  });

  it('does not claim the agent roster is Online', async () => {
    mockedGetAdkProviderHealth.mockResolvedValue({ providerId: 'opencode', healthy: false });
    renderShellTopBar();
    await waitFor(() => expect(document.body.textContent).toContain('Agents'));
    expect(document.body.textContent).not.toContain('Agents Online');
  });

  it('reports the healthy count when a provider probe resolves healthy', async () => {
    mockedGetAdkProviderHealth.mockResolvedValue({ providerId: 'opencode', healthy: true });
    renderShellTopBar();
    await waitFor(() => expect(document.body.textContent).toContain('1 of 1 Agent cores healthy'));
    expect(document.body.textContent).not.toContain('Agent cores unavailable');
  });

  it('claims neither health nor failure while a probe is still in flight', async () => {
    mockedGetAdkProviderHealth.mockReturnValue(pendingProbe());
    renderShellTopBar();
    await waitFor(() => expect(document.body.textContent).toContain('Checking agent cores'));
    expect(document.body.textContent).not.toContain('Agent cores unavailable');
    expect(document.body.textContent).not.toContain('Agent cores healthy');
  });

  it('uses the short cold-load compact label below 2xl', async () => {
    mockedGetAdkProviderHealth.mockReturnValue(pendingProbe());
    renderShellTopBar();
    expect(await screen.findByText('checking…')).toBeInTheDocument();
    expect(screen.queryByText('checking cores…')).not.toBeInTheDocument();
  });

  it('claims neither health nor failure while the provider list is still pending', async () => {
    mockedListAdkProviders.mockReturnValue(new Promise<AdkProviderInfo[]>(() => {}));
    mockedGetAdkProviderHealth.mockReturnValue(pendingProbe());
    renderShellTopBar();
    await waitFor(() => expect(document.body.textContent).toContain('Checking agent cores'));
    expect(document.body.textContent).not.toContain('Agent cores unavailable');
    expect(document.body.textContent).not.toContain('Agent cores healthy');
  });

  it('opens the provider probes menu without a group-context error', async () => {
    const user = userEvent.setup();
    mockedGetAdkProviderHealth.mockResolvedValue({ providerId: 'opencode', healthy: true });
    renderShellTopBar();
    await waitFor(() => expect(document.body.textContent).toContain('1 of 1 Agent cores healthy'));

    await user.click(screen.getByRole('button', { name: /1 of 1 Agent cores healthy/ }));

    expect(await screen.findByText('Agent core probes')).toBeVisible();
    expect(screen.getByText('OpenCode')).toBeVisible();
    expect(screen.getByText('Healthy')).toBeVisible();
  });

  // M1 (live QA): Configure → LLM Providers says "No LLM providers configured"
  // while this badge said "2 of 2 Providers Healthy". Those are two different
  // inventories — model providers (platform calls) and agent cores (Qoder,
  // OpenCode) — so the badge must name the one it counts, and say where the
  // other lives instead of letting the two strings read as a contradiction.
  it('names the agent cores it counts, not the model providers Configure lists', async () => {
    mockedListAdkProviders.mockResolvedValue([
      OPENCODE,
      { ...OPENCODE, id: 'qoder', displayName: 'Qoder', isDefault: false },
    ]);
    mockedGetAdkProviderHealth.mockResolvedValue({ providerId: 'opencode', healthy: true });
    renderShellTopBar();

    const badge = await screen.findByRole('button', { name: /2 of 2 Agent cores healthy/ });
    expect(badge.textContent).not.toContain('Providers Healthy');
    // The title says what the count covers and what it does not.
    expect(badge.getAttribute('title') ?? '').toMatch(/agent runtime/i);
    expect(badge.getAttribute('title') ?? '').toMatch(/orca/i);
    expect(badge.getAttribute('title') ?? '').toMatch(/model provider/i);
  });

  // C07: absent evidence is not a verdict. A failed catalog read and an empty
  // catalog both stay readable unknowns instead of "unavailable" or a success.
  it('names a failed catalog read as unknown provider health', async () => {
    mockedListAdkProviders.mockRejectedValue(new Error('catalog down'));
    mockedGetAdkProviderHealth.mockReturnValue(pendingProbe());
    renderShellTopBar();
    await waitFor(() => expect(document.body.textContent).toContain('Provider health unknown'));
    expect(document.body.textContent).not.toContain('Providers Unavailable');
    expect(document.body.textContent).not.toContain('Providers Healthy');
  });

  it('does not call an empty provider catalog unavailable', async () => {
    mockedListAdkProviders.mockResolvedValue([]);
    renderShellTopBar();
    await waitFor(() => expect(document.body.textContent).toContain('No provider probes'));
    expect(document.body.textContent).not.toContain('Providers Unavailable');
  });
});

describe('ShellTopBar KPI honesty', () => {
  const ids = ['kpi-active-agents', 'kpi-running-runs', 'kpi-decisions', 'kpi-tokens'] as const;

  it('renders an em dash for every KPI while the summary is loading', () => {
    mockedGetSummary.mockReturnValue(new Promise(() => {}) as never);
    renderShellTopBar();
    for (const id of ids) {
      expect(screen.getByTestId(id)).toHaveTextContent('—');
      expect(screen.getByTestId(id)).toHaveAttribute('title', 'Loading');
    }
  });

  it('renders an em dash and Unavailable for every KPI when the summary fails', async () => {
    mockedGetSummary.mockRejectedValue(new Error('summary down'));
    renderShellTopBar();
    await waitFor(() => {
      for (const id of ids) {
        expect(screen.getByTestId(id)).toHaveTextContent('—');
        expect(screen.getByTestId(id)).toHaveAttribute('title', 'Unavailable');
      }
    });
  });

  it('renders a real zero only for an authoritative zero', async () => {
    mockedGetSummary.mockResolvedValue({
      activeAgents: 0, healthyAgents: 0, degradedAgents: 0,
      runningRuns: 0, pendingDecisions: 0, pendingReviews: 0, totalTokensBurned: 0,
    } as never);
    renderShellTopBar();
    await waitFor(() => {
      for (const id of ids) expect(screen.getByTestId(id)).toHaveTextContent('0');
    });
    expect(screen.getByTestId('kpi-active-agents')).not.toHaveAttribute('title');
  });

  it('keeps last-known values with a stale title after a failed refetch', async () => {
    mockedGetSummary
      .mockResolvedValueOnce(SUMMARY as never)
      .mockRejectedValueOnce(new Error('refetch down'));
    const { queryClient } = renderShellTopBar();
    await waitFor(() => expect(screen.getByTestId('kpi-active-agents')).toHaveTextContent('4'));

    await queryClient.refetchQueries({ queryKey: ['dashboard-summary'] });
    await waitFor(() => {
      expect(screen.getByTestId('kpi-active-agents')).toHaveTextContent('4');
      expect(screen.getByTestId('kpi-active-agents')).toHaveAttribute('title', 'Last known data; refresh failed');
    });
  });

  it('links the Decisions KPI to the Ops decision queue while other KPIs stay plain', async () => {
    mockSummary({ pendingDecisions: 3 });
    renderShellTopBar();

    const decisions = screen.getByTestId('kpi-decisions');
    await waitFor(() => expect(decisions).toHaveTextContent('3'));
    expect(decisions.tagName).toBe('A');
    expect(decisions).toHaveAttribute('href', '/ops');
    expect(decisions).toHaveAccessibleName('Decisions: 3 pending — open Decision Queue');
    expect(decisions.className).toContain('hover:');
    expect(decisions.className).toContain('focus-visible:');

    expect(screen.getByTestId('kpi-active-agents').tagName).toBe('DIV');
    expect(screen.getByTestId('kpi-running-runs').tagName).toBe('DIV');
    expect(screen.getByTestId('kpi-tokens').tagName).toBe('DIV');
  });

  it('labels the token KPI with retained-record scope, not a daily window', async () => {
    renderShellTopBar();
    await waitFor(() => expect(screen.getByText('Recorded tokens')).toBeInTheDocument());
    expect(screen.queryByText('Tokens Today')).not.toBeInTheDocument();
  });
});

describe('ShellTopBar usage truth', () => {
  it('shows not reported instead of a zero token cost', async () => {
    mockSummary({ totalTokensBurned: 0, runsWithoutUsage: 9 });
    renderShellTopBar();
    await waitFor(() =>
      expect(screen.getByTestId('kpi-tokens')).toHaveTextContent('not reported'),
    );
  });

  it('shows the measured total when at least one run reported usage', async () => {
    mockSummary({ totalTokensBurned: 120, runsWithoutUsage: 1 });
    renderShellTopBar();
    const kpi = screen.getByTestId('kpi-tokens');
    await waitFor(() => expect(kpi).toHaveTextContent('120'));
    expect(kpi).not.toHaveTextContent('not reported');
  });

  it('discloses the silent runs beside a measured total', async () => {
    mockSummary({ totalTokensBurned: 120, runsWithoutUsage: 1 });
    renderShellTopBar();
    const kpi = screen.getByTestId('kpi-tokens');
    await waitFor(() => expect(kpi).toHaveTextContent('120'));
    expect(kpi.getAttribute('title')).toContain('1 run reported no usage');
  });

  it('keeps a real zero when no run was silent about usage', async () => {
    mockSummary({ totalTokensBurned: 0, runsWithoutUsage: 0 });
    renderShellTopBar();
    const kpi = screen.getByTestId('kpi-tokens');
    await waitFor(() => expect(kpi).toHaveTextContent('0'));
    expect(kpi).not.toHaveTextContent('not reported');
  });

  it('names how many runs reported nothing in the token title', async () => {
    mockSummary({ totalTokensBurned: 0, runsWithoutUsage: 9 });
    renderShellTopBar();
    const kpi = screen.getByTestId('kpi-tokens');
    await waitFor(() =>
      expect(kpi).toHaveAttribute('title', '9 runs reported no usage'),
    );
  });
});

describe('ShellTopBar live and runtime signals', () => {
  it('reports the live feed state without inventing a connection', async () => {
    mockedGetAdkProviderHealth.mockResolvedValue({ providerId: 'opencode', healthy: true });
    const { unmount } = renderShellTopBar(false);
    expect(screen.getByTestId('ws-indicator')).toHaveTextContent('Live feed offline');
    expect(screen.getByTestId('ws-indicator')).toHaveAccessibleName('Live feed offline');
    unmount();

    renderShellTopBar(true);
    expect(screen.getByTestId('ws-indicator')).toHaveTextContent('Live');
    expect(screen.getByTestId('ws-indicator')).toHaveAccessibleName('Live feed connected');
  });

  it('shows the default core and its declared mode, never an undeclared one', async () => {
    mockedGetAdkProviderHealth.mockResolvedValue({ providerId: 'opencode', healthy: true });
    mockedListAdkProviders.mockResolvedValue([
      { ...OPENCODE, executionModes: ['HOST', 'SANDBOX'] },
    ]);
    renderShellTopBar();
    await waitFor(() => expect(screen.getByTestId('runtime-badge')).toHaveTextContent('opencode/HOST'));
  });

  it('reports the fleet runtime from the agents the app already knows', async () => {
    mockedGetAdkProviderHealth.mockResolvedValue({ providerId: 'opencode', healthy: true });
    mockedListAgents.mockResolvedValue([
      { id: 'a1', name: 'Aria', healthStatus: 'HEALTHY', adkProvider: 'opencode', executionMode: 'SANDBOX' },
    ] as never);
    renderShellTopBar();
    await waitFor(() => expect(screen.getByTestId('runtime-badge')).toHaveTextContent('opencode/SANDBOX'));
  });

  // The header names the runtime and agent counts; agent ids stay behind the API.
  it('keeps technical agent ids out of the shell header', async () => {
    mockedGetAdkProviderHealth.mockResolvedValue({ providerId: 'opencode', healthy: true });
    mockedListAgents.mockResolvedValue([
      {
        id: '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607',
        name: 'Aria',
        healthStatus: 'HEALTHY',
        adkProvider: 'opencode',
        executionMode: 'HOST',
      },
    ] as never);
    const { container } = renderShellTopBar();

    await waitFor(() => expect(screen.getByTestId('runtime-badge')).toHaveTextContent('opencode/HOST'));
    expect(container.textContent).not.toContain('3f2a1b4c');
    expect(container.textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i);
  });

  it('says runtime unknown when no provider catalog has loaded', async () => {
    mockedGetAdkProviderHealth.mockResolvedValue({ providerId: 'opencode', healthy: true });
    mockedListAdkProviders.mockReturnValue(new Promise<AdkProviderInfo[]>(() => {}));
    renderShellTopBar();
    const badge = screen.getByTestId('runtime-badge');
    expect(badge).toHaveTextContent('runtime unknown');
    // While the catalog is still loading there is no evidence to claim that
    // nothing declares a core/mode — only that it is not established yet.
    expect(badge.getAttribute('title')).toMatch(/runtime not established/i);
    expect(badge.getAttribute('title')).not.toMatch(/no agent or provider/i);
  });

  it('keeps the evidence-based copy once every source has settled with nothing', async () => {
    mockedGetAdkProviderHealth.mockResolvedValue({ providerId: 'opencode', healthy: true });
    mockedListAdkProviders.mockResolvedValue([]);
    mockedListAgents.mockResolvedValue([]);
    renderShellTopBar();
    const badge = screen.getByTestId('runtime-badge');
    await waitFor(() => expect(badge).toHaveTextContent('runtime unknown'));
    // Loaded-but-empty is a real verdict: no source declares a core/mode.
    await waitFor(() =>
      expect(badge.getAttribute('title')).toMatch(/no agent or provider/i),
    );
  });
});

describe('ShellTopBar single row at desktop width (1280px)', () => {
  it('keeps the header nowrap and pins the right-side controls on one line', async () => {
    mockedGetAdkProviderHealth.mockResolvedValue({ providerId: 'opencode', healthy: true });
    renderShellTopBar(true);
    await waitFor(() => expect(document.body.textContent).toContain('Agent cores healthy'));

    const header = document.querySelector('header') as HTMLElement;
    expect(header).toHaveClass('flex-nowrap');
    expect(header).not.toHaveClass('flex-wrap');
    // Phones still allow the status badge row to drop below the title.
    expect(header).toHaveClass('max-sm:flex-wrap');

    // The redundant OS wall clock is gone; the right-side controls keep one row.
    expect(screen.queryByLabelText('Current time')).not.toBeInTheDocument();
    const controls = screen.getByRole('button', { name: 'Toggle theme' }).parentElement as HTMLElement;
    expect(controls).toHaveClass('flex-nowrap', 'shrink-0');
    expect(screen.getByTestId('runtime-badge').parentElement).toHaveClass('flex-nowrap');
    expect(screen.getByTestId('ws-indicator').parentElement).toHaveClass('flex-nowrap');
  });
});

describe('ShellTopBar theme toggle', () => {
  it('renders the theme control on the shared C button surface', () => {
    renderShellTopBar();
    const toggle = screen.getByRole('button', { name: 'Toggle theme' });
    expect(toggle).toHaveAttribute('data-slot', 'button');
    expect(toggle).toHaveClass('size-8');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps the persisted light choice readable and writes it back', async () => {
    const user = userEvent.setup();
    localStorage.setItem('aria-theme', 'light');
    renderShellTopBar();
    const toggle = screen.getByRole('button', { name: 'Toggle theme' });
    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'true'));
    expect(document.body.classList.contains('light')).toBe(true);

    await user.click(toggle);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-pressed', 'false'));
    expect(localStorage.getItem('aria-theme')).toBe('dark');
    expect(document.body.classList.contains('light')).toBe(false);
    localStorage.removeItem('aria-theme');
  });
});
