import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CrewPage from '../CrewPage';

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
  getOrcaCapabilities: vi.fn().mockResolvedValue({ ok: false }),
}));
vi.mock('../../components/AgentCard', () => ({
  AgentCard: ({ agent, onSelect, selected }: {
    agent: { id: string; name: string };
    onSelect?: () => void;
    selected?: boolean;
  }) => (
    <div data-testid="agent-card">
      <span>{agent.name}</span>
      {onSelect && (
        <input
          aria-label={`select ${agent.name}`}
          type="checkbox"
          checked={!!selected}
          onChange={onSelect}
        />
      )}
    </div>
  ),
}));
vi.mock('../../components/AgentCatalog', () => ({
  AgentCatalog: () => <div data-testid="agent-catalog" />,
}));

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <CrewPage />
    </QueryClientProvider>,
  );
}

describe('CrewPage Add Agent dialog (F3 regression)', () => {
  it('exposes no Add Agent dialog to the a11y tree before interaction', () => {
    ui();
    // Previously the closed dialog stayed mounted with role="dialog" and was
    // visible to assistive tech / automation on page load.
    expect(screen.queryByRole('dialog', { name: /Add Agent/ })).not.toBeInTheDocument();
  });

  it('exposes the dialog after clicking + Add Agent', () => {
    ui();
    fireEvent.click(screen.getByRole('button', { name: '+ Add Agent' }));
    expect(screen.getByRole('dialog', { name: /Add Agent/ })).toBeInTheDocument();
  });
});

describe('CrewPage bulk retire (H3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not fire the bulk retire until the operator confirms', async () => {
    const { listAgents, retireAgent } = await import('../../api/agents');
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'a-1', name: 'e2e-agent-1', healthStatus: 'HEALTHY' },
      { id: 'a-2', name: 'SDD BA Agent', healthStatus: 'HEALTHY' },
    ]);
    const { container } = ui();
    await waitFor(() => expect(screen.getAllByTestId('agent-card')).toHaveLength(2));

    const user = userEvent.setup();
    fireEvent.click(screen.getByRole('button', { name: /select cleanup candidates/i }));
    expect(screen.getByText(/1 selected/i)).toBeInTheDocument();

    // The destructive control alone must open the gate, not retire anything.
    await user.click(screen.getByRole('button', { name: /retire selected/i }));
    expect(retireAgent).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: /Retire selected agents/ })).toBeInTheDocument();

    // Backdrop click clears the pending state and mutates nothing.
    fireEvent.click(container.querySelector('.modal-overlay') as Element);
    expect(retireAgent).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: /Retire selected agents/ })).not.toBeInTheDocument();

    // Escape does the same (shared ConfirmDialog behaviour).
    await user.click(screen.getByRole('button', { name: /retire selected/i }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(retireAgent).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: /Retire selected agents/ })).not.toBeInTheDocument();

    // Cancel clears the pending state and mutates nothing.
    await user.click(screen.getByRole('button', { name: /retire selected/i }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(retireAgent).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: /Retire selected agents/ })).not.toBeInTheDocument();

    // Confirm fires the action exactly once for the whole selected set.
    await user.click(screen.getByRole('button', { name: /retire selected/i }));
    await user.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(retireAgent).toHaveBeenCalledTimes(1));
    expect(retireAgent).toHaveBeenCalledWith('a-1');
    // …and the pending state is cleared on completion.
    expect(screen.queryByRole('dialog', { name: /Retire selected agents/ })).not.toBeInTheDocument();
  });

  it('clears the retire confirmation even when the retire fails', async () => {
    const { listAgents, retireAgent } = await import('../../api/agents');
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'a-1', name: 'e2e-agent-1', healthStatus: 'HEALTHY' },
    ]);
    (retireAgent as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('boom'));
    ui();
    await waitFor(() => expect(screen.getAllByTestId('agent-card')).toHaveLength(1));

    const user = userEvent.setup();
    fireEvent.click(screen.getByRole('button', { name: /select cleanup candidates/i }));
    await user.click(screen.getByRole('button', { name: /retire selected/i }));
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(retireAgent).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog', { name: /Retire selected agents/ })).not.toBeInTheDocument();
    expect(await screen.findByText(/some retires failed/i)).toBeInTheDocument();
    // The failure names the agent, not its technical id.
    expect(screen.getByText(/e2e-agent-1: boom/i)).toBeInTheDocument();
    expect(screen.queryByText(/a-1: boom/)).not.toBeInTheDocument();
  });

  it('shows the leftover count on the button and disables it at zero', async () => {
    const { listAgents } = await import('../../api/agents');
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'a-2', name: 'SDD BA Agent', healthStatus: 'HEALTHY' },
    ]);
    ui();
    await waitFor(() => expect(screen.getAllByTestId('agent-card')).toHaveLength(1));

    // At zero the control looks (and is) inert: disabled with normal contrast
    // and a title that says why, instead of an enabled-looking button at (0).
    const selectLeftovers = screen.getByRole('button', { name: /select cleanup candidates \(0\)/i });
    expect(selectLeftovers).toBeDisabled();
    expect(selectLeftovers.getAttribute('title')).toMatch(/no leftover agents/i);
    expect(selectLeftovers.getAttribute('title')).toMatch(/nothing to select/i);
  });

  it('enables Select Leftovers as soon as a leftover exists', async () => {
    const { listAgents } = await import('../../api/agents');
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'a-1', name: 'e2e-agent-1', healthStatus: 'HEALTHY' },
      { id: 'a-2', name: 'SDD BA Agent', healthStatus: 'HEALTHY' },
    ]);
    ui();
    await waitFor(() => expect(screen.getAllByTestId('agent-card')).toHaveLength(2));

    const selectLeftovers = screen.getByRole('button', { name: /select cleanup candidates \(1\)/i });
    expect(selectLeftovers).toBeEnabled();
    expect(selectLeftovers.getAttribute('title')).toMatch(/bulk retire/i);
  });

  it('select-leftovers preset picks e2e/unhealthy agents and retires them', async () => {
    const { listAgents, retireAgent } = await import('../../api/agents');
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'a-1', name: 'e2e-agent-1', healthStatus: 'HEALTHY' },
      { id: 'a-2', name: 'SDD BA Agent', healthStatus: 'HEALTHY' },
      { id: 'a-3', name: 'sick-agent', healthStatus: 'UNHEALTHY' },
    ]);
    ui();
    await waitFor(() => expect(screen.getAllByTestId('agent-card')).toHaveLength(3));

    fireEvent.click(screen.getByRole('button', { name: /select cleanup candidates/i }));
    expect(screen.getByText(/2 selected/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /retire selected/i }));
    // Retire is now gated: the confirmation's Confirm fires it for the whole set.
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(retireAgent).toHaveBeenCalledTimes(2));
    expect(retireAgent).toHaveBeenCalledWith('a-1');
    expect(retireAgent).toHaveBeenCalledWith('a-3');
    expect(retireAgent).not.toHaveBeenCalledWith('a-2');
  });
});

// ---------------------------------------------------------------------------
// Task 30 / Item 1: `retireAgent` is gated server-side now, so the page has to
// turn a refusal into the operator-session notice instead of the axios text.
// ---------------------------------------------------------------------------
describe('CrewPage retire refusals (Task 30)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function retireOne() {
    const { listAgents, retireAgent } = await import('../../api/agents');
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'a-1', name: 'e2e-agent-1', healthStatus: 'HEALTHY' },
    ]);
    ui();
    await waitFor(() => expect(screen.getAllByTestId('agent-card')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: /select cleanup candidates/i }));
    fireEvent.click(screen.getByRole('button', { name: /retire selected/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    return retireAgent as ReturnType<typeof vi.fn>;
  }

  it.each([401, 403])('reports the failure note with the backend text for a %i', async (status) => {
    const retireAgent = await import('../../api/agents').then((m) => m.retireAgent);
    (retireAgent as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status, data: { message: 'RETIRE_RAW_SERVER_TEXT' } },
    });

    await retireOne();

    expect(await screen.findByText(/some retires failed/i)).toBeInTheDocument();
    expect(screen.getByText(/RETIRE_RAW_SERVER_TEXT/)).toBeInTheDocument();
    // The axios transport text never reaches the note.
    expect(screen.queryByText(/Request failed with status code/)).not.toBeInTheDocument();
  });

  it('keeps the ordinary failure note for a 500, not a session notice', async () => {
    const retireAgent = await import('../../api/agents').then((m) => m.retireAgent);
    (retireAgent as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 500, data: { message: 'agent store unavailable' } },
    });

    await retireOne();

    expect(await screen.findByText(/some retires failed/i)).toBeInTheDocument();
    expect(screen.getByText(/agent store unavailable/)).toBeInTheDocument();
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Task 15: governed core + explicit execution mode + Host workspace binding.
// ---------------------------------------------------------------------------

/** The two governed cores as the (post-Task-3) provider inventory serves them. */
const GOVERNED_CORES = [
  {
    id: 'opencode',
    displayName: 'OpenCode',
    supportsTaskExecution: true,
    isDefault: true,
    executionModes: ['HOST', 'SANDBOX'],
  },
  {
    id: 'qoder',
    displayName: 'Qoder',
    supportsTaskExecution: true,
    isDefault: false,
    executionModes: ['HOST', 'SANDBOX'],
  },
];

/** The execution-mode trigger: a button named "Execution mode: <current>". */
const executionModeTrigger = () => screen.getByRole('button', { name: /^Execution mode:/ });

/** Open the collapsed Advanced settings disclosure inside the Add Agent dialog. */
async function openAdvancedSettings() {
  const toggle = screen.getByRole('button', { name: /advanced settings/i });
  if (toggle.getAttribute('aria-expanded') !== 'true') {
    await userEvent.click(toggle);
  }
}

describe('CrewPage core, mode and Host workspace selection (Task 15)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { listAdkProviders, getAdkProviderHealth } = await import('../../api/adk');
    (listAdkProviders as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (getAdkProviderHealth as ReturnType<typeof vi.fn>).mockResolvedValue({
      providerId: 'opencode',
      healthy: true,
    });
    // clearAllMocks keeps implementations; reset per-test so a template seeded
    // by one case never leaks into the next.
    const { getTemplates } = await import('../../api/agents');
    (getTemplates as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  /** Open the Add Agent dialog against the governed core inventory. */
  async function openWithGovernedCores() {
    const { listAdkProviders } = await import('../../api/adk');
    (listAdkProviders as ReturnType<typeof vi.fn>).mockResolvedValue(GOVERNED_CORES);
    ui();
    fireEvent.click(screen.getByRole('button', { name: '+ Add Agent' }));
  }

  it('offers the governed cores with an explicit mode selector and no removed-core fallback', async () => {
    await openWithGovernedCores();
    await openAdvancedSettings();

    expect(await screen.findByText('OpenCode')).toBeInTheDocument();
    expect(executionModeTrigger().textContent).toBe('Sandbox');
    expect(screen.queryByText('LangChain ADK')).not.toBeInTheDocument();

    // The declared default core is applied explicitly (never an invented one).
    await waitFor(() => expect(screen.getByLabelText('Agent core')).toHaveValue('opencode'));
  });

  it('gives the execution-mode trigger an explicit accessible name with its mode', async () => {
    await openWithGovernedCores();
    await openAdvancedSettings();
    await screen.findByText('OpenCode');

    const trigger = executionModeTrigger();
    expect(trigger).toHaveAccessibleName('Execution mode: Sandbox');
    expect(trigger).toHaveAttribute('aria-haspopup', 'listbox');
    // The Field label still renders for sighted operators.
    expect(screen.getByText('Execution mode')).toBeInTheDocument();
  });

  it('shows an explicit unavailable state instead of a removed-core fallback', async () => {
    const { listAdkProviders } = await import('../../api/adk');
    (listAdkProviders as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    ui();
    fireEvent.click(screen.getByRole('button', { name: '+ Add Agent' }));

    expect(
      await screen.findByText('Agent core inventory unavailable — no governed core was reported.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('LangChain ADK')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hire Agent' })).toBeDisabled();
  });

  it('keeps submission closed while the core inventory is still loading', async () => {
    const { listAdkProviders } = await import('../../api/adk');
    (listAdkProviders as ReturnType<typeof vi.fn>).mockReturnValue(new Promise(() => {}));
    const { createAgent } = await import('../../api/agents');
    ui();
    fireEvent.click(screen.getByRole('button', { name: '+ Add Agent' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'No-Core-Yet' } });

    // The inventory is the only core source: until it answers, no payload with
    // an empty `adkProvider` may leave the dialog.
    const hire = screen.getByRole('button', { name: 'Hire Agent' });
    expect(hire).toBeDisabled();
    fireEvent.click(hire);
    expect(createAgent).not.toHaveBeenCalled();
  });

  it('never preselects Host and reveals the Host workspace inputs only for Host', async () => {
    await openWithGovernedCores();
    await openAdvancedSettings();
    await screen.findByText('OpenCode');

    expect(executionModeTrigger().textContent).toBe('Sandbox');
    expect(screen.queryByLabelText('Repository path')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Direct directory')).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(executionModeTrigger());
    await user.click(screen.getByRole('option', { name: 'Host' }));

    expect(executionModeTrigger().textContent).toBe('Host');
    // Host workspace defaults to a managed worktree over an admitted repository.
    expect(screen.getByLabelText('Host workspace mode')).toHaveValue('WORKTREE');
    expect(screen.getByLabelText('Repository path')).toBeInTheDocument();
    expect(screen.getByLabelText('Base ref (optional)')).toBeInTheDocument();
    // A worktree without a repository path is not submittable.
    expect(screen.getByRole('button', { name: 'Hire Agent' })).toBeDisabled();

    await user.selectOptions(screen.getByLabelText('Host workspace mode'), 'DIRECT');
    // Direct is never inferred, demands an explicit directory and drops base ref.
    expect(screen.getByLabelText('Direct directory')).toBeInTheDocument();
    expect(screen.queryByLabelText('Repository path')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Base ref (optional)')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hire Agent' })).toBeDisabled();
  });

  it('requires an explicit choice for a template carrying a removed core', async () => {
    const { getTemplates } = await import('../../api/agents');
    (getTemplates as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 't-legacy',
        label: 'Legacy LangChain role',
        agentType: 'ADK',
        role: 'dev',
        model: 'gpt-4o-mini',
        provider: 'openai',
        adkProvider: 'langchain',
        description: 'pre-cutover template',
      },
    ]);
    await openWithGovernedCores();
    await openAdvancedSettings();
    await screen.findByText('OpenCode');

    fireEvent.change(screen.getByLabelText('What should it help with? (Role)'), { target: { value: 'dev' } });

    expect(screen.getByLabelText('Agent core')).toHaveValue('langchain');
    expect(screen.getByText(
      'Unsupported agent core: langchain. Select one in Configure > Runtime.',
    )).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hire Agent' })).toBeDisabled();
  });

  it('submits the explicit core, mode and Host workspace binding', async () => {
    const { createAgent } = await import('../../api/agents');
    (createAgent as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'agent-1' });
    await openWithGovernedCores();
    await openAdvancedSettings();
    await screen.findByText('OpenCode');
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Name'), 'Atlas-7');
    await user.click(executionModeTrigger());
    await user.click(screen.getByRole('option', { name: 'Host' }));
    await user.type(screen.getByLabelText('Repository path'), '/srv/repos/atlas');
    await user.type(screen.getByLabelText('Base ref (optional)'), 'main');

    await user.click(screen.getByRole('button', { name: 'Hire Agent' }));

    await waitFor(() => expect(createAgent).toHaveBeenCalledTimes(1));
    expect(createAgent).toHaveBeenCalledWith({
      name: 'Atlas-7',
      agentType: 'ADK',
      role: 'dev',
      model: undefined,
      provider: undefined,
      description: undefined,
      adkProvider: 'opencode',
      executionMode: 'HOST',
      workspaceMode: 'WORKTREE',
      workspacePath: '/srv/repos/atlas',
      workspaceBaseRef: 'main',
    });
  });

  it('sends no workspace binding for a sandbox run', async () => {
    const { createAgent } = await import('../../api/agents');
    (createAgent as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'agent-2' });
    await openWithGovernedCores();
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Name'), 'Sandbox-1');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Hire Agent' })).not.toBeDisabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Hire Agent' }));

    await waitFor(() => expect(createAgent).toHaveBeenCalledTimes(1));
    expect(createAgent).toHaveBeenCalledWith({
      name: 'Sandbox-1',
      agentType: 'ADK',
      role: 'dev',
      model: undefined,
      provider: undefined,
      description: undefined,
      adkProvider: 'opencode',
      executionMode: 'SANDBOX',
    });
  });

  it('omits provider when the template default is empty so the active provider applies', async () => {
    const { createAgent, getTemplates } = await import('../../api/agents');
    (createAgent as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'agent-3' });
    (getTemplates as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 't-dev', label: 'Developer Agent', agentType: 'ADK', role: 'dev',
        model: '', provider: '', adkProvider: 'orca', description: 'dev role',
      },
    ]);
    await openWithGovernedCores();
    // The role option renders only once the template query has resolved.
    await screen.findByRole('option', { name: 'Developer Agent' });
    const user = userEvent.setup();

    await user.type(screen.getByLabelText('Name'), 'Template-Dev');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Hire Agent' })).not.toBeDisabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Hire Agent' }));

    await waitFor(() => expect(createAgent).toHaveBeenCalledTimes(1));
    expect(createAgent).toHaveBeenCalledWith({
      name: 'Template-Dev',
      agentType: 'ADK',
      role: 'dev',
      model: undefined,
      provider: undefined,
      description: 'dev role',
      adkProvider: 'opencode',
      executionMode: 'SANDBOX',
    });
    // CREW-F13: no hardcoded provider alias is sent when the template has none.
    const sent = (createAgent as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(sent.provider).not.toBe('openai');
  });
});

describe('CrewPage crew activity section', () => {
  it('does not invent a hiring-slot cap', async () => {
    ui();

    expect(await screen.findByRole('heading', { name: /Crew Activity/ })).toBeInTheDocument();
    expect(screen.queryByText('Hiring slots')).not.toBeInTheDocument();
    expect(screen.queryByText(/soft cap/i)).not.toBeInTheDocument();
  });

  it('titles the section "Crew Activity" and names today because it reports no cost', async () => {
    ui();

    // The old "Roster Cost · today" promised a spend figure the section never had.
    expect(await screen.findByRole('heading', { name: 'Crew Activity' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Roster Cost/ })).not.toBeInTheDocument();
  });

  it('reports the three neutral metrics on the shared stat-tile anatomy', async () => {
    const { listAgents } = await import('../../api/agents');
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'a-1', name: 'e2e-agent-1', healthStatus: 'HEALTHY' },
      { id: 'a-2', name: 'SDD BA Agent', healthStatus: 'DEGRADED' },
    ]);
    const { getAgentTelemetry } = await import('../../api/dashboard');
    (getAgentTelemetry as ReturnType<typeof vi.fn>).mockResolvedValue([
      { agentId: 'a-1', runCountToday: 2, totalTokensToday: 1200 },
      { agentId: 'a-2', runCountToday: 1, totalTokensToday: 300 },
    ]);

    const { container } = ui();

    // The labels are static; the aggregates arrive with the queries.
    expect(await screen.findByText('1.5k')).toBeInTheDocument();
    expect(screen.getByText('Tokens · today')).toBeInTheDocument();
    expect(screen.getByText('Runs · today')).toBeInTheDocument();
    expect(screen.getByText('Quiet agents')).toBeInTheDocument();
    // Labels are the shared StatTile casing; the old `.cell .l` markup is gone.
    expect(container.querySelector('.crew-cost .cell')).toBeNull();
    expect(screen.getByText('started across crew')).toBeInTheDocument();
  });
});

// L3 (live QA): the header said "not reported" for recorded tokens while the
// crew tile said "0". A zero total beside runs that recorded no measurement is
// a silence, not a measurement, so the tile must render the silence.
describe('CrewPage crew activity token truth (L3)', () => {
  const silentCrewSummary = {
    activeAgents: 0,
    healthyAgents: 0,
    degradedAgents: 0,
    runningRuns: 0,
    pendingDecisions: 0,
    pendingReviews: 0,
    totalTokensBurned: 0,
    // The header's all-time count is larger; the today tile must use today's.
    runsWithoutUsage: 12,
    runsWithoutUsageToday: 6,
  };

  it('shows not reported instead of a zero when runs recorded no usage', async () => {
    const { getAgentTelemetry, getSummary } = await import('../../api/dashboard');
    (getAgentTelemetry as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (getSummary as ReturnType<typeof vi.fn>).mockResolvedValue(silentCrewSummary);

    ui();

    expect(await screen.findByText('not reported')).toBeInTheDocument();
    expect(screen.getByText('6 runs reported no usage')).toBeInTheDocument();
    expect(screen.queryByText('aggregate across crew')).not.toBeInTheDocument();
  });

  it('keeps a real zero when no run was silent about usage', async () => {
    const { getAgentTelemetry, getSummary } = await import('../../api/dashboard');
    (getAgentTelemetry as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (getSummary as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...silentCrewSummary,
      runsWithoutUsage: 0,
      runsWithoutUsageToday: 0,
    });

    ui();

    const tile = (await screen.findByText('Tokens · today')).closest('[data-slot="stat-tile"]') as HTMLElement;
    await waitFor(() => expect(within(tile).getByText('0')).toBeInTheDocument());
    expect(screen.queryByText('not reported')).not.toBeInTheDocument();
    expect(screen.getByText('aggregate across crew')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Wave 2 B1: the page chrome is the shared token surface. The fleet section
// must be a token Card while every operator behaviour above stays unchanged.
// ---------------------------------------------------------------------------
describe('CrewPage token surfaces (Wave 2 B1)', () => {
  it('renders the fleet section on a token card surface', async () => {
    ui();

    const fleet = await screen.findByRole('heading', { name: /Agents on Crew/ });
    expect(fleet.closest('[data-slot="card"]')).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Task 09: the Crew surface reads at the C component scale. The title is plain
// text, roster actions are the shared 32px control (raised to 44px by the
// coarse-pointer rule), choice rows provide their own 44px target, and every
// preserved behaviour stays.
// ---------------------------------------------------------------------------
describe('CrewPage C surface (Task 09)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('leads with a plain Crew title instead of an emoji-prefixed heading', async () => {
    const { container } = ui();

    const title = await screen.findByRole('heading', { level: 1, name: 'Crew' });
    expect(title.closest('[data-slot="page-header"]')).not.toBeNull();
    expect(title.textContent).toBe('Crew');
    expect(container.textContent).not.toContain('👥');
  });

  it('moves roster actions onto shared controls and keeps icons out of their names', () => {
    ui();

    const leftovers = screen.getByRole('button', { name: /^Select cleanup candidates \(0\)$/i });
    const add = screen.getByRole('button', { name: '+ Add Agent' });
    for (const button of [leftovers, add]) {
      expect(button).toHaveAttribute('data-slot', 'button');
      expect(button.querySelector('svg')).not.toBeNull();
    }
    // The icon is decorative: the emoji never becomes part of the action name.
    expect(leftovers.textContent).not.toContain('🧹');
    expect(leftovers.getAttribute('aria-label')).toBeNull();
  });

  it('gives every recommended-skill row a 44px label target around a native ChoiceControl', async () => {
    const { getRoleDefaults } = await import('../../api/agents');
    (getRoleDefaults as ReturnType<typeof vi.fn>).mockResolvedValue({
      skills: [{ id: 's-1', name: 'Read files' }],
    });
    ui();
    fireEvent.click(screen.getByRole('button', { name: '+ Add Agent' }));
    await openAdvancedSettings();

    const label = (await screen.findByText('Read files')).closest('label');
    expect(label).not.toBeNull();
    expect(label!.className).toContain('min-h-11');
    expect(label!.querySelector('[data-slot="choice-control"]')).not.toBeNull();
  });

  it('folds origin-classified and legacy e2e- fixtures into a collapsed rail and keeps them reachable', async () => {
    const { listAgents } = await import('../../api/agents');
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 'a-1', name: 'SDD BA Agent', healthStatus: 'HEALTHY' },
      { id: 't-1', name: 'Production Agent', healthStatus: 'HEALTHY', origin: 'E2E' },
      // An explicit user origin wins over a misleading e2e- name.
      { id: 'a-2', name: 'e2e-canary', healthStatus: 'HEALTHY', origin: 'USER' },
      // No origin (the current backend): the e2e- harness convention folds.
      { id: 'a-3', name: 'e2e-orphan-agent', healthStatus: 'HEALTHY' },
    ]);
    const { container } = ui();
    await waitFor(() => expect(screen.getAllByTestId('agent-card')).toHaveLength(4));

    const grid = container.querySelector('.crew-grid') as HTMLElement;
    expect(grid).not.toBeNull();
    expect(within(grid).getAllByTestId('agent-card')).toHaveLength(2);
    expect(within(grid).getByText('SDD BA Agent')).toBeInTheDocument();
    expect(within(grid).getByText('e2e-canary')).toBeInTheDocument();

    const rail = container.querySelector('[data-testid="crew-test-rail"]') as HTMLDetailsElement;
    expect(rail).not.toBeNull();
    expect(rail.open).toBe(false);
    expect(within(rail).getByText('Test / stale (2)')).toBeInTheDocument();
    expect(within(rail).getByText('Production Agent')).toBeInTheDocument();
    expect(within(rail).getByText('e2e-orphan-agent')).toBeInTheDocument();
  });

  it('reports a missing name on the field itself', async () => {
    const { listAdkProviders } = await import('../../api/adk');
    (listAdkProviders as ReturnType<typeof vi.fn>).mockResolvedValue(GOVERNED_CORES);
    const { createAgent } = await import('../../api/agents');

    ui();
    fireEvent.click(screen.getByRole('button', { name: '+ Add Agent' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Hire Agent' })).not.toBeDisabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hire Agent' }));

    const name = screen.getByLabelText('Name');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name.getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByText('Name is required')).toBeInTheDocument();
    expect(createAgent).not.toHaveBeenCalled();
  });

  it('names a failed retire by the agent label, never by a short uuid', async () => {
    const { listAgents, retireAgent } = await import('../../api/agents');
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 'abcdef12-3456-7890-abcd-ef1234567890',
        name: 'Atlas-7',
        healthStatus: 'HEALTHY',
      },
    ]);
    (retireAgent as ReturnType<typeof vi.fn>).mockRejectedValue({
      response: { status: 500, data: { message: 'agent store unavailable' } },
    });

    ui();
    await waitFor(() => expect(screen.getAllByTestId('agent-card')).toHaveLength(1));
    fireEvent.click(screen.getByLabelText('select Atlas-7'));
    fireEvent.click(screen.getByRole('button', { name: /retire selected/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    const note = await screen.findByText(/some retires failed/i);
    expect(note).toHaveTextContent('Atlas-7');
    expect(note.textContent).not.toContain('abcdef12');
    expect(note.textContent).not.toContain('⚠');
  });
});

// ---------------------------------------------------------------------------
// Task 09 review: the Add-Agent dialog claims aria-modal, so it must contain
// focus while open, close on Escape and restore the durable opener.
// ---------------------------------------------------------------------------
describe('CrewPage Add Agent dialog containment (Task 09 review)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { listAdkProviders } = await import('../../api/adk');
    (listAdkProviders as ReturnType<typeof vi.fn>).mockResolvedValue(GOVERNED_CORES);
    const { listAgents, getTemplates } = await import('../../api/agents');
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (getTemplates as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it('traps Tab inside, closes on Escape and restores the opener', async () => {
    const user = userEvent.setup();
    ui();
    const opener = screen.getByRole('button', { name: '+ Add Agent' });
    await user.click(opener);

    const dialog = screen.getByRole('dialog', { name: /Add Agent/ });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    const name = screen.getByLabelText('Name');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Hire Agent' })).not.toBeDisabled(),
    );
    await waitFor(() => expect(name).toHaveFocus());

    // Tab from the last control wraps to the first, Shift+Tab from the first
    // wraps to the last; focus never leaves the dialog.
    const close = within(dialog).getByRole('button', { name: 'Close' });
    const hire = screen.getByRole('button', { name: 'Hire Agent' });
    hire.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(close).toHaveFocus();

    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(hire).toHaveFocus();

    // Escape closes only this surface and returns focus to + Add Agent.
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /Add Agent/ })).not.toBeInTheDocument(),
    );
    expect(opener).toHaveFocus();
  });

  it('restores the opener when the backdrop closes the dialog', async () => {
    const user = userEvent.setup();
    const { container } = ui();
    const opener = screen.getByRole('button', { name: '+ Add Agent' });
    await user.click(opener);

    fireEvent.click(container.querySelector('.mini-scrim') as Element);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /Add Agent/ })).not.toBeInTheDocument(),
    );
    expect(opener).toHaveFocus();
  });
});

// ---------------------------------------------------------------------------
// D2: test/stale fixtures belong to the harness, not the home crew. The real
// crew renders first in the grid; test/stale agents fold into one collapsed
// <details> section and stay reachable.
// ---------------------------------------------------------------------------
describe('CrewPage real crew vs test/stale agents (D2)', () => {
  const realCrew = [
    { id: 'a-1', name: 'SDD BA Agent', healthStatus: 'HEALTHY' },
    { id: 'a-2', name: 'Developer Agent', healthStatus: 'HEALTHY' },
    { id: 'a-3', name: 'QA Agent', healthStatus: 'HEALTHY' },
    { id: 'a-4', name: 'Release Steward', healthStatus: 'DEGRADED' },
  ];
  const testCrew = [
    { id: 't-1', name: 'e2e-agent-1', healthStatus: 'HEALTHY' },
    { id: 't-2', name: 'Wf checkout', healthStatus: 'HEALTHY' },
    { id: 't-3', name: 'Nightly Fixture', healthStatus: 'HEALTHY', origin: 'E2E' },
  ];

  async function renderWith(agents: unknown[]) {
    const { listAgents } = await import('../../api/agents');
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue(agents);
    const { container } = ui();
    await waitFor(() => expect(screen.getAllByTestId('agent-card').length).toBeGreaterThan(0));
    return container;
  }

  it('renders the 4 real crew cards first and folds the test agents into a collapsed section', async () => {
    const container = await renderWith([...realCrew, ...testCrew]);

    const details = container.querySelector('details');
    expect(details).not.toBeNull();
    expect(details as HTMLDetailsElement).not.toHaveAttribute('open');
    expect(within(details as HTMLElement).getByText(`Test / stale (${testCrew.length})`)).toBeInTheDocument();

    // The primary grid carries exactly the real crew.
    const primaryCards = container.querySelectorAll('.crew-grid [data-testid="agent-card"]');
    expect(primaryCards).toHaveLength(realCrew.length);
    expect(primaryCards[0].textContent).toContain('SDD BA Agent');

    // Every test/stale card is still rendered (reachable), inside the details.
    expect(within(details as HTMLElement).getAllByTestId('agent-card')).toHaveLength(testCrew.length);
    expect(within(details as HTMLElement).queryByText('e2e-agent-1')).toBeInTheDocument();
    expect(within(details as HTMLElement).queryByText('Wf checkout')).toBeInTheDocument();
    expect(within(details as HTMLElement).queryByText('Nightly Fixture')).toBeInTheDocument();
  });

  it('lets an explicit origin win over a misleading name', async () => {
    const container = await renderWith([
      { id: 'a-real', name: 'e2e-canary', healthStatus: 'HEALTHY', origin: 'USER' },
      { id: 't-real', name: 'Production Agent', healthStatus: 'HEALTHY', origin: 'E2E' },
    ]);

    const primaryCards = container.querySelectorAll('.crew-grid [data-testid="agent-card"]');
    expect(primaryCards).toHaveLength(1);
    expect(primaryCards[0].textContent).toContain('e2e-canary');

    const details = container.querySelector('details') as HTMLElement;
    expect(within(details).getByText('Test / stale (1)')).toBeInTheDocument();
    expect(within(details).getByText('Production Agent')).toBeInTheDocument();
  });
});

// CREW-F13: template defaults can name a model/provider that is not provisioned
// (ali-copilot / alibaba beside the only active ds / deepseek-flash). The Add
// Agent dialog warns before the operator hires into that mismatch.
describe('CrewPage template provider mismatch (CREW-F13)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('warns when the template default model/provider is not provisioned', async () => {
    const { listAgents, getTemplates } = await import('../../api/agents');
    const { listProviders } = await import('../../api/llmProviders');
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (getTemplates as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 't-qa', label: 'QA', agentType: 'ADK', role: 'qa',
        model: 'ali-copilot', provider: 'alibaba', adkProvider: 'orca', description: '',
      },
    ]);
    (listProviders as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 'ds', name: 'ds', type: 'OPENAI', baseUrl: '', apiKeyMasked: '',
        defaultModel: 'deepseek-flash', defaultMaxTokens: 4096, active: true,
        createdAt: '2026-01-01T00:00:00Z', updatedAt: null,
      },
    ]);

    ui();
    fireEvent.click(screen.getByRole('button', { name: '+ Add Agent' }));
    const dialog = screen.getByRole('dialog', { name: /Add Agent/ });
    await within(dialog).findByRole('option', { name: 'QA' });
    await userEvent.selectOptions(
      within(dialog).getByLabelText('What should it help with? (Role)'),
      'qa',
    );

    const warning = await within(dialog).findByTestId('template-provider-warning');
    expect(warning).toHaveTextContent(/ali-copilot/);
    expect(warning).toHaveTextContent(/alibaba/);
    expect(warning).toHaveTextContent(/Template default/);
    expect(warning).toHaveTextContent(/ds\/deepseek-flash/);
  });

  it('names an operator-typed model as the Model, not a template default', async () => {
    const { listAgents, getTemplates } = await import('../../api/agents');
    const { listProviders } = await import('../../api/llmProviders');
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (getTemplates as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 't-qa', label: 'QA', agentType: 'ADK', role: 'qa',
        model: 'ali-copilot', provider: 'alibaba', adkProvider: 'orca', description: '',
      },
    ]);
    (listProviders as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        id: 'ds', name: 'ds', type: 'OPENAI', baseUrl: '', apiKeyMasked: '',
        defaultModel: 'deepseek-flash', defaultMaxTokens: 4096, active: true,
        createdAt: '2026-01-01T00:00:00Z', updatedAt: null,
      },
    ]);

    ui();
    fireEvent.click(screen.getByRole('button', { name: '+ Add Agent' }));
    const dialog = screen.getByRole('dialog', { name: /Add Agent/ });
    await within(dialog).findByRole('option', { name: 'QA' });
    await userEvent.selectOptions(
      within(dialog).getByLabelText('What should it help with? (Role)'),
      'qa',
    );
    await userEvent.selectOptions(within(dialog).getByLabelText('AI Engine & Model'), '__custom__');

    const modelInput = await within(dialog).findByLabelText('Custom model');
    fireEvent.change(modelInput, { target: { value: 'gpt-4o-mini' } });

    const warning = await within(dialog).findByTestId('template-provider-warning');
    await waitFor(() => expect(warning).toHaveTextContent('Model gpt-4o-mini'));
    expect(warning).toHaveTextContent(/template provider alibaba/);
    expect(warning).not.toHaveTextContent(/Template default/);
  });
});

// ---------------------------------------------------------------------------
// Wave C PR C4: the Add Agent dialog leads with three plain-language fields;
// secondary settings stay behind a collapsed Advanced settings disclosure.
// ---------------------------------------------------------------------------
describe('CrewPage Add Agent progressive disclosure (Wave C C4)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { listAdkProviders } = await import('../../api/adk');
    (listAdkProviders as ReturnType<typeof vi.fn>).mockResolvedValue(GOVERNED_CORES);
    const { getTemplates } = await import('../../api/agents');
    (getTemplates as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    const { getOrcaCapabilities } = await import('../../api/orcaRuntime');
    (getOrcaCapabilities as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: false });
  });

  it('shows only Name, the role prompt and the unified AI Engine & Model selector by default', async () => {
    ui();
    await userEvent.click(screen.getByRole('button', { name: '+ Add Agent' }));
    const dialog = screen.getByRole('dialog', { name: /Add Agent/ });

    expect(within(dialog).getByLabelText('Name')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('What should it help with? (Role)')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('AI Engine & Model')).toBeInTheDocument();

    const toggle = within(dialog).getByRole('button', { name: /advanced settings/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(dialog).queryByLabelText('Model (optional)')).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Agent core')).not.toBeInTheDocument();
    expect(within(dialog).queryByText('Execution mode')).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Effort')).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('Worktree policy')).not.toBeInTheDocument();

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(dialog).getByLabelText('Agent core')).toBeInTheDocument();
    expect(within(dialog).getByText('Execution mode')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Effort')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Worktree policy')).toBeInTheDocument();
  });

  it('surfaces discovered models including Qoder models in the unified selector', async () => {
    const { getOrcaCapabilities } = await import('../../api/orcaRuntime');
    (getOrcaCapabilities as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      agents: [
        { id: 'opencode', name: 'OpenCode' },
        { id: 'qoder', name: 'Qoder' },
      ],
      modelsByAgent: {
        opencode: [{ id: 'oc-model-1', label: 'OpenCode Model 1' }],
        qoder: [{ id: 'qoder-efficient', label: 'Qoder Efficient' }],
      },
    });
    const { createAgent } = await import('../../api/agents');
    (createAgent as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'agent-qoder' });

    ui();
    await userEvent.click(screen.getByRole('button', { name: '+ Add Agent' }));
    const dialog = screen.getByRole('dialog', { name: /Add Agent/ });
    const selector = within(dialog).getByLabelText('AI Engine & Model') as HTMLSelectElement;

    await within(dialog).findByRole('option', { name: /Qoder Efficient/ });
    const qoderOption = Array.from(selector.options)
      .find((option) => option.text.includes('Qoder Efficient'));
    expect(qoderOption).toBeDefined();

    await userEvent.selectOptions(selector, qoderOption!.value);
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Qoder Agent');
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Hire Agent' })).not.toBeDisabled(),
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Hire Agent' }));

    await waitFor(() => expect(createAgent).toHaveBeenCalledTimes(1));
    expect(createAgent).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Qoder Agent',
      adkProvider: 'opencode',
      orcaAgentId: 'qoder',
      orcaModelId: 'qoder-efficient',
    }));
  });

  it('closes from the header Close button and constrains the dialog height', async () => {
    ui();
    const opener = screen.getByRole('button', { name: '+ Add Agent' });
    await userEvent.click(opener);
    const dialog = screen.getByRole('dialog', { name: /Add Agent/ });

    expect(dialog.className).toContain('max-h-[85vh]');
    expect(dialog.className).toContain('overflow-y-auto');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: /Add Agent/ })).not.toBeInTheDocument();
    await waitFor(() => expect(opener).toHaveFocus());
  });
});
