import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import AgentTeam, { isTestOrStaleAgent } from '../AgentTeam';
import { listAgents } from '../../api/agents';
import { listProviders } from '../../api/llmProviders';
import type { Agent, AgentHealthStatus, LlmProvider } from '../../types';

vi.mock('../../api/agents', () => ({
  listAgents: vi.fn(),
}));

vi.mock('../../api/llmProviders', () => ({
  listProviders: vi.fn(),
}));

/**
 * Overview shares this component's identity language with the Crew cards, so
 * these cases pin the labels and the test/stale fold here (not through the
 * Overview page, which is unchanged).
 */
const BASE: Agent = {
  id: 'base',
  name: '',
  description: '',
  agentType: 'ADK',
  role: '',
  model: '',
  provider: '',
  healthStatus: 'HEALTHY',
  createdAt: '2026-01-01T00:00:00Z',
};

/** A stored agent, optionally with the backend origin the type does not model. */
function agent(overrides: Partial<Agent> & { origin?: string }): Agent {
  return { ...BASE, ...overrides } as Agent;
}

const real = [
  agent({ id: 'a-1', name: 'Dev Agent', role: 'dev' }),
  agent({ id: 'a-2', name: 'QA Agent', role: 'qa' }),
  agent({ id: 'a-3', name: 'Review Agent', role: 'review' }),
  agent({ id: 'a-4', name: 'Ops Agent', role: 'ops' }),
];
const testAgents = Array.from({ length: 30 }, (_, i) =>
  agent({ id: `t-${i}`, name: `e2e-agent-${i}` }));

function ui(qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AgentTeam />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const ACTIVE_PROVIDER: LlmProvider = {
  id: 'p-1',
  name: 'OpenAI',
  type: 'OPENAI',
  baseUrl: 'https://api.openai.com/v1',
  apiKeyMasked: 'sk-…',
  defaultModel: 'gpt-5',
  defaultMaxTokens: 4096,
  active: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: null,
};

const visibleRows = (container: HTMLElement) => container.querySelectorAll('.agent');

beforeEach(() => {
  vi.clearAllMocks();
  // The crew shares the providers query with Overview/Settings; a cold load
  // resolves it over the network rather than relying on a pre-seeded cache.
  vi.mocked(listProviders).mockResolvedValue([]);
});

describe('AgentTeam identity (Task 09)', () => {
  beforeEach(() => {
    vi.mocked(listAgents).mockResolvedValue([]);
  });

  it('renders name, role/model, health, runtime and pickup as separate signals', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      agent({
        id: 'a-1',
        name: 'Atlas-7',
        role: 'dev',
        model: 'gpt-4o',
        healthStatus: 'HEALTHY',
        lastProbedAt: '2026-01-02T00:00:00Z',
        adkProvider: 'opencode',
        executionMode: 'HOST',
      }),
      agent({
        id: 'a-2',
        name: 'Sick Agent',
        role: 'qa',
        model: '',
        healthStatus: 'UNHEALTHY',
        pickupEligible: false,
        pickupIneligibleReasons: ['PICKUP_DISABLED'],
      }),
      agent({ id: 'a-3', name: 'Degraded Agent', role: 'dev', model: 'x', healthStatus: 'DEGRADED' }),
    ]);
    ui();

    expect(await screen.findByText('Atlas-7')).toBeInTheDocument();
    // CREW-F18 vocabulary: HEALTHY reads "Healthy" here as on the crew card
    // and drawer, never the older "Active".
    expect(screen.getAllByText('Healthy').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Active')).not.toBeInTheDocument();
    // A missing model is stated, never rendered as an empty line.
    expect(screen.getByText('qa · no model selected')).toBeInTheDocument();
    expect(screen.getByText('Pickup off')).toBeInTheDocument();
  });

  it('shows Not checked for a HEALTHY agent with no recorded probe', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      agent({ id: 'a-1', name: 'Unprobed Agent', role: 'dev', model: 'x', healthStatus: 'HEALTHY' }),
    ]);
    ui();

    expect(await screen.findByText('Not checked')).toBeInTheDocument();
    expect(screen.queryByText('Healthy')).not.toBeInTheDocument();
  });

  it('shows the Orca agent and model for Orca-backed agents, not the host LLM default', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      agent({
        id: 'a-orca',
        name: 'Orca Agent',
        role: 'dev',
        model: 'gpt-4o',
        provider: 'orca',
        adkProvider: 'orca',
        orcaAgentId: 'qoder',
        orcaModelId: 'qoder-efficient',
      }),
    ]);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData<LlmProvider[]>(['llm-providers'], [ACTIVE_PROVIDER]);
    ui(qc);

    expect(await screen.findByText('dev · qoder · qoder-efficient')).toBeInTheDocument();
    expect(screen.queryByText(/gpt-5/)).not.toBeInTheDocument();
  });

  it('names the active provider default model when the agent records none', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      agent({ id: 'a-1', name: 'PA Agent', role: 'qa', model: '' }),
    ]);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData<LlmProvider[]>(['llm-providers'], [ACTIVE_PROVIDER]);
    ui(qc);

    expect(await screen.findByText('qa · gpt-5 (active)')).toBeInTheDocument();
    expect(screen.queryByText('qa · no model selected')).not.toBeInTheDocument();
  });

  it('keeps no model selected when no active provider is cached', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      agent({ id: 'a-1', name: 'PA Agent', role: 'qa', model: '' }),
    ]);
    ui();

    expect(await screen.findByText('qa · no model selected')).toBeInTheDocument();
  });

  it('labels an unnamed agent as a human "Unknown agent", not an id', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      agent({ id: 'abcdef12-3456', name: '   ', healthStatus: undefined as unknown as AgentHealthStatus }),
      agent({ id: 'a-2', name: 'Named Agent', healthStatus: 'HEALTHY' }),
    ]);
    ui();

    expect(await screen.findByText('Unknown agent')).toBeInTheDocument();
    // Missing health is its own state, never optimistically "Healthy"/"Active".
    expect(screen.getAllByText('Unknown')).toHaveLength(1);
    expect(screen.queryByText('abcdef12')).not.toBeInTheDocument();
  });

  it('drops retired agents from both the home crew and the rail', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      agent({ id: 'a-1', name: 'Home Agent', healthStatus: 'HEALTHY' }),
      agent({ id: 'a-2', name: 'Retired Agent', healthStatus: 'RETIRED' }),
    ]);
    ui();

    expect(await screen.findByText('Home Agent')).toBeInTheDocument();
    expect(screen.queryByText('Retired Agent')).not.toBeInTheDocument();
  });
});

describe('AgentTeam test/stale fold semantics (Task 09)', () => {
  beforeEach(() => {
    vi.mocked(listAgents).mockResolvedValue([]);
  });

  it('folds E2E and legacy e2e- fixtures, but never a USER-origin agent', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      agent({ id: 'a-1', name: 'SDD BA Agent', role: 'dev', model: 'x', healthStatus: 'HEALTHY' }),
      agent({ id: 'a-2', name: 'Production Agent', role: 'dev', model: 'x', healthStatus: 'HEALTHY', origin: 'E2E' }),
      // An explicit user origin wins over a misleading e2e- name.
      agent({ id: 'a-3', name: 'e2e-canary', role: 'dev', model: 'x', healthStatus: 'HEALTHY', origin: 'USER' }),
      // No origin (the current backend): the e2e- harness convention folds.
      agent({ id: 'a-4', name: 'e2e-agent-1', role: 'dev', model: 'x', healthStatus: 'HEALTHY' }),
      agent({ id: 'a-5', name: 'e2e-retired', role: 'dev', model: 'x', healthStatus: 'RETIRED' }),
    ]);
    const { container } = ui();

    expect(await screen.findByText('SDD BA Agent')).toBeInTheDocument();
    const rail = container.querySelector('[data-testid="agent-team-test-rail"]') as HTMLElement;
    expect(rail).not.toBeNull();
    expect(screen.getByRole('button', { name: /show test \/ stale \(2\)/i })).toHaveAttribute('aria-expanded', 'false');

    // Folded: classified E2E and the name-convention fixture.
    await userEvent.click(screen.getByRole('button', { name: /show test \/ stale \(2\)/i }));
    expect(rail.contains(screen.getByText('Production Agent'))).toBe(true);
    expect(rail.contains(screen.getByText('e2e-agent-1'))).toBe(true);
    // Never folded: the home agent and an explicit USER origin.
    expect(rail.contains(screen.getByText('SDD BA Agent'))).toBe(false);
    expect(rail.contains(screen.getByText('e2e-canary'))).toBe(false);
    // RETIRED is filtered before folding.
    expect(screen.queryByText('e2e-retired')).not.toBeInTheDocument();
    // The fold is still reachable and keeps the row/action shape.
    expect(rail.querySelectorAll('[data-agent]')).toHaveLength(2);
  });

  it('says the crew is empty when every visible agent is folded', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      agent({ id: 'a-1', name: 'e2e-agent-1', healthStatus: 'HEALTHY' }),
    ]);
    ui();

    expect(
      await screen.findByText('No home crew agents — test / stale agents are folded below.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /show test \/ stale \(1\)/i })).toBeInTheDocument();
  });

  it('classifies by origin when present and by the e2e- convention otherwise', () => {
    expect(isTestOrStaleAgent({ name: 'e2e-anything' })).toBe(true);
    expect(isTestOrStaleAgent({ name: 'Atlas-7' })).toBe(false);
    // Origin is authoritative in both directions.
    expect(isTestOrStaleAgent({ name: 'e2e-canary', origin: 'USER' })).toBe(false);
    expect(isTestOrStaleAgent({ name: 'user', origin: 'user' })).toBe(false);
    expect(isTestOrStaleAgent({ name: 'Production Agent', origin: 'E2E' })).toBe(true);
    expect(isTestOrStaleAgent({ name: 'e2e-lowercase', origin: 'e2e' })).toBe(true);
  });
});

describe('AgentTeam real crew vs test/stale agents', () => {
  it('shows 4 real crew rows and folds 30 test agents behind one collapsed section', async () => {
    vi.mocked(listAgents).mockResolvedValue([...real, ...testAgents]);
    const { container } = ui();

    await screen.findByText('Dev Agent');
    expect(visibleRows(container)).toHaveLength(4);
    expect(screen.getByText(/4 registered/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /show test \/ stale \(30\)/i })).toBeInTheDocument();
    expect(screen.queryByText('e2e-agent-0')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /show test \/ stale \(30\)/i }));
    expect(visibleRows(container)).toHaveLength(34);
  });

  it('lets an explicit origin win over the naming convention', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      agent({ id: 'a-real', name: 'e2e-canary', origin: 'USER' }),
      agent({ id: 'a-test', name: 'Nightly Fixture', origin: 'E2E' }),
    ]);
    const { container } = ui();

    await screen.findByText('e2e-canary');
    expect(visibleRows(container)).toHaveLength(1);
    expect(screen.getByRole('button', { name: /show test \/ stale \(1\)/i })).toBeInTheDocument();
    expect(screen.queryByText('Nightly Fixture')).not.toBeInTheDocument();
  });

  it('never puts a destructive action in the test/stale rail and keeps retired agents out', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      ...real,
      agent({ id: 't-gone', name: 'e2e-retired', healthStatus: 'RETIRED' }),
      agent({ id: 't-live', name: 'e2e-live' }),
    ]);
    ui();

    await screen.findByText('Dev Agent');
    expect(screen.getByRole('button', { name: /show test \/ stale \(1\)/i })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /show test \/ stale \(1\)/i }));

    expect(screen.getByText('e2e-live')).toBeInTheDocument();
    expect(screen.queryByText('e2e-retired')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retire/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /open crew/i })).toBeInTheDocument();
  });
});
