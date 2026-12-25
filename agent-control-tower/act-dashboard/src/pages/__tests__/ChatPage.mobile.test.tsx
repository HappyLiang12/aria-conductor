import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import ChatPage from '../ChatPage';
import { listAgents } from '../../api/agents';

let runsData: unknown[] = [];

vi.mock('../../api/runs', () => ({
  listRuns: vi.fn().mockImplementation(() => Promise.resolve(runsData)),
  getRunTrajectory: vi.fn().mockResolvedValue([]),
  injectRunMessage: vi.fn().mockResolvedValue({ id: 'inj-1', turnNumber: 1 }),
}));
vi.mock('../../api/agents', () => ({
  listAgents: vi.fn().mockResolvedValue([
    {
      id: 'a-1',
      name: 'Aria',
      role: 'assistant',
      agentType: 'ADK',
      healthStatus: 'HEALTHY',
      description: '',
      model: '',
      provider: 'opencode',
      createdAt: '2026-01-01T00:00:00Z',
    },
  ]),
}));
vi.mock('../../components/Layout', () => ({
  useWebSocketContext: () => ({ lastMessage: null, isConnected: false }),
}));
// The run context widgets are covered elsewhere; the stand-in exposes the run
// the page selected so this suite can prove that context survives a pane change.
vi.mock('../../components/DelegationTree', () => ({
  default: ({ runId }: { runId: string }) => (
    <div data-testid="tree-context">{runId}</div>
  ),
}));
vi.mock('../../components/ReviewQueue', () => ({
  default: () => <div data-testid="review-context" />,
}));

const run = (id: string, status = 'COMPLETED') => ({
  id,
  agentId: 'a-1',
  status,
  promptSeed: '',
  maxIterations: 10,
  iterationCount: 1,
  totalTokensUsed: 0,
  errorMessage: null,
  finalOutput: null,
  createdAt: '2026-08-29T06:00:00Z',
  completedAt: null,
  conversationId: null,
});

function renderChat(initialEntries: string[] = ['/chat']) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter initialEntries={initialEntries}>
      <QueryClientProvider client={qc}>
        <ChatPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  runsData = [run('1111aaaa-0000'), run('2222bbbb-0000')];
});

// Task 9: the page is a per-run operator/agent transcript, not a claim of
// agent-to-agent messaging, and small screens switch panes instead of squeezing
// a 320px list beside the transcript.
describe('ChatPage run conversations (Task 9)', () => {
  it('titles the page as run transcripts with honest participant copy', async () => {
    renderChat();

    expect(
      await screen.findByRole('heading', { name: 'Run transcripts' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Operator and agent transcript for each run'),
    ).toBeInTheDocument();
    // Participants are joined without an agent-to-agent arrow.
    expect(await screen.findByText('Operator · Aria')).toBeInTheDocument();
    expect(screen.queryByText(/↔/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Agent ↔ Agent/)).not.toBeInTheDocument();
  });

  // UX-03: an agent the roster cannot resolve reads as a human fallback, never
  // as a raw id in the conversation title or participant line.
  it('names an unavailable agent without printing its id', async () => {
    vi.mocked(listAgents).mockResolvedValueOnce([]);
    runsData = [{ ...run('3333cccc-0000'), agentId: 'deadbeef-1111-2222' }];
    renderChat();

    const row = (await screen.findAllByTestId('thread-3333cccc-0000'))
      .find((el) => el.classList.contains('chat-ch')) as HTMLElement;
    expect(row).toBeDefined();
    expect(row.textContent).toContain('Agent unavailable');
    expect(row.textContent).not.toContain('deadbeef');
  });

  // Wave 2 D2: the conversation shell is built on token surfaces (Card for
  // the panes, Input/Textarea for the fields) while keeping its hooks.
  it('renders the conversation shell on token surfaces', async () => {
    renderChat();

    const shell = screen.getByTestId('chat-shell');
    expect(shell.querySelector('[data-slot="card"]')).not.toBeNull();
    expect(shell.querySelector('.chat-list-panel[data-slot="card"]')).not.toBeNull();
    expect(shell.querySelector('.chat-thread-panel[data-slot="card"]')).not.toBeNull();
    expect(screen.getByRole('textbox', { name: /search threads/i }))
      .toHaveAttribute('data-slot', 'input');
    expect(screen.getByRole('textbox', { name: /inject message/i }))
      .toHaveAttribute('data-slot', 'textarea');
  });

  // `.chat-shell` is unlayered CSS, so it outranks Tailwind's layered
  // utilities whatever the viewport. The ≤900px single-pane overrides must stay
  // `!` or the fixed 320px/1fr columns and 540px floor come back on a phone.
  it('keeps the ≤900px single-pane geometry important over .chat-shell', () => {
    renderChat();

    const shell = screen.getByTestId('chat-shell');
    expect(shell).toHaveClass(
      'max-[900px]:grid-cols-1!',
      'max-[900px]:h-auto!',
      'max-[900px]:min-h-0!',
      'max-[900px]:gap-0!',
    );
    // Desktop still inherits its two-pane geometry from `.chat-shell`.
    expect(shell).toHaveClass('chat-shell', 'grid', 'gap-3.5');
  });

  // ARIA-F2 follow-up: the mobile shell flexes under the page heading instead
  // of hiding the heading and sizing the shell with a fixed viewport sum.
  it('keeps the Run transcripts heading visible on mobile', async () => {
    renderChat();

    const heading = await screen.findByRole('heading', { name: 'Run transcripts' });
    let hiddenOnMobile = false;
    for (let el: HTMLElement | null = heading; el; el = el.parentElement) {
      if (el.classList.contains('max-[900px]:hidden')) hiddenOnMobile = true;
    }
    expect(hiddenOnMobile).toBe(false);

    const shell = screen.getByTestId('chat-shell');
    expect(shell).toHaveClass('flex-1', 'min-h-0', 'max-[900px]:h-auto!');
  });

  it('opens thread mode and keeps the draft when going Back', async () => {
    const user = userEvent.setup();
    renderChat();
    const shell = screen.getByTestId('chat-shell');
    expect(shell).toHaveAttribute('data-mobile-pane', 'list');

    await user.click(await screen.findByTestId('thread-1111aaaa-0000'));
    expect(shell).toHaveAttribute('data-mobile-pane', 'thread');

    await user.type(screen.getByRole('textbox', { name: /inject message/i }), 'keep this draft');
    await user.click(screen.getByRole('button', { name: /back to conversations/i }));

    expect(shell).toHaveAttribute('data-mobile-pane', 'list');
    // Back is navigation, not a reset: the draft survives the round trip.
    expect(screen.getByDisplayValue('keep this draft')).toBeInTheDocument();
  });

  it('keeps the selected thread when Back returns to the list', async () => {
    const user = userEvent.setup();
    renderChat();
    const shell = screen.getByTestId('chat-shell');

    await user.click(await screen.findByTestId('thread-2222bbbb-0000'));
    expect(shell).toHaveAttribute('data-mobile-pane', 'thread');

    await user.click(screen.getByRole('button', { name: /back to conversations/i }));
    expect(shell).toHaveAttribute('data-mobile-pane', 'list');

    const rows = document.querySelectorAll('.chat-ch');
    expect(rows).toHaveLength(2);
    const active = document.querySelector('.chat-ch.active');
    expect(active).not.toBeNull();
    // The selected thread is identified by its data attribute; the row title
    // itself never prints the run id (the mounted context is checked below).
    expect(active?.getAttribute('data-thread-id')).toBe('2222bbbb-0000');

    // Reopening resumes the same thread rather than selecting the first one.
    await user.click(await screen.findByTestId('thread-2222bbbb-0000'));
    expect(shell).toHaveAttribute('data-mobile-pane', 'thread');
    expect(document.querySelector('.chat-thread-panel .h-ttl')?.textContent).toContain('Aria');
  });

  // Task 16: a thread row is a real button with an explicit current selection,
  // so the selected conversation is legible to assistive tech and survives the
  // list/thread pane round trip.
  it('marks a native selected row as current and keeps it across Back', async () => {
    const user = userEvent.setup();
    renderChat();
    const shell = screen.getByTestId('chat-shell');

    const row = await screen.findByTestId('thread-2222bbbb-0000');
    await user.click(row);

    expect(row.tagName).toBe('BUTTON');
    expect(row).toHaveAttribute('aria-current', 'true');
    expect(shell).toHaveAttribute('data-mobile-pane', 'thread');

    await user.click(screen.getByRole('button', { name: /back to conversations/i }));
    expect(shell).toHaveAttribute('data-mobile-pane', 'list');

    const active = document.querySelector('.chat-ch.active') as HTMLElement;
    expect(active).toBe(row);
    expect(active).toHaveAttribute('aria-current', 'true');
    expect(document.querySelectorAll('.chat-ch[aria-current="true"]')).toHaveLength(1);
  });

  // Task 16: long titles wrap to two lines and the complete value stays
  // available; the header repeats the same full label after a pane change.
  it('keeps a long conversation label readable and fully disclosed', async () => {
    const user = userEvent.setup();
    const longSeed = `${'部署艦隊'.repeat(8)}${'x'.repeat(80)}`;
    runsData = [{ ...run('3333cccc-0000'), promptSeed: longSeed }];
    renderChat();

    const expected = `Aria · ${longSeed.slice(0, 64)}…`;
    const row = await screen.findByRole('button', { name: /部署艦隊/ });
    const title = row.querySelector('.ttl') as HTMLElement;
    expect(title).toHaveClass('line-clamp-2');
    expect(title).toHaveClass('break-words');
    expect(title).not.toHaveClass('truncate');
    expect(title).toHaveAttribute('title', expected);
    expect(title.textContent).toBe(expected);

    await user.click(row);
    const header = document.querySelector('.chat-thread-panel .h-ttl') as HTMLElement;
    expect(header.textContent).toBe(expected);
    expect(header).toHaveAttribute('title', expected);
    expect(header).toHaveClass('break-words');
  });

  // Task 16: the transcript states the author and role of each turn, and a
  // change of speaker is a readable handoff rather than a decorative arrow.
  it('renders a readable handoff and message evidence', async () => {
    const { getRunTrajectory } = await import('../../api/runs');
    vi.mocked(getRunTrajectory).mockResolvedValueOnce([
      {
        id: 't1', runId: '1111aaaa-0000', turnNumber: 1, role: 'user',
        content: 'Plan the deploy', toolCalls: null, inputTokens: 0,
        outputTokens: 0, latencyMs: 0, createdAt: '2026-08-29T06:00:00Z',
      },
      {
        id: 't2', runId: '1111aaaa-0000', turnNumber: 2, role: 'assistant',
        content: 'Deploying now', toolCalls: null, inputTokens: 0,
        outputTokens: 0, latencyMs: 0, createdAt: '2026-08-29T06:00:01Z',
      },
      {
        id: 't3', runId: '1111aaaa-0000', turnNumber: 3, role: 'tool',
        content: 'read_file completed', toolCalls: null, inputTokens: 0,
        outputTokens: 0, latencyMs: 0, createdAt: '2026-08-29T06:00:02Z',
      },
    ]);
    const user = userEvent.setup();
    renderChat();

    await user.click(await screen.findByTestId('thread-1111aaaa-0000'));

    const humanBody = await screen.findByText('Plan the deploy');
    expect(humanBody).toHaveClass('break-words', 'text-sm', 'leading-[22px]');
    expect(humanBody.closest('[data-msg-kind]')).toHaveAttribute('data-msg-kind', 'human');
    expect(screen.getByText('Deploying now').closest('[data-msg-kind]'))
      .toHaveAttribute('data-msg-kind', 'agent');

    const marker = screen.getByLabelText('Handoff from Aria to Tool Bridge');
    expect(marker.textContent).toBe('Handoff · Aria → Tool Bridge');
    expect(marker).not.toHaveTextContent('↪');
  });

  // Task 16 checkpoint: the selected run's step/tree context is not reset by
  // moving between the list and thread panes.
  it('keeps the selected run context mounted across the pane change', async () => {
    const user = userEvent.setup();
    renderChat();

    await user.click(await screen.findByTestId('thread-2222bbbb-0000'));
    expect(screen.getByTestId('tree-context')).toHaveTextContent('2222bbbb-0000');
    expect(screen.getByTestId('review-context')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /back to conversations/i }));
    expect(screen.getByTestId('tree-context')).toHaveTextContent('2222bbbb-0000');
    expect(screen.getByTestId('review-context')).toBeInTheDocument();
  });

  it('reports a failed transcript instead of claiming the run has no messages', async () => {
    const { getRunTrajectory } = await import('../../api/runs');
    vi.mocked(getRunTrajectory).mockRejectedValueOnce(new Error('trajectory unavailable'));
    renderChat();

    await userEvent.click(await screen.findByTestId('thread-1111aaaa-0000'));

    expect(await screen.findByText(/Failed to load this transcript/)).toBeInTheDocument();
    expect(screen.queryByText(/No messages recorded yet/)).not.toBeInTheDocument();
  });

  it('opens the run named by ?runId= so a run transcript is deep-linkable', async () => {
    const { getRunTrajectory } = await import('../../api/runs');
    vi.mocked(getRunTrajectory).mockClear();
    renderChat(['/chat?runId=2222bbbb-0000']);

    await waitFor(() => expect(getRunTrajectory).toHaveBeenCalledWith('2222bbbb-0000'));
    await waitFor(() => {
      const active = document.querySelector('.chat-ch.active') as HTMLElement | null;
      expect(active).not.toBeNull();
      expect(active?.getAttribute('data-thread-id')).toBe('2222bbbb-0000');
    });
  });

  it('points an empty transcript list to the Aria assistant', async () => {
    runsData = [];
    renderChat();

    const cta = await screen.findByRole('link', { name: /open aria assistant/i });
    expect(cta).toHaveAttribute('href', '/aria');
  });

  it('keeps the Aria assistant guidance link visible when transcripts exist', async () => {
    renderChat();

    const cta = await screen.findByRole('link', { name: /open aria assistant/i });
    expect(cta).toHaveAttribute('href', '/aria');
    expect(screen.getByTestId('chat-aria-guidance')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Run transcripts' })).toBeInTheDocument();
  });

  // ARIA-F8: an Aria-assistant run without a conversationId is a deleted-conversation
  // ghost; active Aria conversations and non-Aria runs stay in the list.
  it('hides detached Aria-assistant runs while keeping active and non-Aria runs', async () => {
    const { getRunTrajectory } = await import('../../api/runs');
    const ARIA_AGENT_ID = '00000000-0000-0000-0000-000000000001';
    vi.mocked(getRunTrajectory).mockClear();
    runsData = [
      { ...run('aria-ghost'), agentId: ARIA_AGENT_ID, conversationId: null },
      { ...run('aria-live'), agentId: ARIA_AGENT_ID, conversationId: 'conv-live' },
      { ...run('worker-run'), agentId: 'a-1', conversationId: null },
    ];
    renderChat();

    expect(await screen.findByTestId('thread-aria-live')).toBeInTheDocument();
    expect(screen.getByTestId('thread-worker-run')).toBeInTheDocument();
    expect(screen.queryByTestId('thread-aria-ghost')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.chat-ch')).toHaveLength(2);

    // The ghost cannot be auto-selected: the first live thread is opened instead.
    await waitFor(() => expect(getRunTrajectory).toHaveBeenCalledWith('aria-live'));
    expect(getRunTrajectory).not.toHaveBeenCalledWith('aria-ghost');
  });
});
