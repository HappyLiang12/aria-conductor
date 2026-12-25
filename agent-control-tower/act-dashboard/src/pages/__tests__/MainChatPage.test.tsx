import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import type { ThreadMessageLike } from '@assistant-ui/react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import MainChatPage, { failedRunReplyText, toSeedMessages } from '../MainChatPage';
import { isToolFailureResult } from '../../components/assistant-ui/elements/tool-fallback.aui';
import type { StreamCallbacks } from '../../api/aria';
import type { WsEvent } from '../../types';

vi.mock('../../api/aria', () => ({
  streamMessage: vi.fn(),
}));
vi.mock('../../api/ariaConversations', () => ({
  listConversations: vi.fn(),
  getLatestConversation: vi.fn(),
  getConversationTimeline: vi.fn(),
  getConversationActiveRun: vi.fn(),
  deleteConversation: vi.fn(),
  renameConversation: vi.fn(),
}));
vi.mock('../../api/runs', () => ({
  cancelRun: vi.fn().mockResolvedValue({}),
  getRunProgress: vi.fn().mockResolvedValue([]),
  getRunToolCalls: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../api/skills', () => ({ listSkills: vi.fn().mockResolvedValue([]) }));
vi.mock('../../api/memory', () => ({
  listMemoryProposals: vi.fn().mockResolvedValue([]),
  decideMemoryProposal: vi.fn(),
}));

// The generated assistant-ui thread owns the transcript DOM (it has its own
// test surface); the page owns the shell, the switcher, the composer, the stop
// control and the empty state, so those stay real here. The mock still renders
// the `indicator` the page passes, so the live ProgressTimeline wiring is
// exercised through the page instead of being swallowed by the stub.
vi.mock('../../chat/AriaThread', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../chat/AriaThread')>();
  return {
    ...actual,
    AriaThread: ({ indicator }: { indicator?: ReactNode }) => (
      <div className="mc-stack">thread{indicator}</div>
    ),
  };
});

type WsHandler = (event: WsEvent) => void;
const wsHandlers: WsHandler[] = [];
const wsContext = {
  lastMessage: null as WsEvent | null,
  isConnected: true,
  subscribe: (handler: WsHandler) => {
    wsHandlers.push(handler);
    return {
      unsubscribe: () => {
        const index = wsHandlers.indexOf(handler);
        if (index >= 0) wsHandlers.splice(index, 1);
      },
    };
  },
};
vi.mock('../../components/Layout', () => ({
  useWebSocketContext: () => wsContext,
}));

import { streamMessage } from '../../api/aria';
import {
  deleteConversation,
  getConversationActiveRun,
  getConversationTimeline,
  getLatestConversation,
  listConversations,
  renameConversation,
} from '../../api/ariaConversations';
import { cancelRun, getRunProgress } from '../../api/runs';

const mockStream = streamMessage as unknown as ReturnType<typeof vi.fn>;
const mockList = listConversations as unknown as ReturnType<typeof vi.fn>;
const mockLatest = getLatestConversation as unknown as ReturnType<typeof vi.fn>;
const mockTimeline = getConversationTimeline as unknown as ReturnType<typeof vi.fn>;
const mockActiveRun = getConversationActiveRun as unknown as ReturnType<typeof vi.fn>;
const mockDelete = deleteConversation as unknown as ReturnType<typeof vi.fn>;
const mockRename = renameConversation as unknown as ReturnType<typeof vi.fn>;
const mockCancel = cancelRun as unknown as ReturnType<typeof vi.fn>;
const mockProgress = getRunProgress as unknown as ReturnType<typeof vi.fn>;

function renderPage(initialEntry = '/aria') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    qc,
    ...render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[initialEntry]}>
          <MainChatPage />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

/**
 * The page opens one SSE request per turn; hold it open until the turn is
 * aborted. The returned handle is the signal and per-turn options the page
 * actually handed the stream, so a Stop can be proven to abort the client
 * request (not merely call the server cancel) and to mark the turn cancelled.
 */
function holdStream() {
  const held: {
    signal?: AbortSignal;
    options?: Parameters<typeof streamMessage>[5];
  } = {};
  mockStream.mockImplementation((
    _conversationId: string,
    _message: string,
    _history: unknown,
    _callbacks: StreamCallbacks,
    signal?: AbortSignal,
    options?: Parameters<typeof streamMessage>[5],
  ) => {
    held.signal = signal;
    held.options = options;
    return new Promise<void>((_resolve, reject) => {
      signal?.addEventListener('abort', () => {
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  });
  return held;
}

async function sendText(text: string) {
  const textarea = screen.getByPlaceholderText(/Message Aria/);
  fireEvent.change(textarea, { target: { value: text } });
  fireEvent.keyDown(textarea, { key: 'Enter' });
  await waitFor(() => expect(mockStream).toHaveBeenCalledTimes(1));
}

beforeEach(() => {
  vi.clearAllMocks();
  wsHandlers.length = 0;
  mockList.mockResolvedValue([
    { conversationId: 'conv-1', title: 'Deploy the crew', lastMessageAt: '2026-11-20T10:00:00Z', runCount: 2 },
  ]);
  mockLatest.mockResolvedValue({ conversationId: 'conv-1', lastMessageAt: '2026-11-20T10:00:00Z', runCount: 2 });
  mockTimeline.mockResolvedValue([
    { role: 'user', content: 'Deploy the crew', timestamp: '2026-11-20T09:59:00Z', runId: 'run-0' },
    { role: 'assistant', content: 'Crew deployed.', timestamp: '2026-11-20T10:00:00Z', runId: 'run-0' },
  ]);
  mockProgress.mockResolvedValue([]);
  mockActiveRun.mockResolvedValue(null);
  mockStream.mockResolvedValue(undefined);
});

describe('MainChatPage', () => {
  // Task 17: the page matrix requires `/aria` to lead with its own level-one
  // heading. The conversation title is context under it, never the page name.
  it('leads the header with the stable Aria heading and keeps the conversation title as context', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Deploy the crew' });

    const heading = screen.getByRole('heading', { level: 1, name: 'Aria Assistant' });
    expect(heading).toBeVisible();
    // The active conversation stays readable context beneath the page heading.
    expect(screen.getByText('Deploy the crew', { selector: '.mc-header-title' })).toBeTruthy();
    // The collapse control remains part of the same header.
    expect(screen.getByRole('button', { name: /Hide conversations/i })).toBeTruthy();
  });

  it('lists conversations, marks the latest as active and loads its timeline into the thread', async () => {
    renderPage();

    expect(await screen.findByRole('button', { name: /Delete conversation Deploy the crew/i })).toBeTruthy();
    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-1'));
    expect(screen.getByRole('button', { name: 'Deploy the crew' }).getAttribute('aria-current')).toBe('true');
    // The thread owns the transcript; the page still hands it the history it loaded.
    expect(await screen.findByText('thread')).toBeTruthy();
    expect(screen.queryByText('Ask Aria anything.')).toBeNull();
  });

  it('lists conversations newest-first and sinks rows with no valid timestamp to the bottom', async () => {
    mockList.mockResolvedValue([
      { conversationId: 'conv-old', title: 'Old thread', lastMessageAt: '2026-11-01T10:00:00Z', runCount: 1 },
      { conversationId: 'conv-bad', title: 'Undated thread', lastMessageAt: 'nope', runCount: 1 },
      { conversationId: 'conv-new', title: 'Newest thread', lastMessageAt: '2026-11-25T10:00:00Z', runCount: 1 },
      { conversationId: 'conv-created', title: 'Created-only thread', lastMessageAt: '', createdAt: '2026-11-15T10:00:00Z', runCount: 1 },
      { conversationId: 'conv-mid', title: 'Middle thread', updatedAt: '2026-11-20T10:00:00Z', runCount: 1 },
    ]);

    renderPage();

    await waitFor(() => {
      const titles = Array.from(document.querySelectorAll('.mc-conversation-open'))
        .map((node) => node.textContent?.trim());
      expect(titles).toEqual([
        'Newest thread',
        'Middle thread',
        'Created-only thread',
        'Old thread',
        'Undated thread',
      ]);
    });
  });

  it('shows staged progress while waiting for a response', async () => {
    holdStream();
    renderPage();
    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-1'));

    await sendText('Long job');

    expect(await screen.findByText('Connecting…')).toBeTruthy();
  });

  it('shows the active conversation immediately in the sidebar before the list refreshes, then deduplicates it', async () => {
    holdStream();
    mockList.mockResolvedValue([]);
    mockLatest.mockResolvedValue(null);
    mockTimeline.mockResolvedValue([]);
    renderPage();
    await screen.findByText('Ask Aria anything.');

    await sendText('First prompt');
    const conversationId = mockStream.mock.calls[0][0] as string;
    const callbacks = mockStream.mock.calls[0][3] as StreamCallbacks;

    await waitFor(() => {
      const rows = document.querySelectorAll('.mc-conversation');
      expect(rows).toHaveLength(1);
      expect(rows[0].querySelector('[aria-current="true"]')).not.toBeNull();
    });
    expect(screen.getByRole('button', { name: 'Conversation' })).toHaveAttribute('aria-current', 'true');

    // The backend list catches up with the same conversation: still one row.
    mockList.mockResolvedValue([
      { conversationId, title: 'First prompt', lastMessageAt: '2026-12-25T10:00:00Z', runCount: 1 },
    ]);
    act(() => callbacks.onThinking?.('run-1'));
    act(() => callbacks.onDone?.({ runId: 'run-1', conversationId, intent: '' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'First prompt' })).toBeInTheDocument());
    expect(document.querySelectorAll('.mc-conversation')).toHaveLength(1);
  });

  it('sends the page-loaded history with the turn and replays progress when the run settles', async () => {
    holdStream();
    renderPage();
    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-1'));

    await sendText('Status?');

    const call = mockStream.mock.calls[0];
    expect(call[0]).toBe('conv-1');
    expect(call[1]).toBe('Status?');
    expect(call[2]).toEqual([
      { role: 'user', content: 'Deploy the crew' },
      { role: 'assistant', content: 'Crew deployed.' },
    ]);

    const callbacks = call[3] as StreamCallbacks;
    act(() => callbacks.onThinking?.('run-1'));
    await screen.findByRole('button', { name: /Stop the turn/i });

    act(() => callbacks.onMessage?.('Raft needs a majority. The crew is healthy.'));
    act(() => callbacks.onDone?.({ runId: 'run-1', conversationId: 'conv-1', intent: 'status' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: /Stop the turn/i })).toBeNull());
    expect(await screen.findByRole('button', { name: /Send message/i })).toBeTruthy();
    await waitFor(() => expect(mockProgress).toHaveBeenCalledWith('run-1', 0));
  });

  it('invalidates pending memory proposals when a live turn finishes', async () => {
    holdStream();
    const { qc } = renderPage();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-1'));

    await sendText('Status?');
    const callbacks = mockStream.mock.calls[0][3] as StreamCallbacks;
    act(() => callbacks.onThinking?.('run-1'));
    await screen.findByRole('button', { name: /Stop the turn/i });

    act(() => callbacks.onDone?.({ runId: 'run-1', conversationId: 'conv-1', intent: 'status' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /Stop the turn/i })).toBeNull());

    // PendingMemoryStrip reads ['memory-proposals', 'PENDING']; invalidating the
    // prefix refetches it so a proposal lands without a page reload.
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['memory-proposals'] });
  });

  it('stops the turn through the server cancel path once the run id is known', async () => {
    const held = holdStream();
    renderPage();
    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-1'));
    const listCallsBeforeStop = mockList.mock.calls.length;

    await sendText('Long job');
    const callbacks = mockStream.mock.calls[0][3] as StreamCallbacks;
    act(() => callbacks.onThinking?.('run-42'));
    expect(held.options?.isCancelled?.()).toBe(false);
    fireEvent.click(await screen.findByRole('button', { name: /Stop the turn/i }));

    // Stop must abort the one SSE request the page opened, not just ask the
    // server to cancel the run: deleting `adapter.cancel()` has to fail here.
    await waitFor(() => expect(held.signal?.aborted).toBe(true));
    expect(held.options?.isCancelled?.()).toBe(true);
    // The aborted turn settles, so the composer returns to Send.
    expect(await screen.findByRole('button', { name: /Send message/i })).toBeTruthy();
    await waitFor(() => expect(mockCancel).toHaveBeenCalledWith('run-42'));
    // The stopped turn's conversation exists server-side, so the switcher must
    // refresh once the cancel settles instead of waiting for a page reload.
    await waitFor(() => expect(mockList.mock.calls.length).toBeGreaterThan(listCallsBeforeStop));

    // A cancelled turn must not poison the next one: the flag is cleared when a
    // new turn opens, so a later close is not mistaken for a dropped connection.
    const textarea = screen.getByPlaceholderText(/Message Aria/);
    fireEvent.change(textarea, { target: { value: 'Again' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => expect(mockStream).toHaveBeenCalledTimes(2));
    expect(held.options?.isCancelled?.()).toBe(false);
  });

  it('backs the pending Stop control with the shared button and reports a failed cancel as unconfirmed', async () => {
    // A pending turn offers one action — Stop — on the shared token control. If
    // the server-side cancel is refused, the page must say the stop was not
    // confirmed; it must never present the turn as stopped.
    holdStream();
    mockCancel.mockRejectedValueOnce(new Error('cancel refused'));
    renderPage();
    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-1'));

    await sendText('Long job');
    const callbacks = mockStream.mock.calls[0][3] as StreamCallbacks;
    act(() => callbacks.onThinking?.('run-7'));

    const stop = await screen.findByRole('button', { name: /Stop the turn/i });
    expect(stop).toHaveAttribute('data-slot', 'button');
    fireEvent.click(stop);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Stop not confirmed');
    expect(alert).not.toHaveTextContent(/stopped/i);
    // The refused stop still has a real recovery: the composer returns to Send.
    expect(await screen.findByRole('button', { name: 'Send message' })).toBeTruthy();
  });

  it('renders the live progress frames in the thread indicator', async () => {
    holdStream();
    renderPage();
    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-1'));

    await sendText('Long job');
    const callbacks = mockStream.mock.calls[0][3] as StreamCallbacks;
    act(() => callbacks.onThinking?.('run-1'));
    await screen.findByRole('button', { name: /Stop the turn/i });
    await waitFor(() => expect(wsHandlers.length).toBeGreaterThan(0));

    act(() => {
      wsHandlers.forEach((handler) => handler({
        type: 'run.progress',
        payload: { runId: 'run-1', kind: 'TOOL_CALL', content: '', toolName: 'read_file', seq: 1, partId: 'p1' },
        timestamp: '2026-11-20T10:00:01Z',
      } as WsEvent));
    });

    // The page passes the live ProgressTimeline as the thread's indicator; the
    // mocked thread renders it, so this is the page-level progress assertion.
    expect(await screen.findByText('read_file')).toBeTruthy();
    expect(screen.getByTestId('mc-progress')).toBeTruthy();
  });

  it('never replays a failed turn as assistant history', async () => {
    holdStream();
    mockTimeline.mockResolvedValue([
      { role: 'user', content: 'Deploy the crew', timestamp: '2026-11-20T09:59:00Z', runId: 'run-0' },
      { role: 'assistant', content: '回合執行失敗：boom', timestamp: '2026-11-20T10:00:00Z', runId: 'run-0', error: true },
    ]);
    renderPage();
    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-1'));

    await sendText('Status?');

    expect(mockStream.mock.calls[0][2]).toEqual([{ role: 'user', content: 'Deploy the crew' }]);
  });

  it('keeps a failed server-side cancel visible in the state notice', async () => {
    holdStream();
    mockCancel.mockRejectedValueOnce(new Error('cancel refused'));
    renderPage();
    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-1'));

    await sendText('Long job');
    const callbacks = mockStream.mock.calls[0][3] as StreamCallbacks;
    act(() => callbacks.onThinking?.('run-7'));
    fireEvent.click(await screen.findByRole('button', { name: /Stop the turn/i }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('cancel refused');
  });

  it('renames a conversation inline from the switcher', async () => {
    mockRename.mockResolvedValue({
      conversationId: 'conv-1',
      title: 'Renamed crew',
      lastMessageAt: '2026-11-20T10:00:00Z',
      runCount: 2,
    });
    renderPage();
    await screen.findByRole('button', { name: 'Deploy the crew' });

    fireEvent.click(screen.getByRole('button', { name: /Rename conversation Deploy the crew/i }));
    const input = await screen.findByLabelText('Rename conversation Deploy the crew');
    fireEvent.change(input, { target: { value: 'Renamed crew' } });
    fireEvent.submit(input.closest('form') as HTMLFormElement);

    await waitFor(() => expect(mockRename).toHaveBeenCalledWith('conv-1', 'Renamed crew'));
    expect(await screen.findByRole('button', { name: 'Renamed crew' })).toBeInTheDocument();
  });

  it('deletes a conversation only after confirmation and then starts a new chat', async () => {
    mockDelete.mockResolvedValue(undefined);
    renderPage();
    await screen.findByRole('button', { name: 'Deploy the crew' });

    fireEvent.click(screen.getByRole('button', { name: /Delete conversation Deploy the crew/i }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeTruthy();
    // ARIA-F8: the delete copy names the surviving Run transcripts threads so a
    // deleted conversation's run-backed thread is not a surprise on /chat.
    expect(dialog.textContent).toMatch(/Run transcripts/i);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mockDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Delete conversation Deploy the crew/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('conv-1'));
    await screen.findByText('Ask Aria anything.');
  });

  it('closes the mobile conversations overlay on Escape (ARIA-F7)', async () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width: 900px'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      renderPage();
      await screen.findByRole('button', { name: 'Deploy the crew' });
      expect(screen.getByRole('button', { name: /hide conversations/i })).toBeInTheDocument();

      fireEvent.keyDown(window, { key: 'Escape' });

      await waitFor(() =>
        expect(screen.getByRole('button', { name: /show conversations/i })).toBeInTheDocument(),
      );
    } finally {
      window.matchMedia = original;
    }
  });

  it('keeps the mobile conversations overlay open when Escape closes a confirm dialog', async () => {
    mockDelete.mockResolvedValue(undefined);
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('max-width: 900px'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      renderPage();
      await screen.findByRole('button', { name: 'Deploy the crew' });
      expect(screen.getByRole('button', { name: /hide conversations/i })).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: /Delete conversation Deploy the crew/i }));
      expect(await screen.findByRole('dialog')).toBeInTheDocument();

      // Escape closes the dialog (it owns the key) — the overlay underneath
      // must not collapse with it, or the operator loses their place.
      fireEvent.keyDown(window, { key: 'Escape' });

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(screen.getByRole('button', { name: /hide conversations/i })).toBeInTheDocument();
    } finally {
      window.matchMedia = original;
    }
  });

  it('enables Send as soon as the composer has text and sends on click', async () => {
    holdStream();
    renderPage();
    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-1'));

    const send = screen.getByRole('button', { name: 'Send message' });
    expect(send).toBeDisabled();

    fireEvent.change(screen.getByPlaceholderText(/Message Aria/), {
      target: { value: 'Write the release notes to RELEASE.md' },
    });
    expect(send).toBeEnabled();

    fireEvent.click(send);
    await waitFor(() => expect(mockStream).toHaveBeenCalledTimes(1));
    expect(mockStream.mock.calls[0][1]).toBe('Write the release notes to RELEASE.md');
  });

  it('keeps the composer node and the typed text while the conversation opens and its history loads', async () => {
    // The page seeds the runtime from persisted history, so it remounts the
    // provider when that history arrives. The composer must not ride along: the
    // operator can already be typing when the load lands, and a replaced
    // textarea swallows the keystroke and leaves Send disabled with an empty box.
    holdStream();
    let releaseTimeline!: (entries: unknown[]) => void;
    mockTimeline.mockReturnValue(new Promise((resolve) => { releaseTimeline = resolve; }));
    renderPage();

    // Settle the conversation id adoption first (that commit remounts the
    // provider), so the typing below races only the history load.
    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-1'));
    await act(async () => {});

    const composer = screen.getByPlaceholderText(/Message Aria/);
    fireEvent.change(composer, { target: { value: 'Draft the release notes' } });
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();

    await act(async () => {
      releaseTimeline([
        { role: 'user', content: 'Deploy the crew', timestamp: '2026-11-20T09:59:00Z', runId: 'run-0' },
      ]);
    });
    await screen.findByText('thread');

    const after = screen.getByPlaceholderText(/Message Aria/);
    expect(after).toBe(composer);
    expect(after).toHaveValue('Draft the release notes');
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
  });

  it('keeps the Aria heading and the draft outside the keyed runtime while its history remounts', async () => {
    // The runtime remounts when the selected conversation's persisted history
    // lands. The page heading and the composer must not ride along: the heading
    // is page chrome and the draft is the operator's in-progress text.
    holdStream();
    let releaseTimeline!: (entries: unknown[]) => void;
    mockTimeline.mockReturnValue(new Promise((resolve) => { releaseTimeline = resolve; }));
    renderPage();

    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-1'));
    await act(async () => {});

    const heading = screen.getByRole('heading', { level: 1, name: 'Aria Assistant' });
    const composer = screen.getByPlaceholderText(/Message Aria/);
    fireEvent.change(composer, { target: { value: 'Draft the release notes' } });

    await act(async () => {
      releaseTimeline([
        { role: 'user', content: 'Deploy the crew', timestamp: '2026-11-20T09:59:00Z', runId: 'run-0' },
      ]);
    });
    await screen.findByText('thread');

    expect(screen.getByRole('heading', { level: 1, name: 'Aria Assistant' })).toBe(heading);
    const after = screen.getByPlaceholderText(/Message Aria/);
    expect(after).toBe(composer);
    expect(after).toHaveValue('Draft the release notes');
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
  });

  it('opens the conversation named by the route param instead of the latest one', async () => {
    mockList.mockResolvedValue([
      { conversationId: 'conv-1', title: 'Deploy the crew', lastMessageAt: '2026-11-20T10:00:00Z', runCount: 2 },
      { conversationId: 'conv-2', title: 'Check runs', lastMessageAt: '2026-11-21T10:00:00Z', runCount: 1 },
    ]);
    mockTimeline.mockResolvedValue([
      { role: 'user', content: 'Check runs', timestamp: '2026-11-21T09:00:00Z', runId: 'run-9' },
    ]);
    renderPage('/aria?conversationId=conv-2');

    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-2'));
    expect(mockLatest).not.toHaveBeenCalled();
  });

  it('opens another conversation from the switcher', async () => {
    mockList.mockResolvedValue([
      { conversationId: 'conv-1', title: 'Deploy the crew', lastMessageAt: '2026-11-20T10:00:00Z', runCount: 2 },
      { conversationId: 'conv-2', title: 'Check runs', lastMessageAt: '2026-11-21T10:00:00Z', runCount: 1 },
    ]);
    mockTimeline.mockImplementation(async (id: string) => (
      id === 'conv-2'
        ? [{ role: 'user', content: 'Check runs', timestamp: '2026-11-21T09:00:00Z', runId: 'run-9' }]
        : [{ role: 'assistant', content: 'Crew deployed.', timestamp: '2026-11-20T10:00:00Z', runId: 'run-0' }]
    ));
    renderPage();
    await screen.findByRole('button', { name: 'Check runs' });

    fireEvent.click(screen.getByRole('button', { name: 'Check runs' }));

    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-2'));
    expect(await screen.findByRole('button', { name: 'Check runs' })).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Empty-chat polish: readable scope copy, starter prompts, the disabled-Send
// explanation and a real level-one heading.
// ---------------------------------------------------------------------------
describe('MainChatPage empty-chat polish', () => {
  function renderEmptyPage() {
    mockList.mockResolvedValue([]);
    mockLatest.mockResolvedValue(null);
    mockTimeline.mockResolvedValue([]);
    return renderPage();
  }

  it('states the scope in readable body copy above the composer', async () => {
    renderEmptyPage();
    await screen.findByText('Ask Aria anything.');

    const note = document.getElementById('mc-scope-note');
    expect(note).not.toBeNull();
    expect(note!.tagName).toBe('P');
    // The default mode is ASK (safe confirmation), so the scope note states
    // that approvals are required; the mode-aware variants live in
    // MainChatApprovalMode.test.
    expect(note).toHaveTextContent(
      'Aria can act on the live system. Approvals are required before destructive actions.',
    );
    // The old all-caps, 0.6rem `.ai-hint` fine print must be gone.
    expect(note!.className).not.toContain('ai-hint');
    expect(note!.className).toContain('text-sm');
    expect(screen.queryByText(/streams live/i)).toBeNull();
    expect(screen.getByPlaceholderText(/Message Aria/)).toHaveAttribute('aria-describedby', 'mc-scope-note');
  });

  it('fills the composer from a starter prompt without sending a turn', async () => {
    renderEmptyPage();
    await screen.findByText('Ask Aria anything.');

    fireEvent.click(screen.getByRole('button', { name: 'Summarize overnight runs' }));

    expect(screen.getByPlaceholderText(/Message Aria/)).toHaveValue('Summarize overnight runs');
    expect(mockStream).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
  });

  it('explains the disabled Send while the composer is empty', async () => {
    renderEmptyPage();
    await screen.findByText('Ask Aria anything.');

    const send = screen.getByRole('button', { name: 'Send message' });
    expect(send).toBeDisabled();
    expect(send).toHaveAttribute('title', 'Type a message to send');
    // No second helper string beside the placeholder.
    expect(screen.queryByText('Type a message to send')).toBeNull();

    fireEvent.change(screen.getByPlaceholderText(/Message Aria/), { target: { value: 'Hi' } });

    expect(send).toBeEnabled();
    expect(send).toHaveAttribute('title', 'Send message (Enter)');
  });

  it('exposes the page title as a level-one heading named Aria Assistant', async () => {
    renderEmptyPage();
    await screen.findByText('Ask Aria anything.');

    const heading = screen.getByRole('heading', { level: 1, name: 'Aria Assistant' });
    expect(heading.tagName).toBe('H1');
  });
});

// ---------------------------------------------------------------------------
// Wave 2 D6. The residual rail and live progress are token Cards; the `.mc-*`
// hooks the aria-main-chat E2E drives stay in the markup.
// ---------------------------------------------------------------------------
describe('MainChatPage token surfaces', () => {
  it('draws the conversation rail and the live progress on token Cards and keeps the mc hooks', async () => {
    holdStream();
    const { container } = renderPage();
    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-1'));

    // The rail is a token Card inside the preserved `.mc-sidebar` hook.
    expect(container.querySelector('.mc-sidebar')).not.toBeNull();
    expect(container.querySelector('.mc-sidebar [data-slot="card"]')).not.toBeNull();
    expect(container.querySelector('.mc-conversation-list')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Deploy the crew' })).toBeTruthy();

    await sendText('Long job');
    const callbacks = mockStream.mock.calls[0][3] as StreamCallbacks;
    act(() => callbacks.onThinking?.('run-1'));
    await screen.findByRole('button', { name: /Stop the turn/i });
    await waitFor(() => expect(wsHandlers.length).toBeGreaterThan(0));

    act(() => {
      wsHandlers.forEach((handler) => handler({
        type: 'run.progress',
        payload: { runId: 'run-1', kind: 'TOOL_CALL', content: '', toolName: 'read_file', seq: 1, partId: 'p1' },
        timestamp: '2026-11-20T10:00:01Z',
      } as WsEvent));
    });

    const progress = await screen.findByTestId('mc-progress');
    expect(progress).toHaveAttribute('data-slot', 'card');
    expect(within(progress).getByText('read_file')).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// H1 — run continuity across a reload: an open conversation whose run is still
// RUNNING on a pending decision must restore working state, Stop and the card.
// ---------------------------------------------------------------------------
describe('MainChatPage mid-run reload (H1)', () => {
  const pendingApproval = {
    approvalId: 'ap-1',
    toolName: 'mcp__aria-conductor__recall_memory',
    riskTier: 'READ',
    expiresAt: '2026-11-20T11:00:00Z',
    optionsJson: '[{"optionId":"proceed_once","choice":"ALLOW_ONCE"}]',
    source: 'ACP_PERMISSION',
    askType: 'APPROVAL',
    content: null,
    contextMd: null,
  };
  const liveRun = { runId: 'run-live', status: 'RUNNING', approvals: [pendingApproval] };

  async function openWithLiveRun() {
    mockActiveRun.mockResolvedValue(liveRun);
    renderPage();
    await waitFor(() => expect(mockActiveRun).toHaveBeenCalledWith('conv-1'));
    await screen.findByRole('button', { name: /Stop the turn/i });
  }

  it('restores the working state, Stop and the pending decision the timeline cannot hold', async () => {
    await openWithLiveRun();

    expect(screen.getByText('working')).toBeTruthy();
    // The steps the run already produced are backfilled from the progress log.
    await waitFor(() => expect(mockProgress).toHaveBeenCalledWith('run-live', 0));
    // Send stays disabled: the composer belongs to the run that is still going.
    expect(screen.queryByRole('button', { name: /Send message/i })).toBeNull();
  });

  it('stops the re-adopted run through the server cancel path and hands the composer back', async () => {
    await openWithLiveRun();

    fireEvent.click(screen.getByRole('button', { name: /Stop the turn/i }));

    await waitFor(() => expect(mockCancel).toHaveBeenCalledWith('run-live'));
    expect(await screen.findByRole('button', { name: /Send message/i })).toBeTruthy();
    expect(screen.queryByText('working')).toBeNull();
    // The transcript is re-read once the stop is confirmed, not left as it was.
    await waitFor(() => expect(mockTimeline.mock.calls.length).toBeGreaterThan(1));
  });

  it('settles the working state when the re-adopted run completes on the socket', async () => {
    await openWithLiveRun();
    await waitFor(() => expect(wsHandlers.length).toBeGreaterThan(0));
    const timelineCalls = mockTimeline.mock.calls.length;

    act(() => {
      wsHandlers.forEach((handler) => handler({
        type: 'run.completed',
        payload: { runId: 'run-live', status: 'COMPLETED' },
        timestamp: '2026-11-20T10:00:30Z',
      } as WsEvent));
    });

    await waitFor(() => expect(screen.queryByRole('button', { name: /Stop the turn/i })).toBeNull());
    expect(await screen.findByRole('button', { name: /Send message/i })).toBeTruthy();
    await waitFor(() => expect(mockTimeline.mock.calls.length).toBeGreaterThan(timelineCalls));
  });

  it('ignores another run completing while a re-adopted run is still going', async () => {
    await openWithLiveRun();

    act(() => {
      wsHandlers.forEach((handler) => handler({
        type: 'run.completed',
        payload: { runId: 'some-other-run', status: 'COMPLETED' },
        timestamp: '2026-11-20T10:00:30Z',
      } as WsEvent));
    });

    expect(screen.getByRole('button', { name: /Stop the turn/i })).toBeTruthy();
  });

});

// ---------------------------------------------------------------------------
// Persisted tool rows: a reloaded conversation must draw the same tool cards
// the live turn drew, not stringified `tool_call:` text / raw output.
// ---------------------------------------------------------------------------
describe('toSeedMessages tool rows', () => {
  const partsOf = (message: ThreadMessageLike | undefined) => (
    Array.isArray(message?.content) ? message.content : []
  ) as Array<Record<string, unknown>>;

  it('seeds a persisted call and its result as one tool part, not raw text', () => {
    const messages = toSeedMessages([
      { role: 'user', content: 'Read the README', timestamp: '2026-11-20T09:59:00Z', runId: 'run-1' },
      {
        role: 'tool',
        content: 'tool_call: read_file {"path":"README.md"}',
        timestamp: '2026-11-20T09:59:01Z',
        runId: 'run-1',
        toolCallId: 'call-1',
        toolStatus: 'EXECUTING',
      },
      {
        role: 'tool',
        content: '# Aria Conductor',
        timestamp: '2026-11-20T09:59:02Z',
        runId: 'run-1',
        toolCallId: 'call-1',
        toolStatus: 'COMPLETED',
      },
      { role: 'assistant', content: 'It is the README.', timestamp: '2026-11-20T09:59:03Z', runId: 'run-1' },
    ]);

    // Nothing is stringified back into assistant text, so the thread can only
    // draw the tool through ToolFallback.
    const seededText = messages
      .map((message) => (typeof message.content === 'string' ? message.content : ''))
      .join('\n');
    expect(seededText).not.toContain('tool_call:');

    const toolMessage = messages[1];
    expect(partsOf(toolMessage)).toEqual([{
      type: 'tool-call',
      toolCallId: 'call-1',
      toolName: 'read_file',
      argsText: '{"path":"README.md"}',
      args: { path: 'README.md' },
      result: '# Aria Conductor',
    }]);
    expect(toolMessage.status).toEqual({ type: 'complete', reason: 'stop' });
  });

  it('keeps a rehydrated JSON-string failure classifiable after seeding', () => {
    const raw = '{"ok":false,"errorType":"NOT_FOUND","error":"Run not found"}';
    const messages = toSeedMessages([
      {
        role: 'tool',
        content: 'tool_call: mcp_call {"input":{"toolName":"get_run"}}',
        timestamp: '2026-12-05T10:00:00Z',
        runId: 'run-m6',
        toolCallId: 'call-fail',
        toolStatus: 'EXECUTING',
      },
      {
        role: 'tool',
        content: raw,
        timestamp: '2026-12-05T10:00:01Z',
        runId: 'run-m6',
        toolCallId: 'call-fail',
        toolStatus: 'COMPLETED',
      },
    ]);

    const part = partsOf(messages[0])[0];
    expect(part.result).toBe(raw);
    // The rehydrated row carries no error flag; the shared classifier must see it.
    expect(part.isError).toBeUndefined();
    expect(isToolFailureResult(part.result, part.isError as boolean | undefined)).toBe(true);
  });

  it('leaves a PENDING call unresolved and keeps its id deterministic', () => {
    const entries = [{
      role: 'tool',
      content: 'tool_call: read_file {"path":"a.md"}',
      timestamp: '2026-11-20T10:00:00Z',
      runId: 'run-2',
      toolCallId: 'call-2',
      toolStatus: 'PENDING',
    }];

    const [message] = toSeedMessages(entries);

    expect(message.status).toEqual({ type: 'running' });
    expect(partsOf(message)[0]).toMatchObject({ type: 'tool-call', toolName: 'read_file' });
    expect(partsOf(message)[0].result).toBeUndefined();
    expect(toSeedMessages(entries)[0].id).toBe(message.id);
  });

  it('marks a DENIED result as an error and falls back to text when a call cannot be attributed', () => {
    const messages = toSeedMessages([
      {
        role: 'tool',
        content: 'tool_call: write_file {"path":"a.md"}',
        timestamp: '2026-11-20T10:01:00Z',
        runId: 'run-3',
      },
      {
        // No toolCallId: attribution falls back to the run's open call.
        role: 'tool',
        content: 'permission denied',
        timestamp: '2026-11-20T10:01:01Z',
        runId: 'run-3',
        toolStatus: 'DENIED',
      },
      {
        // The call row never landed, so this row keeps the previous rendering.
        role: 'tool',
        content: 'orphan output',
        timestamp: '2026-11-20T10:02:00Z',
        runId: 'run-4',
        toolStatus: 'COMPLETED',
      },
    ]);

    expect(partsOf(messages[0])[0]).toMatchObject({
      toolName: 'write_file',
      result: 'permission denied',
      isError: true,
    });
    expect(messages[1].content).toBe('orphan output');
  });
});

describe('failed run reply visibility', () => {
  it('shows the actual errorMessage when a failed run has empty output', () => {
    const messages = toSeedMessages([
      { role: 'user', content: 'Run it', timestamp: '2026-11-20T10:00:00Z', runId: 'run-fail' },
      {
        role: 'assistant',
        content: '',
        timestamp: '2026-11-20T10:00:01Z',
        runId: 'run-fail',
        error: true,
        errorMessage: 'Workspace upload failed',
      } as never,
    ]);

    expect(messages[1].role).toBe('assistant');
    expect(messages[1].content).toBe('Run failed — Workspace upload failed');
  });

  it('falls back to plain-language guidance when a failed run has no error detail', () => {
    const messages = toSeedMessages([
      {
        role: 'assistant',
        content: '',
        timestamp: '2026-11-20T10:00:01Z',
        runId: 'run-fail',
        error: true,
      },
    ]);

    expect(messages[0].content).toBe('Run failed — check Operations or provider settings.');
  });

  it('normalizes a persisted failed-turn error message into the reply bubble', () => {
    const messages = toSeedMessages([
      {
        role: 'assistant',
        content: '回合執行失敗：provider down',
        timestamp: '2026-11-20T10:00:01Z',
        runId: 'run-fail',
        error: true,
      },
    ]);

    expect(messages[0].content).toBe('Run failed — provider down');
  });
});


describe('failedRunReplyText', () => {
  it('prefers the real reason, strips technical ids and keeps plain language', () => {
    expect(failedRunReplyText({
      message: 'turn failed',
      turnFailed: true,
      runId: 'run-1',
      reason: 'provider down for 123e4567-e89b-12d3-a456-426614174000',
    })).toBe('Run failed — provider down for [id]');
  });

  it('falls back when the backend error is missing or generic', () => {
    const fallback = 'Run failed — check Operations or provider settings.';
    expect(failedRunReplyText(undefined)).toBe(fallback);
    expect(failedRunReplyText('')).toBe(fallback);
    expect(failedRunReplyText('unknown error')).toBe(fallback);
    expect(failedRunReplyText({ message: 'unknown error' })).toBe(fallback);
    expect(failedRunReplyText({ reason: '原因不明' })).toBe(fallback);
  });

  it('humanizes a raw APIError JSON blob into plain-language copy', () => {
    const raw = '{"name":"APIError","data":{"message":"Invalid API key","statusCode":401,"isRetryable":false}}';
    expect(failedRunReplyText(raw)).toBe(
      'The AI service rejected the API key (401). Check Configure → LLM Providers.',
    );
    expect(failedRunReplyText({ message: 'turn failed', turnFailed: true, reason: raw })).toBe(
      'The AI service rejected the API key (401). Check Configure → LLM Providers.',
    );
    expect(failedRunReplyText(raw)).not.toContain('APIError');
    expect(failedRunReplyText(raw)).not.toContain('{');
  });

  it('humanizes other APIError payloads and truncated JSON blobs', () => {
    const quota = '{"name":"APIError","data":{"message":"Provider quota exceeded","statusCode":429}}';
    expect(failedRunReplyText(quota)).toBe('The AI service returned an error: Provider quota exceeded');
    expect(failedRunReplyText(quota)).not.toContain('"name"');

    const truncated = '{"name":"APIError","data":{"message":"Invalid API key","statusCode":401';
    expect(failedRunReplyText(truncated)).toBe(
      'The AI service rejected the API key (401). Check Configure → LLM Providers.',
    );
  });
});
