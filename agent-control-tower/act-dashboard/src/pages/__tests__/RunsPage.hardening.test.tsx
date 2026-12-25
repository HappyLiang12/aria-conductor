import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { RunsPage } from '../RunsPage';
import { getRunTrajectory, getRunToolCalls } from '../../api/runs';
import { listAgents } from '../../api/agents';

const media = vi.hoisted(() => ({ narrow: false }));
vi.mock('../../hooks/useMediaQuery', () => ({ useMediaQuery: () => media.narrow }));

let runsData: unknown[] = [];
vi.mock('../../api/runs', () => ({
  listRuns: vi.fn().mockImplementation(() => Promise.resolve(runsData)),
  createRun: vi.fn().mockResolvedValue({ id: 'r-1' }),
  cancelRun: vi.fn().mockResolvedValue({}),
  pauseRun: vi.fn().mockResolvedValue({}),
  resumeRun: vi.fn().mockResolvedValue({}),
  getRunTrajectory: vi.fn().mockResolvedValue([]),
  getRunToolCalls: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../api/agents', () => ({ listAgents: vi.fn().mockResolvedValue([]) }));
vi.mock('../../api/memory', () => ({ runContextManifest: vi.fn().mockResolvedValue([]) }));
vi.mock('../../components/Layout', () => ({
  useWebSocketContext: () => ({ lastMessage: null, isConnected: false }),
}));

const mockGetRunTrajectory = vi.mocked(getRunTrajectory);
const mockGetRunToolCalls = vi.mocked(getRunToolCalls);
const mockListAgents = vi.mocked(listAgents);

const run = (id: string) => ({
  id,
  agentId: 'a-1',
  status: 'COMPLETED',
  promptSeed: 'do the thing',
  maxIterations: 10,
  iterationCount: 1,
  totalTokensUsed: 0,
  errorMessage: null,
  finalOutput: null,
  createdAt: '2026-12-03T06:00:00Z',
  completedAt: '2026-12-03T06:01:00Z',
  conversationId: null,
});

const turn = (over: Record<string, unknown>) => ({
  id: 't-1',
  runId: 'r-1',
  turnNumber: 1,
  role: 'assistant',
  content: '',
  toolCalls: null,
  inputTokens: 2,
  outputTokens: 3,
  latencyMs: 4,
  createdAt: '2026-08-29T06:00:01Z',
  ...over,
});

const QODER_BANNER = [
  '   ██████                                      ╭─ Tips for getting started ───────────────────────────────────╮',
  ' ██      ██                                    │ 1. Use AGENTS.md files to customize interactions             │',
  ' ██  ██  ██  Qoder CLI v1.2.2                  │ 2. /help for more information                                │',
  ' ██    ██                                      │ 3. Ask coding questions, edit code or run commands           │',
  '   ████  ██  Signed in Personal Access Token   │ 4. Be specific for the best results                          │',
  '                                              ╰──────────────────────────────────────────────────────────────╯',
].join('\n');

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

async function openRunDetail() {
  await waitFor(() => expect(screen.getAllByText('Details')).toHaveLength(1));
  fireEvent.click(screen.getByRole('button', { name: 'Details' }));
  const panel = document.querySelector('.run-detail-panel') as HTMLElement;
  await within(panel).findByRole('heading', { name: /Session Trajectory/ });
  return panel;
}

beforeEach(() => {
  vi.clearAllMocks();
  media.narrow = false;
  runsData = [run('r-1')];
  mockListAgents.mockResolvedValue([{ id: 'a-1', name: 'Scribe' }] as never);
  mockGetRunTrajectory.mockResolvedValue([]);
  mockGetRunToolCalls.mockResolvedValue([]);
});

describe('RunsPage mobile swipe hint', () => {
  it('omits the swipe-table hint when stacked cards are rendered', async () => {
    media.narrow = true;
    ui();

    expect(await screen.findByTestId('run-cards')).toBeInTheDocument();
    expect(screen.queryByText(/Swipe table horizontally/)).not.toBeInTheDocument();
  });

  it('shows the swipe-table hint when the table is rendered', async () => {
    media.narrow = false;
    ui();

    await waitFor(() => expect(screen.getAllByText('Details')).toHaveLength(1));
    expect(screen.getByText(/Swipe table horizontally/)).toBeInTheDocument();
  });
});

describe('RunsPage trajectory preview hardening', () => {
  it('strips the Qoder startup banner from the assistant preview and lets the raw content expand', async () => {
    mockGetRunTrajectory.mockResolvedValue([
      turn({
        content: `${QODER_BANNER}\n> Output exactly PROBE\nThinking\n▪ PROBE-SCREEN-OK-1234`,
      }),
    ] as never);
    ui();

    const panel = await openRunDetail();
    await waitFor(() => expect(panel.querySelector('.turn-content')).not.toBeNull());
    const content = panel.querySelector('.turn-content') as HTMLElement;
    await waitFor(() => expect(content).toHaveTextContent('▪ PROBE-SCREEN-OK-1234'));
    expect(content.textContent).toBe('▪ PROBE-SCREEN-OK-1234');
    expect(content.textContent).not.toContain('Tips for getting started');

    const expand = within(panel).getByRole('button', { name: /show more/i });
    fireEvent.click(expand);
    expect(content.textContent).toContain('Tips for getting started');
    expect(content.textContent).toContain('▪ PROBE-SCREEN-OK-1234');

    fireEvent.click(within(panel).getByRole('button', { name: /show less/i }));
    expect(content.textContent).toBe('▪ PROBE-SCREEN-OK-1234');
  });

  it('truncates at 200 characters with an ellipsis only when the preview exceeds 200', async () => {
    mockGetRunTrajectory.mockResolvedValue([
      turn({ id: 't-short', turnNumber: 1, role: 'user', content: 'a'.repeat(200) }),
      turn({ id: 't-long', turnNumber: 2, role: 'user', content: 'b'.repeat(250) }),
    ] as never);
    ui();

    const panel = await openRunDetail();
    await waitFor(() => expect(panel.querySelectorAll('.turn-content')).toHaveLength(2));
    const [shortContent, longContent] = Array.from(panel.querySelectorAll('.turn-content'));

    expect(shortContent.textContent).toBe('a'.repeat(200));
    expect(shortContent.textContent).not.toContain('...');
    expect(longContent.textContent).toBe(`${'b'.repeat(200)}...`);
    expect(within(panel).getAllByRole('button', { name: /show more/i })).toHaveLength(1);
  });

  it('adds an ellipsis to tool calls only when they exceed 150 characters', async () => {
    mockGetRunTrajectory.mockResolvedValue([
      turn({ id: 't-short', turnNumber: 1, content: 'short', toolCalls: 'read_file' }),
      turn({ id: 't-long', turnNumber: 2, content: 'long', toolCalls: 'x'.repeat(160) }),
    ] as never);
    ui();

    const panel = await openRunDetail();
    await waitFor(() => expect(panel.querySelectorAll('.turn-tools')).toHaveLength(2));
    const [shortTools, longTools] = Array.from(panel.querySelectorAll('.turn-tools'));

    expect(shortTools.textContent).toBe('read_file');
    expect(longTools.textContent).toBe(`${'x'.repeat(150)}...`);
  });
});
