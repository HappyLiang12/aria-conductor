import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import OpsPage from '../OpsPage';
import client from '../../api/client';
import { listRuns } from '../../api/runs';
import { getSummary, getRecentActivity } from '../../api/dashboard';
import { listAgents } from '../../api/agents';
import { formatTimestamp } from '../../utils/formatTime';
import type { Agent, Approval, ActivityEvent, Run } from '../../types';

// ---------------------------------------------------------------------------
// Task 15 fix round 1 (I1): native permission asks reach the Ops pending
// surface too. It must render the normalized kind/expiry exactly like the
// Review panels, and its /decide calls must carry the operator session's CSRF
// header (the route is operator-only since Task 12).
// ---------------------------------------------------------------------------

vi.mock('../../api/runs', () => ({
  listRuns: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../api/dashboard', () => ({
  getSummary: vi.fn().mockResolvedValue({
    activeAgents: 0,
    runningRuns: 0,
    pendingDecisions: 0,
    pendingReviews: 0,
    totalTokensBurned: 0,
  }),
  getRecentActivity: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../api/agents', () => ({
  listAgents: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../components/HousekeepingPanel', () => ({ default: () => null }));

const NATIVE_ASK_REASON =
  'Native permission request req-42 from session sess-7 for tool write_file (NATIVE_TOOL)';
const NATIVE_ASK_EXPIRES_AT = '2026-09-22T12:05:00Z';

function nativeAsk(): Approval {
  return {
    id: 'a-native',
    runId: 'run-abc',
    toolCallId: null,
    status: 'PENDING',
    reason: NATIVE_ASK_REASON,
    requestedAt: '2026-09-22T11:55:00Z',
    decidedAt: null,
    expiresAt: NATIVE_ASK_EXPIRES_AT,
    askType: 'APPROVAL',
  } as Approval;
}

function gateAsk(): Approval {
  return {
    id: 'a-gate',
    runId: 'run-abc',
    toolCallId: 'tc-1',
    status: 'PENDING',
    reason: 'Task-level approval',
    requestedAt: '2026-09-22T11:55:00Z',
    decidedAt: null,
    expiresAt: NATIVE_ASK_EXPIRES_AT,
    askType: 'APPROVAL',
  } as Approval;
}

/** The shared axios adapter: serves the pending list and records every request. */
const originalAdapter = client.defaults.adapter;
const requests: InternalAxiosRequestConfig[] = [];

function serve(approvals: Approval[]) {
  requests.length = 0;
  client.defaults.adapter = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
    requests.push(config);
    if (config.method === 'get' && config.url === '/api/v1/approvals') {
      return { data: approvals, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.method === 'post' && config.url?.startsWith('/api/v1/approvals/') && config.url.endsWith('/decide')) {
      const approvalId = config.url.split('/')[4];
      return {
        data: { approvalId, approved: true, status: 'processed' },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    throw new Error(`unexpected request: ${config.method} ${config.url}`);
  };
}

function ui() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/ops']}>
        <OpsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('OpsPage normalized native asks (Task 15 fix round 1)', () => {
  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();

  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();

  });

  it('renders the permission kind, tool, copy request and expiry of a native ask exactly as the panels do', async () => {
    serve([nativeAsk(), gateAsk()]);
    ui();

    expect(await screen.findByText('Native permission · NATIVE_TOOL')).toBeInTheDocument();
    expect(screen.getByText('The tool write_file needs your permission before it runs')).toBeInTheDocument();
    expect(screen.getByText('tool write_file')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy request for permission request' })).toBeInTheDocument();
    // The request correlation is a technical reference: copied, never printed.
    expect(screen.queryByText(/request req-42/)).not.toBeInTheDocument();
    expect(
      screen.getByText(`expires ${formatTimestamp(NATIVE_ASK_EXPIRES_AT)}`),
    ).toBeInTheDocument();
    // A gate ask keeps its generic kind pill.
    expect(screen.getByText('Action')).toBeInTheDocument();
  });

  it('never prints the request or session ids of a UUID-correlated native ask', async () => {
    serve([{
      ...nativeAsk(),
      reason:
        'Native permission request 3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607 '
        + 'from session 7c1d2e3f-4a5b-6c7d-8e9f-0a1b2c3d4e5f for tool write_file (NATIVE_TOOL)',
    } as Approval]);
    ui();

    await screen.findByText('Native permission · NATIVE_TOOL');
    const card = document.querySelector('[data-approval-id="a-native"]') as HTMLElement;
    expect(card).toHaveTextContent(/The tool write_file needs your permission before it runs/);
    expect(card.textContent).not.toContain('3f2a1b4c');
    expect(card.textContent).not.toContain('7c1d2e3f');
    expect(card.textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i);
  });

  it('decides a native ask through the decide route', async () => {
    serve([nativeAsk()]);
    ui();
    await screen.findByText('Native permission · NATIVE_TOOL');

    const card = document.querySelector('[data-approval-id="a-native"]') as HTMLElement;
    await userEvent.click(within(card).getByRole('button', { name: /approve/i }));

    await waitFor(() =>
      expect(requests.some((r) => r.url === '/api/v1/approvals/a-native/decide')).toBe(true),
    );
  });

  it('decides a non-native ask through the decide route', async () => {
    serve([gateAsk()]);
    ui();
    await screen.findByText('Task-level approval');

    const card = document.querySelector('[data-approval-id="a-gate"]') as HTMLElement;
    await userEvent.click(within(card).getByRole('button', { name: /reject/i }));

    await waitFor(() =>
      expect(requests.some((r) => r.url === '/api/v1/approvals/a-gate/decide')).toBe(true),
    );
  });
});

// Task 10: the two-column Ops layout must collapse to one column at 1100px.
// The stylesheet already has that rule; an inline track list on the grid would
// beat it at every width, so the inline style must stay gone.
describe('OpsPage activity copy', () => {
  it('names the resource kind and action without printing its id', async () => {
    const { getRecentActivity } = await import('../../api/dashboard');
    vi.mocked(getRecentActivity).mockResolvedValueOnce([
      {
        eventType: 'run.completed',
        resourceType: 'run',
        resourceId: '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607',
        action: 'completed',
        timestamp: '2026-09-22T11:55:00Z',
      },
    ] as never);
    ui();

    expect(await screen.findByText('completed · run')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/3f2a1b4c/);
  });
});

describe('OpsPage responsive stacking (Task 10)', () => {
  beforeEach(() => {
    localStorage.clear();
    serve([]);
  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();
  });

  it('does not pin the Ops columns inline', () => {
    const { container } = ui();
    const grid = container.querySelector('.ops-grid-2') as HTMLElement;
    expect(grid).not.toBeNull();
    expect(grid.style.gridTemplateColumns).toBe('');
  });
});

// ---------------------------------------------------------------------------
// Task 37 / Item 6 (T35 audit row 14): the App KPIs pending panel is the Ops
// approve/deny surface. A refusal used to reach the operator as an error toast
// reading "Approve failed. Retry." — server text, no remedy, and advice that
// cannot work when the route refused for want of the operator.
//
// Row 14 also claimed an "answer" refusal at :420. There is no answer mutation
// on this page: a CLARIFICATION row points at the kanban card instead. That row
// of the audit was wrong and nothing was invented for it.
// ---------------------------------------------------------------------------

/** The shared adapter, with the decide route answering the given failure. */
function serveDecideFailure(approvals: Approval[], status: number, message: string) {
  requests.length = 0;
  client.defaults.adapter = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
    requests.push(config);
    if (config.method === 'get' && config.url === '/api/v1/approvals') {
      return { data: approvals, status: 200, statusText: 'OK', headers: {}, config };
    }
    throw Object.assign(new Error('request failed'), {
      response: { status, data: { message }, statusText: 'Refused', headers: {}, config },
    });
  };
}

describe('OpsPage operator refusals (Task 37)', () => {
  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();

  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();

  });

  it('shows the backend text for a failed approve', async () => {
    serveDecideFailure([gateAsk()], 403, 'OPS_RAW_SERVER_TEXT');
    ui();

    const panel = await screen.findByRole('region', { name: /pending approvals/i });
    await userEvent.click(await within(panel).findByRole('button', { name: /approve/i }));

    expect(await screen.findByText('OPS_RAW_SERVER_TEXT')).toBeInTheDocument();
    expect(screen.queryByText(/Approve failed/)).not.toBeInTheDocument();
  });

  it('shows the backend text for a failed reject', async () => {
    serveDecideFailure([gateAsk()], 401, 'OPS_RAW_SERVER_TEXT');
    ui();

    const panel = await screen.findByRole('region', { name: /pending approvals/i });
    await userEvent.click(await within(panel).findByRole('button', { name: /reject/i }));

    expect(await screen.findByText('OPS_RAW_SERVER_TEXT')).toBeInTheDocument();
  });

  // Positive control: a 500 is a fault, not an authority problem.
  it('keeps the server text in a toast for a 500 approve and shows no notice', async () => {
    serveDecideFailure([gateAsk()], 500, 'approval store unavailable');
    ui();

    const panel = await screen.findByRole('region', { name: /pending approvals/i });
    await userEvent.click(await within(panel).findByRole('button', { name: /approve/i }));

    expect(await screen.findByText('approval store unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// T51: the same sparse API payload that blanked the Review Queue reaches this
// pending panel's run correlation. It must name the run as unknown, not throw.
// ---------------------------------------------------------------------------
describe('OpsPage sparse approval payloads (T51)', () => {
  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();

  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();

  });

  it('renders the pending row without inventing a run correlation when runId is absent', async () => {
    serve([{ id: 'a-sparse', status: 'PENDING' } as unknown as Approval]);
    ui();

    const panel = await screen.findByRole('region', { name: /pending approvals/i });
    expect(await within(panel).findByText('Approval requires sign-off')).toBeInTheDocument();
    expect(within(panel).queryByText(/run unknown/)).not.toBeInTheDocument();
    expect(panel.textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i);
  });

  // Positive control: a fully populated approval renders without printing its run id.
  it('keeps the populated row human', async () => {
    serve([gateAsk()]);
    ui();

    const panel = await screen.findByRole('region', { name: /pending approvals/i });
    expect(await within(panel).findByText('Unknown agent')).toBeInTheDocument();
    expect(within(panel).queryByText(/run-abc/)).not.toBeInTheDocument();
    expect(within(panel).queryByText(/run unknown/)).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// A native permission ask carries the run id, never the agent id, so the
// requester has to be resolved through the run. Reading agentId off the ask
// itself left every native ask labelled "Unknown agent".
// ---------------------------------------------------------------------------
describe('OpsPage native ask requester', () => {
  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();

  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();

  });

  it('names the agent of the run the ask belongs to', async () => {
    const { listRuns } = await import('../../api/runs');
    const { listAgents } = await import('../../api/agents');
    vi.mocked(listRuns).mockResolvedValueOnce([
      { id: 'run-abc', agentId: 'agent-aria', status: 'WAITING_INPUT', createdAt: NATIVE_ASK_EXPIRES_AT } as never,
    ]);
    vi.mocked(listAgents).mockResolvedValueOnce([
      { id: 'agent-aria', name: 'Aria', role: 'assistant', healthStatus: 'HEALTHY', createdAt: NATIVE_ASK_EXPIRES_AT } as never,
    ]);
    serve([nativeAsk()]);
    ui();

    const panel = await screen.findByRole('region', { name: /pending approvals/i });
    expect(await within(panel).findByText('Aria')).toBeInTheDocument();
    expect(within(panel).queryByText('Unknown agent')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Wave 2 B4: every command-surface panel is a token Card while its anchor id
// and the `.panel` hook (E2E scopes `section.panel`) stay in place.
// ---------------------------------------------------------------------------
describe('OpsPage token surfaces (Wave 2 B4)', () => {
  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();
    serve([]);
  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();
  });

  it('renders each command-surface panel on a token card with its anchor id', () => {
    const { container } = ui();

    for (const id of ['ops-approvals-h', 'ops-runs-h', 'ops-activity-h', 'ops-brief-h']) {
      const heading = container.querySelector(`#${id}`) as HTMLElement;
      expect(heading).not.toBeNull();
      expect(heading.closest('[data-slot="card"]')).not.toBeNull();
    }
    expect(window.document.querySelector('.ops-grid-2')).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// UX polish: the pending approval row surfaces real metadata (gate prompt,
// requesting agent, run permalink), accepts an optional decision note, and
// uses Reject wording rather than Deny.
// ---------------------------------------------------------------------------
describe('OpsPage pending approval polish', () => {
  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();
  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();
  });

  function approvalCard(id: string): HTMLElement {
    return document.querySelector(`[data-approval-id="${id}"]`) as HTMLElement;
  }

  it('shows the first meaningful contextMd line stripped of markdown headings', async () => {
    serve([{
      ...gateAsk(),
      reason: 'Task-level approval',
      contextMd: '\n## Approve this deployment?\n\nRisk details here',
    }]);
    ui();

    const panel = await screen.findByRole('region', { name: /pending approvals/i });
    expect(await within(panel).findByText('Approve this deployment?')).toBeInTheDocument();
    expect(within(panel).queryByText('Task-level approval')).not.toBeInTheDocument();
    expect(within(panel).queryByText(/Risk details here/)).not.toBeInTheDocument();
  });

  it('truncates an overlong gate context line at about 160 characters', async () => {
    const longLine = `# ${'Approve '.repeat(30).trim()}`;
    serve([{ ...gateAsk(), contextMd: longLine }]);
    ui();

    const panel = await screen.findByRole('region', { name: /pending approvals/i });
    const title = await within(panel).findByText(/^Approve Approve/);
    expect(title.textContent!.length).toBeLessThanOrEqual(161);
    expect(title.textContent).toMatch(/…$/);
  });

  it('uses content when contextMd is absent, before falling back to generic text', async () => {
    serve([{ ...gateAsk(), reason: '', content: 'Allow writing the report to disk?' }]);
    ui();

    const panel = await screen.findByRole('region', { name: /pending approvals/i });
    expect(await within(panel).findByText('Allow writing the report to disk?')).toBeInTheDocument();
  });

  it('names the requesting agent through the run and links to the run permalink', async () => {
    const { listRuns } = await import('../../api/runs');
    const { listAgents } = await import('../../api/agents');
    vi.mocked(listRuns).mockResolvedValueOnce([
      { id: 'run-abc', agentId: 'agent-aria', status: 'WAITING_INPUT', createdAt: NATIVE_ASK_EXPIRES_AT } as never,
    ]);
    vi.mocked(listAgents).mockResolvedValueOnce([
      { id: 'agent-aria', name: 'Aria', role: 'assistant', healthStatus: 'HEALTHY', createdAt: NATIVE_ASK_EXPIRES_AT } as never,
    ]);
    serve([gateAsk()]);
    ui();

    const panel = await screen.findByRole('region', { name: /pending approvals/i });
    expect(await within(panel).findByText('Aria')).toBeInTheDocument();
    const link = within(panel).getByRole('link', { name: 'View run' });
    expect(link).toHaveAttribute('href', '/runs?run=run-abc');
  });

  it('sends the optional Decision note as the decision reason and rejects with Reject wording', async () => {
    serve([gateAsk()]);
    ui();

    const panel = await screen.findByRole('region', { name: /pending approvals/i });
    await within(panel).findByText('Task-level approval');
    const card = approvalCard('a-gate');
    expect(within(card).getByRole('button', { name: 'Reject' })).toBeInTheDocument();

    await userEvent.type(within(card).getByLabelText('Decision note'), 'Needs a second look');
    await userEvent.click(within(card).getByRole('button', { name: 'Reject' }));

    await waitFor(() => {
      const decide = requests.find(
        (r) => r.method === 'post' && r.url === '/api/v1/approvals/a-gate/decide',
      );
      expect(decide).toBeTruthy();
      expect(JSON.parse(String(decide!.data))).toEqual({
        approved: false,
        reason: 'Needs a second look',
      });
    });
    expect(await screen.findByText('Approval rejected.')).toBeInTheDocument();
  });

  it('disables decisions and labels the in-flight reject as Rejecting…', async () => {
    let release: (() => void) | undefined;
    client.defaults.adapter = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
      requests.push(config);
      if (config.method === 'get' && config.url === '/api/v1/approvals') {
        return { data: [gateAsk()], status: 200, statusText: 'OK', headers: {}, config };
      }
      if (config.method === 'post' && config.url === '/api/v1/approvals/a-gate/decide') {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return {
          data: { approvalId: 'a-gate', approved: false, status: 'processed' },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
      throw new Error(`unexpected request: ${config.method} ${config.url}`);
    };
    ui();

    const panel = await screen.findByRole('region', { name: /pending approvals/i });
    await within(panel).findByText('Task-level approval');
    const card = approvalCard('a-gate');
    await userEvent.click(within(card).getByRole('button', { name: 'Reject' }));

    expect(await within(card).findByRole('button', { name: 'Rejecting…' })).toBeDisabled();
    expect(within(card).getByRole('button', { name: 'Approve' })).toBeDisabled();

    release?.();
    expect(await screen.findByText('Approval rejected.')).toBeInTheDocument();
  });

  it('falls back to Reject failed. when a reject fails without a server message', async () => {
    client.defaults.adapter = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
      requests.push(config);
      if (config.method === 'get' && config.url === '/api/v1/approvals') {
        return { data: [gateAsk()], status: 200, statusText: 'OK', headers: {}, config };
      }
      throw new Error('network down');
    };
    ui();

    const panel = await screen.findByRole('region', { name: /pending approvals/i });
    await within(panel).findByText('Task-level approval');
    const card = approvalCard('a-gate');
    await userEvent.click(within(card).getByRole('button', { name: 'Reject' }));

    expect(await screen.findByText('Reject failed.')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Task 08 (C): the Ops surface is the C "Dense Operations" page. The title is
// the route's level-one heading without a decorative prefix, the panels read at
// the component scale, unknown/failed sources stay unknown, long content wraps
// in place, and the run-status dot uses the semantic primary role instead of the
// legacy bare `var(--accent)` colour.
// ---------------------------------------------------------------------------

function runFixture(overrides: Partial<Run> = {}): Run {
  return {
    id: 'r-ops',
    agentId: 'ag-1',
    status: 'RUNNING',
    promptSeed: 'do the thing',
    maxIterations: 1,
    totalTokensUsed: 0,
    iterationCount: 1,
    errorMessage: null,
    finalOutput: null,
    createdAt: '2026-09-22T11:00:00Z',
    completedAt: null,
    ...overrides,
  } as Run;
}

function agentFixture(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'ag-1',
    name: 'Ops Agent',
    description: '',
    agentType: 'WORKER',
    role: 'dev',
    model: 'fixture-model',
    provider: 'fixture-provider',
    healthStatus: 'HEALTHY',
    createdAt: '2026-09-01T00:00:00Z',
    ...overrides,
  } as Agent;
}

function activityFixture(overrides: Partial<ActivityEvent> = {}): ActivityEvent {
  return {
    eventType: 'RUN_STARTED',
    resourceType: 'run',
    resourceId: 'abcdef12-3456-7890',
    action: 'dispatched',
    timestamp: '2026-09-22T11:59:00Z',
    ...overrides,
  };
}

describe('OpsPage C dense operations (Task 08)', () => {
  const listRunsMock = vi.mocked(listRuns);
  const summaryMock = vi.mocked(getSummary);
  const agentsMock = vi.mocked(listAgents);
  const activityMock = vi.mocked(getRecentActivity);

  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();
    serve([]);
    listRunsMock.mockResolvedValue([]);
    agentsMock.mockResolvedValue([]);
    activityMock.mockResolvedValue([]);
    summaryMock.mockResolvedValue({
      activeAgents: 0,
      runningRuns: 0,
      pendingApprovals: 0,
      totalTokensBurned: 0,
    } as never);
  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();
    listRunsMock.mockResolvedValue([]);
    agentsMock.mockResolvedValue([]);
    activityMock.mockResolvedValue([]);
    summaryMock.mockResolvedValue({
      activeAgents: 0,
      runningRuns: 0,
      pendingApprovals: 0,
      totalTokensBurned: 0,
    } as never);
  });

  it('leads with the Operations title through the shared PageHeader', () => {
    const { container } = ui();

    const title = screen.getByRole('heading', { level: 1, name: 'Operations' });
    expect(title).toHaveClass('text-[26px]');
    expect(title).toHaveClass('leading-8');
    expect(title.textContent).toBe('Operations');
    expect(container.querySelector('[data-slot="page-header"]')).not.toBeNull();
  });

  it('reads each command panel heading at the 14/22 component scale', () => {
    const { container } = ui();

    for (const id of ['ops-approvals-h', 'ops-runs-h', 'ops-activity-h', 'ops-brief-h']) {
      const heading = container.querySelector(`#${id}`) as HTMLElement;
      expect(heading).toHaveClass('text-[14px]');
      expect(heading).toHaveClass('leading-[22px]');
      expect(heading).toHaveClass('normal-case');
    }
  });

  it('keeps the live refresh schedule and the shared manual refresh action', async () => {
    ui();

    expect(screen.getByTitle('Auto-refreshing every 8–15s')).toHaveTextContent('Live');

    const refresh = screen.getByRole('button', { name: /refresh/i });
    expect(refresh).toHaveAttribute('data-slot', 'button');
    await userEvent.click(refresh);

    expect(await screen.findByRole('status')).toHaveTextContent('Refreshing ops surface');
  });

  it('keeps both successful empty states explicit', async () => {
    ui();

    expect(await screen.findByText('Inbox zero. All requests resolved.')).toBeInTheDocument();
    expect(await screen.findByText('No runs yet.')).toBeInTheDocument();
    expect(screen.getByText('Quiet on the wire.')).toBeInTheDocument();
  });

  it('paints the INITIALIZING run dot with the semantic primary role', async () => {
    listRunsMock.mockResolvedValue([runFixture({ status: 'INITIALIZING', promptSeed: 'boot' })]);
    ui();

    const statusText = await screen.findByText('Initializing');
    const row = statusText.closest('[role="row"]') as HTMLElement;
    expect(row).not.toBeNull();
    const dot = row.querySelector('[data-status-dot]') as HTMLElement;
    expect(dot).not.toBeNull();
    expect(dot).toHaveClass('bg-primary');
    // The bare legacy colour never reaches this surface.
    expect(row.innerHTML).not.toContain('var(--accent)');
  });

  it('names a failed runs source instead of claiming an empty history', async () => {
    listRunsMock.mockRejectedValueOnce(new Error('runs down'));
    ui();

    const runsPanel = await screen.findByRole('region', { name: /recent runs/i });
    expect(await within(runsPanel).findByText(/Failed to load runs/i)).toBeInTheDocument();
    expect(within(runsPanel).queryByText('No runs yet.')).not.toBeInTheDocument();
  });

  it('keeps unknown briefing metrics unknown rather than zero', async () => {
    summaryMock.mockRejectedValueOnce(new Error('summary down'));
    ui();

    const briefPanel = await screen.findByRole('region', { name: /briefing/i });
    const label = await within(briefPanel).findByText('Active agents');
    expect(label.parentElement).toHaveTextContent('—');
    expect(label.parentElement).not.toHaveTextContent('0');
  });

  it('tucks the Orca monitor dump inside a collapsed Advanced diagnostics disclosure', () => {
    ui();

    const details = screen.getByTestId('ops-advanced-diagnostics');
    expect(details.tagName).toBe('DETAILS');
    expect(details).not.toHaveAttribute('open');
    expect(within(details).getByText('Advanced diagnostics')).toBeInTheDocument();
    expect(within(details).getByTestId('orca-monitor-panel')).toBeInTheDocument();
  });

  it('wraps a long approval request and keeps the complete value', async () => {
    const longReason =
      'Approval requested for workflow '
      + 'instantiate_workflow_template_with_a_very_long_registered_name';

    serve([{ ...gateAsk(), reason: longReason }]);
    ui();

    const title = await screen.findByText(longReason);
    expect(title).toHaveClass('break-words');
    expect(title).toHaveClass('wrap-anywhere');
  });

  it('truncates a long run prompt on one line inside its padded cell and keeps the full text', async () => {
    const prompt = 'Analyse every dependency '.repeat(8).trim();
    listRunsMock.mockResolvedValue([runFixture({ promptSeed: prompt, status: 'COMPLETED' })]);
    ui();

    const cell = await screen.findByText(prompt);
    expect(cell).toHaveClass('block', 'truncate');
    expect(cell).not.toHaveClass('line-clamp-2');
    expect(cell.parentElement).toHaveClass('min-w-0', 'flex-[2.4]', 'px-3');
  });

  // -------------------------------------------------------------------------
  // Task 08 review P2: an unread activity source is unknown, not silent. The
  // panel may not claim the wire was quiet when the read failed, and a failed
  // REFETCH must keep the events already on screen (marked stale) instead of
  // degrading to an empty-looking panel.
  // -------------------------------------------------------------------------
  it('names a failed activity source instead of claiming a quiet wire', async () => {
    activityMock.mockRejectedValueOnce(new Error('activity down'));
    ui();

    const activityPanel = await screen.findByRole('region', { name: /activity timeline/i });
    expect(
      await within(activityPanel).findByText(/Failed to load recent activity/i),
    ).toBeInTheDocument();
    expect(within(activityPanel).queryByText('Quiet on the wire.')).not.toBeInTheDocument();
    expect(within(activityPanel).queryByText(/Listening for events/i)).not.toBeInTheDocument();
  });

  it('keeps cached activity and marks it stale when the refresh fails', async () => {
    activityMock.mockResolvedValueOnce([activityFixture()]);
    activityMock.mockRejectedValueOnce(new Error('activity down'));
    ui();

    expect(await screen.findByText(/dispatched · run/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /refresh/i }));

    const activityPanel = screen.getByRole('region', { name: /activity timeline/i });
    const stale = await within(activityPanel).findByTestId('ops-activity-stale');
    expect(stale).toHaveTextContent(/showing the last loaded events/i);
    // The cached events stay; the panel does not look empty or quiet.
    expect(within(activityPanel).getByText(/dispatched · run/)).toBeInTheDocument();
    expect(within(activityPanel).queryByText('Quiet on the wire.')).not.toBeInTheDocument();
  });

  // UX-03: an activity line whose resource is an agent names it from the roster;
  // a short uuid is never the primary identity of an agent.
  it('names an agent activity resource instead of printing its id', async () => {
    agentsMock.mockResolvedValueOnce([
      agentFixture({ id: 'deadbeef-9999-8888', name: 'Night Watch' }),
    ]);
    activityMock.mockResolvedValueOnce([
      activityFixture({
        eventType: 'AGENT_UPDATED',
        resourceType: 'Agent',
        resourceId: 'deadbeef-9999-8888',
        action: 'updated',
      }),
    ]);
    ui();

    const activityPanel = await screen.findByRole('region', { name: /activity timeline/i });
    expect(await within(activityPanel).findByText(/updated · agent Night Watch/)).toBeInTheDocument();
    expect(within(activityPanel).queryByText(/deadbeef/)).not.toBeInTheDocument();
  });

  it('wraps a long run status label instead of ellipsizing it in the fixed cell', async () => {
    listRunsMock.mockResolvedValue([runFixture({ status: 'WAITING_INPUT', promptSeed: 'wait' })]);
    ui();

    const label = await screen.findByText('Waiting for your answer');
    // The complete label stays in the DOM: no silent ellipsis, no tooltip-only.
    expect(label.textContent).toBe('Waiting for your answer');
    expect(label).toHaveClass('whitespace-normal');
    expect(label).toHaveClass('break-words');
    expect(label).toHaveClass('wrap-anywhere');
    expect(label).not.toHaveClass('truncate');

    const badge = label.closest('[data-slot="badge"]') as HTMLElement;
    expect(badge).not.toBeNull();
    // The badge may grow past the 20px chip height so the wrapped label fits.
    expect(badge).toHaveClass('h-auto!');
    expect(badge).toHaveClass('max-w-full');
    // The status column itself keeps its fixed 150px track.
    expect(badge.parentElement).toHaveClass('flex-[0_0_150px]');
  });
});

// ---------------------------------------------------------------------------
// A Workflow Gate ask has no run/agent to resolve its requester through, so
// it must not borrow the "Unknown agent" fallback used for sparse rows.
// ---------------------------------------------------------------------------
describe('OpsPage Workflow Gate requester label', () => {
  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();
    vi.mocked(listRuns).mockResolvedValue([]);
    vi.mocked(listAgents).mockResolvedValue([]);
  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();
  });

  it('labels a Workflow Gate ask with no matching run or agent as Workflow gate', async () => {
    serve([{
      ...gateAsk(),
      id: 'a-workflow-gate',
      runId: 'run-missing',
      toolName: 'workflow:release:approve-gate',
    }]);
    ui();

    const panel = await screen.findByRole('region', { name: /pending approvals/i });
    expect(await within(panel).findByText('Workflow gate')).toBeInTheDocument();
    expect(within(panel).getByText('WG')).toBeInTheDocument();
    expect(within(panel).queryByText('Unknown agent')).not.toBeInTheDocument();
  });
});
