import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render as rtlRender, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { AgentCard } from '../AgentCard';
import { listProviders } from '../../api/llmProviders';
import { formatTimestamp } from '../../utils/formatTime';
import type { Agent, AgentHealthStatus, LlmProvider } from '../../types';

vi.mock('../../api/llmProviders', () => ({
  listProviders: vi.fn(),
}));

/**
 * AgentCard reads the active provider through the shared `llm-providers`
 * query, so every render needs a query client. Tests that exercise the
 * effective-model label seed that cache; the rest resolve the mocked GET empty.
 */
function testClient(providers?: LlmProvider[]): QueryClient {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (providers) qc.setQueryData<LlmProvider[]>(['llm-providers'], providers);
  return qc;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listProviders).mockResolvedValue([]);
});

function render(ui: ReactElement, client: QueryClient = testClient()) {
  return rtlRender(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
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

const baseAgent: Agent = {
  id: 'a-1',
  name: 'Test Agent',
  description: '',
  agentType: 'ADK',
  role: 'dev',
  model: '',
  provider: '',
  healthStatus: 'HEALTHY',
  lastProbedAt: '2026-01-01T00:00:00Z',
  createdAt: '2026-01-01T00:00:00Z',
};

/** Props other than the agent: the cases below only vary the agent itself. */
const cardProps = {};

describe('AgentCard pickup eligibility', () => {
  it('flags an agent that cannot receive cards, with the reason in the title', () => {
    render(
      <AgentCard
        agent={{
          ...baseAgent,
          pickupEligible: false,
          pickupIneligibleReasons: ['PICKUP_DISABLED'],
          lastProbedAt: null,
        }}
        {...cardProps}
      />,
    );

    const badge = screen.getByText('Pickup off');
    expect(badge).toBeVisible();
    expect(badge.getAttribute('title')).toContain('PICKUP_DISABLED');
  });

  it('renders no pickup badge for an eligible agent', () => {
    render(<AgentCard agent={{ ...baseAgent, pickupEligible: true }} {...cardProps} />);

    expect(screen.queryByText('Pickup off')).toBeNull();
  });

  it('names the last-probed stamp in the title alongside the reason', () => {
    render(
      <AgentCard
        agent={{
          ...baseAgent,
          pickupEligible: false,
          pickupIneligibleReasons: ['PICKUP_DISABLED'],
          lastProbedAt: '2026-09-16T00:00:00Z',
        }}
        {...cardProps}
      />,
    );

    const title = screen.getByText('Pickup off').getAttribute('title') ?? '';
    expect(title).toContain('PICKUP_DISABLED');
    expect(title).toContain('last probed');
    expect(title).toContain('2026-09-16T00:00:00Z');
  });

  it('falls back to a placeholder when the backend reports no reasons', () => {
    render(
      <AgentCard
        agent={{
          ...baseAgent,
          pickupEligible: false,
          pickupIneligibleReasons: [],
          lastProbedAt: null,
        }}
        {...cardProps}
      />,
    );

    expect(screen.getByText('Pickup off').getAttribute('title')).toContain('no reason reported');
  });

  it('keeps the full role reachable via the title when the long role is truncated visually', () => {
    const longRole =
      'AI operator assistant for the Aria Conductor. Helps manage AI agents, execute commands, and answer system questions.';
    render(<AgentCard agent={{ ...baseAgent, role: longRole }} {...cardProps} />);

    const roleTag = screen.getByText(longRole);
    expect(roleTag.className).toContain('role-tag');
    expect(roleTag.getAttribute('title')).toBe(longRole);
  });
});

/**
 * UI polish: the header carries identity only and every pill sits on its own
 * wrapping row, so a badge can never be pushed past the card's clipped edge.
 */
describe('AgentCard header anatomy (UI polish)', () => {
  it('keeps the name and the pills on separate rows inside the card', () => {
    render(
      <AgentCard
        agent={{
          ...baseAgent,
          name: 'SDD DEV Agent',
          adkProvider: 'opencode',
          pickupEligible: false,
          pickupIneligibleReasons: ['PICKUP_DISABLED'],
        }}
        {...cardProps}
      />,
    );

    const card = screen.getByRole('button', { name: 'Open details for SDD DEV Agent' });
    const name = screen.getByText('SDD DEV Agent');
    const noPickup = screen.getByText('Pickup off');

    // The identity row is not a badge row: badges cannot steal the title's width.
    expect(name.closest('[data-slot="agent-card-badges"]')).toBeNull();

    // Every pill — including "Pickup off" — lives inside the card, in a row that
    // wraps instead of overflowing the card's `overflow: hidden` box.
    expect(noPickup.closest('.crew-card')).toBe(card);
    const pillRow = noPickup.parentElement as HTMLElement;
    expect(pillRow.getAttribute('data-slot')).toBe('agent-card-badges');
    expect(pillRow.className).toContain('flex-wrap');
    expect(screen.getByText('Healthy').closest('[data-slot="agent-card-badges"]')).toBe(pillRow);
  });

  it('derives avatar initials from the name, not from the trailing word', () => {
    const { unmount } = render(<AgentCard agent={{ ...baseAgent, name: 'SDD BA Agent' }} {...cardProps} />);
    expect(screen.getByText('SB')).toBeInTheDocument();
    unmount();

    render(<AgentCard agent={{ ...baseAgent, name: 'SDD QA Agent' }} {...cardProps} />);
    expect(screen.getByText('SQ')).toBeInTheDocument();
    expect(screen.queryByText('SA')).toBeNull();
  });

  it('falls back to the first two characters of a single-word name', () => {
    render(<AgentCard agent={{ ...baseAgent, name: 'Atlas' }} {...cardProps} />);

    expect(screen.getByText('AT')).toBeInTheDocument();
  });
});

/**
 * UI polish: the runtime badge is the canonical `core/mode` label. An unknown
 * mode degrades to the core alone — never a literal `?`.
 */
describe('AgentCard runtime badge (UI polish)', () => {
  it('shows the backend default mode when the stored mode is null', () => {
    render(<AgentCard agent={{ ...baseAgent, adkProvider: 'opencode' }} {...cardProps} />);

    expect(screen.getByText('orca/SANDBOX')).toBeInTheDocument();
    expect(screen.queryByText(/\?/)).toBeNull();
    // Guards the reported `opencode · ?` regression exactly.
    expect(screen.queryByText(/orca · \?/)).toBeNull();
  });

  it('shows the canonical core/mode pair when both are known', () => {
    render(
      <AgentCard
        agent={{ ...baseAgent, adkProvider: 'qoder', executionMode: 'SANDBOX' }}
        {...cardProps}
      />,
    );

    expect(screen.getByText('orca/SANDBOX')).toBeInTheDocument();
    expect(screen.queryByText(/\?/)).toBeNull();
  });

  it('names a missing runtime instead of rendering a bare question mark', () => {
    render(<AgentCard agent={{ ...baseAgent, adkProvider: undefined }} {...cardProps} />);

    expect(screen.getByText('runtime unknown')).toBeInTheDocument();
    expect(screen.queryByText(/\?/)).toBeNull();
  });
});

describe('AgentCard day stats', () => {
  it('reports runs and recorded tokens without a fabricated dollar estimate', () => {
    render(
      <AgentCard
        agent={baseAgent}
        telemetry={{ agentId: 'a-1', totalTokensToday: 1500, runCountToday: 7 }}
        {...cardProps}
      />,
    );

    expect(screen.getByText('Runs · today')).toBeInTheDocument();
    expect(screen.getByText('7')).toBeInTheDocument();
    expect(screen.getByText('Tokens · today')).toBeInTheDocument();
    expect(screen.getByText('1.5K')).toBeInTheDocument();
    expect(screen.queryByText(/spend/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
  });

  // L3 (live QA): runs that recorded no measurement rendered as "0" tokens.
  // A zero total over runs is the absence of a measurement, not a measured zero.
  it('renders not reported for a zero token total beside recorded runs', () => {
    render(
      <AgentCard
        agent={baseAgent}
        telemetry={{ agentId: 'a-1', totalTokensToday: 0, runCountToday: 3 }}
        {...cardProps}
      />,
    );

    const tokens = screen.getByText('Tokens · today').parentElement as HTMLElement;
    expect(tokens).toHaveTextContent('Not reported');
    // The run count is still a measurement and stays a number.
    expect(screen.getByText('Runs · today').parentElement).toHaveTextContent('3');
    expect(tokens).not.toHaveTextContent(/^0$/);
  });

  it('keeps a real zero when the agent had no runs at all', () => {
    render(
      <AgentCard
        agent={baseAgent}
        telemetry={{ agentId: 'a-1', totalTokensToday: 0, runCountToday: 0 }}
        {...cardProps}
      />,
    );

    // A quiet day stays quiet; no token stat is drawn at all.
    expect(screen.queryByText('Tokens · today')).not.toBeInTheDocument();
    expect(screen.getByText('Quiet today')).toBeInTheDocument();
  });
});

/**
 * L6 (live QA): the crew card carried only a lifecycle pill and a core/mode
 * badge — no model, no last-seen. These are the real fields the agent API
 * serves; nothing here is a heartbeat, and a missing field says so instead of
 * disappearing.
 */
describe('AgentCard identity facts (L6)', () => {
  it('shows the model the agent records', () => {
    render(<AgentCard agent={{ ...baseAgent, model: 'gpt-4o-mini' }} {...cardProps} />);

    expect(screen.getByText('gpt-4o-mini')).toBeInTheDocument();
  });

  it('says model not set rather than leaving the field out', () => {
    render(<AgentCard agent={{ ...baseAgent, model: '' }} {...cardProps} />);

    expect(screen.getByText('model not set')).toBeInTheDocument();
  });

  it('names the active provider default model when the agent records none', () => {
    render(
      <AgentCard agent={{ ...baseAgent, model: '' }} {...cardProps} />,
      testClient([ACTIVE_PROVIDER]),
    );

    expect(screen.getByText('gpt-5 (active)')).toBeInTheDocument();
    expect(screen.queryByText('model not set')).not.toBeInTheDocument();
  });

  it('shows the Orca agent and model instead of the platform host LLM for Orca-backed agents', () => {
    render(
      <AgentCard
        agent={{
          ...baseAgent,
          provider: 'orca',
          adkProvider: 'orca',
          model: 'gpt-4o-mini',
          orcaAgentId: 'qoder',
          orcaModelId: 'qoder-efficient',
        }}
        {...cardProps}
      />,
      testClient([ACTIVE_PROVIDER]),
    );

    expect(screen.getByText('qoder · qoder-efficient')).toBeInTheDocument();
    expect(screen.queryByText('gpt-4o-mini')).not.toBeInTheDocument();
    expect(screen.queryByText('gpt-5 (active)')).not.toBeInTheDocument();
  });

  it('shows the last recorded probe as the last-seen signal', () => {
    render(
      <AgentCard
        agent={{ ...baseAgent, lastProbedAt: '2026-09-16T12:00:00Z' }}
        {...cardProps}
      />,
    );

    const seen = screen.getByText(/last probed/i);
    // Same formatter the rest of the dashboard uses, so the assertion is
    // timezone-independent.
    expect(seen).toHaveTextContent(`last probed ${formatTimestamp('2026-09-16T12:00:00Z')}`);
    // The wording must not claim a live connection.
    expect(seen.getAttribute('title') ?? '').toMatch(/not a (live )?heartbeat/i);
  });

  it('shows Not checked instead of Healthy + Never probed when no probe was recorded', () => {
    render(<AgentCard agent={{ ...baseAgent, lastProbedAt: null }} {...cardProps} />);

    expect(screen.getByText('Not checked')).toBeInTheDocument();
    expect(screen.queryByText('Healthy')).not.toBeInTheDocument();
    expect(screen.queryByText('Never probed')).not.toBeInTheDocument();
  });

  it('keeps Healthy a lifecycle label and dates it in the title', () => {
    render(
      <AgentCard
        agent={{ ...baseAgent, createdAt: '2026-01-02T12:00:00Z' }}
        {...cardProps}
      />,
    );

    const pill = screen.getByText('Healthy');
    const title = pill.closest('[title]')?.getAttribute('title') ?? '';
    expect(title).toMatch(/lifecycle/i);
    expect(title).toContain(formatTimestamp('2026-01-02T12:00:00Z'));
  });
});

/**
 * UX-3: the status pill renders the agent lifecycle flag (set at creation /
 * retire, not a live probe), so the labels must not claim online/offline
 * connectivity. Active / Degraded / Retired describe the flag honestly; the
 * underlying LiveStatus values stay as CSS class hooks.
 */
describe('AgentCard lifecycle status labels (UX-3)', () => {
  it('labels a HEALTHY agent "Healthy" instead of a probed-sounding "Online"', () => {
    render(<AgentCard agent={baseAgent} {...cardProps} />);

    expect(screen.getByText('Healthy')).toBeInTheDocument();
    expect(screen.queryByText('Online')).not.toBeInTheDocument();
  });

  it('labels a DEGRADED agent "Degraded" instead of "Idle"', () => {
    render(<AgentCard agent={{ ...baseAgent, healthStatus: 'DEGRADED' }} {...cardProps} />);

    expect(screen.getByText('Degraded')).toBeInTheDocument();
    expect(screen.queryByText('Idle')).not.toBeInTheDocument();
  });

  it('labels a RETIRED agent "Retired" instead of "Offline"', () => {
    render(<AgentCard agent={{ ...baseAgent, healthStatus: 'RETIRED' }} {...cardProps} />);

    expect(screen.getByText('Retired')).toBeInTheDocument();
    expect(screen.queryByText('Offline')).not.toBeInTheDocument();
  });
});

/**
 * Task 09: the card states what it knows. Missing health is Unknown (not
 * Active), an unhealthy agent is not the same as a retired one, a silent token
 * total is not a measured zero, and long identity wraps instead of clipping.
 */
describe('AgentCard C identity and honest states (Task 09)', () => {
  it('wraps a long name and role on two lines instead of truncating them', () => {
    const longName =
      'Release Steward for the Atlas programme with an unusually long descriptive name';
    const longRole =
      'AI operator assistant for the Aria Conductor. Helps manage AI agents, execute commands, and answer system questions.';
    render(<AgentCard agent={{ ...baseAgent, name: longName, role: longRole }} {...cardProps} />);

    const name = screen.getByText(longName);
    expect(name.className).toContain('line-clamp-2');
    expect(name.className).toContain('break-words');
    expect(name.className).not.toContain('truncate');
    expect(name.getAttribute('title')).toBe(longName);

    const role = screen.getByText(longRole);
    expect(role.className).toContain('role-tag');
    expect(role.className).toContain('line-clamp-2');
    expect(role.className).not.toContain('truncate');
    expect(role.getAttribute('title')).toBe(longRole);
  });

  it('renders unreported health as Unknown instead of claiming the agent is Healthy', () => {
    render(
      <AgentCard
        agent={{ ...baseAgent, healthStatus: undefined as unknown as AgentHealthStatus }}
        {...cardProps}
      />,
    );

    expect(screen.getByText('Unknown')).toBeInTheDocument();
    expect(screen.queryByText('Healthy')).not.toBeInTheDocument();
  });

  it('keeps an unhealthy agent distinct from a retired one', () => {
    render(<AgentCard agent={{ ...baseAgent, healthStatus: 'UNHEALTHY' }} {...cardProps} />);

    expect(screen.getByText('Unhealthy')).toBeInTheDocument();
    expect(screen.queryByText('Retired')).not.toBeInTheDocument();
  });

  it('does not turn a silent token total into a measured zero', () => {
    render(
      <AgentCard
        agent={baseAgent}
        telemetry={{ agentId: 'a-1', totalTokensToday: 0, runCountToday: 4 }}
        {...cardProps}
      />,
    );

    expect(screen.getByText('Not reported')).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
    expect(screen.getByText('Not reported').getAttribute('title')).toMatch(/no token total/i);
  });

  it('reports a missing telemetry row as unreported, not as zero tokens', () => {
    render(<AgentCard agent={baseAgent} {...cardProps} />);

    // A run count of zero is observable; a token total with no telemetry row is not.
    expect(screen.getByText('0')).toBeInTheDocument();
    expect(screen.getByTitle('No telemetry row was recorded for this agent today.')).toHaveTextContent('—');
  });

  it('gives the bulk-select control its own 44px label row', () => {
    render(<AgentCard agent={baseAgent} selected={false} onSelect={() => {}} {...cardProps} />);

    const box = screen.getByLabelText('Select Test Agent for bulk retire');
    const row = box.closest('label');
    expect(row).not.toBeNull();
    expect(row!.className).toContain('min-h-11');
    expect(box).toHaveAttribute('data-slot', 'choice-control');
  });

  it('keeps health, runtime and pickup capability as separate readable signals', () => {
    render(
      <AgentCard
        agent={{
          ...baseAgent,
          adkProvider: 'opencode',
          executionMode: 'SANDBOX',
          pickupEligible: false,
          pickupIneligibleReasons: ['PICKUP_DISABLED'],
        }}
        {...cardProps}
      />,
    );

    expect(screen.getByText('Healthy')).toBeInTheDocument();
    expect(screen.getByText(/orca/)).toBeInTheDocument();
    expect(screen.getByText('Pickup off')).toBeInTheDocument();
    expect(screen.queryByText(/Active.*orca/)).not.toBeInTheDocument();
  });
});

describe('AgentCard selection target (CREW-F18)', () => {
  it('gives the bulk-retire checkbox a full 44px hit target', () => {
    render(<AgentCard agent={baseAgent} onSelect={() => {}} />);

    const checkbox = screen.getByLabelText('Select Test Agent for bulk retire');
    const target = checkbox.closest('label') as HTMLElement;
    expect(target).not.toBeNull();
    expect(target.className).toContain('min-h-11');
    expect(target.className).toContain('min-w-11');
  });
});
