import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CrewPage from '../CrewPage';
import { createAgent, listAgents } from '../../api/agents';
import { getOrcaCapabilities } from '../../api/orcaRuntime';
import type { AdkProviderInfo } from '../../types';

vi.mock('../../api/agents', () => ({
  listAgents: vi.fn().mockResolvedValue([]),
  createAgent: vi.fn().mockResolvedValue({ id: 'x' }),
  getTemplates: vi.fn().mockResolvedValue([]),
  getRoleDefaults: vi.fn().mockResolvedValue({ skills: [] }),
  setAgentSkills: vi.fn().mockResolvedValue({}),
  retireAgent: vi.fn().mockResolvedValue({}),
}));
vi.mock('../../api/dashboard', () => ({
  getAgentTelemetry: vi.fn().mockResolvedValue([]),
  getSummary: vi.fn().mockResolvedValue({
    activeAgents: 0,
    healthyAgents: 0,
    degradedAgents: 0,
    runningRuns: 0,
    pendingDecisions: 0,
    pendingReviews: 0,
    totalTokensBurned: 0,
    runsWithoutUsage: 0,
    runsWithoutUsageToday: 0,
  }),
}));
vi.mock('../../api/adk', () => ({
  listAdkProviders: vi.fn().mockResolvedValue([]),
  getAdkProviderHealth: vi.fn().mockResolvedValue({ providerId: 'opencode', healthy: true }),
}));
vi.mock('../../api/llmProviders', () => ({
  listProviders: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../api/orcaRuntime', async () => ({
  ...(await vi.importActual<typeof import('../../api/orcaRuntime')>('../../api/orcaRuntime')),
  getOrcaCapabilities: vi.fn(),
}));
vi.mock('../../components/AgentCard', () => ({
  AgentCard: () => <div data-testid="agent-card" />,
}));
vi.mock('../../components/AgentCatalog', () => ({
  AgentCatalog: () => <div data-testid="agent-catalog" />,
}));

const COVERED_CORES: AdkProviderInfo[] = [
  {
    id: 'opencode',
    displayName: 'OpenCode',
    supportsTaskExecution: true,
    isDefault: true,
    executionModes: ['HOST', 'SANDBOX'],
  },
];

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CrewPage />
    </QueryClientProvider>,
  );
}

async function prepareDialog(withLlmProviders = true) {
  const { listAdkProviders } = await import('../../api/adk');
  vi.mocked(listAdkProviders).mockResolvedValue(COVERED_CORES);
  const { listProviders } = await import('../../api/llmProviders');
  vi.mocked(listProviders).mockResolvedValue(withLlmProviders ? [
    {
      id: 'ds',
      name: 'DeepSeek',
      type: 'OPENAI',
      baseUrl: '',
      apiKeyMasked: '',
      defaultModel: 'deepseek-flash',
      defaultMaxTokens: 4096,
      active: true,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: null,
    },
  ] : []);
  ui();
  await userEvent.click(screen.getByRole('button', { name: '+ Add Agent' }));
  const dialog = screen.getByRole('dialog', { name: /Add Agent/ });
  await userEvent.click(within(dialog).getByRole('button', { name: /advanced settings/i }));
  await waitFor(() => expect(within(dialog).getByLabelText('Agent core')).toHaveValue('opencode'));
  return dialog;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('CrewPage Orca routing selectors', () => {
  it('cascades the model catalog from the selected Orca CLI and submits routing fields', async () => {
    vi.mocked(getOrcaCapabilities).mockResolvedValue({
      ok: true,
      orcaVersion: '1.4.318',
      agents: [
        { id: 'opencode', name: 'OpenCode' },
        { id: 'qoder', name: 'Qoder' },
      ],
      modelsByAgent: {
        opencode: [{ id: 'oc-model-1', label: 'OpenCode Model 1' }],
        qoder: [{ id: 'qoder-efficient', label: 'Qoder Efficient' }],
      },
      worktrees: [{ id: 'wt-1', path: '/orca-workspaces/aria-main' }],
      pairedDeviceCount: 1,
    });
    vi.mocked(createAgent).mockResolvedValue({ id: 'agent-orca' } as never);

    const dialog = await prepareDialog();
    const user = userEvent.setup({ document });

    // Orca CLI options populate from capabilities.agents, with Default kept.
    await within(dialog).findByRole('option', { name: 'Qoder (qoder)' });
    const cliSelect = within(dialog).getByLabelText('Orca CLI') as HTMLSelectElement;
    expect(cliSelect).toHaveValue('');
    expect(Array.from(cliSelect.options).map((o) => o.text)).toContain('Default');

    await user.selectOptions(cliSelect, 'qoder');

    // The model selector cascades to qoder native models and includes Aria LLM providers.
    const modelSelect = within(dialog).getByLabelText('Orca model') as HTMLSelectElement;
    await waitFor(() => expect(modelSelect).toHaveValue(''));
    const optionTexts = Array.from(modelSelect.querySelectorAll('option')).map((o) => o.text);
    expect(optionTexts).toContain('Qoder Efficient');
    expect(optionTexts).toContain('DeepSeek · deepseek-flash');
    expect(within(dialog).getByRole('group', { name: 'Orca Native Models' })).toBeInTheDocument();
    expect(within(dialog).getByRole('group', { name: 'Aria LLM Providers' })).toBeInTheDocument();

    await user.selectOptions(modelSelect, 'orca:qoder-efficient');
    await user.selectOptions(within(dialog).getByLabelText('Effort'), 'high');
    await user.selectOptions(within(dialog).getByLabelText('Worktree policy'), 'EXISTING');

    const worktreeSelect = await within(dialog).findByLabelText('Existing worktree');
    expect(worktreeSelect).toHaveValue('');
    await user.selectOptions(worktreeSelect, 'wt-1');

    await user.type(within(dialog).getByLabelText('Name'), 'Orca Dev');
    await user.click(within(dialog).getByRole('button', { name: 'Hire Agent' }));

    await waitFor(() => expect(createAgent).toHaveBeenCalledTimes(1));
    expect(createAgent).toHaveBeenCalledWith({
      name: 'Orca Dev',
      agentType: 'ADK',
      role: 'dev',
      model: undefined,
      provider: undefined,
      description: undefined,
      adkProvider: 'opencode',
      executionMode: 'SANDBOX',
      orcaAgentId: 'qoder',
      orcaModelId: 'qoder-efficient',
      orcaEffort: 'high',
      worktreeMode: 'EXISTING',
      worktreeSelector: 'wt-1',
    });
  });

  it('keeps the form usable with custom fallback inputs when capabilities are unavailable', async () => {
    vi.mocked(getOrcaCapabilities).mockRejectedValue(new Error('unreachable'));
    vi.mocked(createAgent).mockResolvedValue({ id: 'agent-fallback' } as never);

    const dialog = await prepareDialog(false);
    const user = userEvent.setup({ document });

    const cliSelect = within(dialog).getByLabelText('Orca CLI') as HTMLSelectElement;
    expect(Array.from(cliSelect.options).map((o) => o.text)).toEqual(['Default']);

    await user.type(within(dialog).getByLabelText('Orca model id'), 'custom-orca-model');
    await user.selectOptions(within(dialog).getByLabelText('Effort'), 'medium');
    await user.selectOptions(within(dialog).getByLabelText('Worktree policy'), 'PERSISTENT');
    await user.type(within(dialog).getByLabelText('Persistent worktree folder'), 'aria-main');
    await user.type(within(dialog).getByLabelText('Name'), 'Fallback Dev');
    await user.click(within(dialog).getByRole('button', { name: 'Hire Agent' }));

    await waitFor(() => expect(createAgent).toHaveBeenCalledTimes(1));
    const sent = vi.mocked(createAgent).mock.calls[0][0];
    expect(sent.orcaAgentId).toBeUndefined();
    expect(sent.orcaModelId).toBe('custom-orca-model');
    expect(sent.orcaEffort).toBe('medium');
    expect(sent.worktreeMode).toBe('PERSISTENT');
    expect(sent.worktreeSelector).toBe('aria-main');
  });
});

describe('CrewPage Add Agent fleet defaults and layout', () => {
  beforeEach(() => {
    vi.mocked(listAgents).mockResolvedValue([]);
  });

  it('defaults the execution mode to the fleet HOST runtime when the core supports it', async () => {
    vi.mocked(getOrcaCapabilities).mockResolvedValue({
      ok: true,
      runtime: { executionMode: 'HOST' },
    });

    const dialog = await prepareDialog();

    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: /^Execution mode:/ }))
        .toHaveAccessibleName('Execution mode: Host'),
    );
    expect(within(dialog).getByLabelText('Repository path')).toBeInTheDocument();
  });

  it('defaults HOST from the fleet agent runtime when capabilities are silent', async () => {
    vi.mocked(getOrcaCapabilities).mockResolvedValue({ ok: true });
    vi.mocked(listAgents).mockResolvedValue([
      {
        id: 'a-host',
        name: 'Host Agent',
        healthStatus: 'HEALTHY',
        adkProvider: 'orca',
        executionMode: 'HOST',
      } as never,
    ]);

    const dialog = await prepareDialog();

    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: /^Execution mode:/ }))
        .toHaveAccessibleName('Execution mode: Host'),
    );
  });

  it('keeps SANDBOX when the fleet HOST mode is not supported by the selected core', async () => {
    const { listAdkProviders } = await import('../../api/adk');
    vi.mocked(listAdkProviders).mockResolvedValue([
      {
        id: 'opencode',
        displayName: 'OpenCode',
        supportsTaskExecution: true,
        isDefault: true,
        executionModes: ['SANDBOX'],
      },
    ]);
    vi.mocked(getOrcaCapabilities).mockResolvedValue({ ok: true, executionMode: 'HOST' });
    ui();
    await userEvent.click(screen.getByRole('button', { name: '+ Add Agent' }));
    const dialog = screen.getByRole('dialog', { name: /Add Agent/ });
    await userEvent.click(within(dialog).getByRole('button', { name: /advanced settings/i }));
    await waitFor(() => expect(within(dialog).getByLabelText('Agent core')).toHaveValue('opencode'));

    expect(within(dialog).getByRole('button', { name: /^Execution mode:/ }))
      .toHaveAccessibleName('Execution mode: Sandbox');
  });

  it('lets the operator change away from the fleet default', async () => {
    vi.mocked(getOrcaCapabilities).mockResolvedValue({ ok: true, executionMode: 'HOST' });

    const dialog = await prepareDialog();
    const user = userEvent.setup({ document });
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: /^Execution mode:/ }))
        .toHaveAccessibleName('Execution mode: Host'),
    );

    await user.click(within(dialog).getByRole('button', { name: /^Execution mode:/ }));
    await user.click(within(dialog).getByRole('option', { name: 'Sandbox' }));

    expect(within(dialog).getByRole('button', { name: /^Execution mode:/ }))
      .toHaveAccessibleName('Execution mode: Sandbox');
  });

  it('pads the dialog, separates the h3 and spaces the error notice wrapper', async () => {
    vi.mocked(getOrcaCapabilities).mockResolvedValue({ ok: true });
    vi.mocked(createAgent).mockRejectedValue({
      response: { status: 409, data: { message: 'Runtime mixing is not allowed: the fleet runs orca/HOST.' } },
    });

    const dialog = await prepareDialog();
    expect(dialog.className).toContain('p-5');
    expect(dialog.className).toContain('pt-6');

    const title = within(dialog).getByRole('heading', { name: 'Add Agent' });
    expect(title.className).toContain('pt-1');
    expect(title.className).toContain('leading-snug');

    const actions = within(dialog).getByRole('button', { name: 'Hire Agent' }).parentElement as HTMLElement;
    expect(actions.className).toContain('pt-2');

    await userEvent.type(within(dialog).getByLabelText('Name'), 'Fleet Agent');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Hire Agent' }));

    const notice = await within(dialog).findByText(/Runtime mixing is not allowed/);
    const wrapper = notice.closest('.error-notice')?.parentElement;
    expect(wrapper?.className).toContain('my-1');
    expect(wrapper?.className).toContain('shrink-0');
  });

  it('spaces the selection error alert inside the dialog', async () => {
    const { listAdkProviders } = await import('../../api/adk');
    vi.mocked(listAdkProviders).mockResolvedValue([]);
    vi.mocked(getOrcaCapabilities).mockResolvedValue({ ok: true });

    ui();
    await userEvent.click(screen.getByRole('button', { name: '+ Add Agent' }));
    const dialog = screen.getByRole('dialog', { name: /Add Agent/ });

    const alert = await within(dialog).findByRole('alert');
    expect(alert.className).toContain('my-1');
    expect(alert.className).toContain('shrink-0');
  });
});
