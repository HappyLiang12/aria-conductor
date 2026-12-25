import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import MainChatPage from '../MainChatPage';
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
  getConversationActiveRun,
  getConversationTimeline,
  getLatestConversation,
  listConversations,
} from '../../api/ariaConversations';
import { getRunProgress } from '../../api/runs';

const mockStream = streamMessage as unknown as ReturnType<typeof vi.fn>;
const mockList = listConversations as unknown as ReturnType<typeof vi.fn>;
const mockLatest = getLatestConversation as unknown as ReturnType<typeof vi.fn>;
const mockTimeline = getConversationTimeline as unknown as ReturnType<typeof vi.fn>;
const mockActiveRun = getConversationActiveRun as unknown as ReturnType<typeof vi.fn>;
const mockProgress = getRunProgress as unknown as ReturnType<typeof vi.fn>;

const STORAGE_PREFIX = 'aria:approval-mode:';

function renderPage(initialEntry = '/aria') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <MainChatPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const radio = (name: RegExp) => screen.getByRole('radio', { name });

/** The last turn's stream options — where the approval mode travels. */
function lastStreamOptions() {
  const call = mockStream.mock.calls[mockStream.mock.calls.length - 1];
  return call?.[5] as { approvalMode?: string } | undefined;
}

async function sendMessage(text: string) {
  const textarea = screen.getByPlaceholderText(/Message Aria/);
  const callsBefore = mockStream.mock.calls.length;
  // userEvent types through React so the composer state is committed first.
  await userEvent.clear(textarea);
  await userEvent.type(textarea, text);
  await userEvent.keyboard('{Enter}');
  await waitFor(() => expect(mockStream.mock.calls.length).toBe(callsBefore + 1));
}

async function openLatest() {
  renderPage();
  await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-1'));
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  wsHandlers.length = 0;
  mockList.mockResolvedValue([
    { conversationId: 'conv-1', title: 'Deploy the crew', lastMessageAt: '2026-11-20T10:00:00Z', runCount: 2 },
    { conversationId: 'conv-2', title: 'Check runs', lastMessageAt: '2026-11-21T10:00:00Z', runCount: 1 },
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

describe('MainChatPage approval mode', () => {
  it('defaults to the safe ASK mode and switches to AUTO in one click for the next run', async () => {
    await openLatest();

    expect(radio(/ask/i)).toBeChecked();
    expect(radio(/auto/i)).not.toBeChecked();

    await sendMessage('hello');
    expect(lastStreamOptions()).toEqual(expect.objectContaining({ approvalMode: 'ASK' }));

    // Auto sits right beside Ask in the same selector: one click switches it.
    await userEvent.click(radio(/auto/i));
    expect(radio(/auto/i)).toBeChecked();
    expect(window.localStorage.getItem(`${STORAGE_PREFIX}conv-1`)).toBe('AUTO');

    await sendMessage('hello again');
    expect(lastStreamOptions()).toEqual(expect.objectContaining({ approvalMode: 'AUTO' }));
  });

  it('restores a conversation mode and resets a new chat to ASK', async () => {
    await openLatest();
    await userEvent.click(radio(/auto/i));
    expect(window.localStorage.getItem(`${STORAGE_PREFIX}conv-1`)).toBe('AUTO');

    // Reopening another conversation without a stored mode keeps the safe ASK default.
    mockTimeline.mockResolvedValue([]);
    await userEvent.click(screen.getByRole('button', { name: 'Check runs' }));
    await waitFor(() => expect(mockTimeline).toHaveBeenCalledWith('conv-2'));
    expect(radio(/ask/i)).toBeChecked();

    // Back to the first conversation: its own stored choice comes back.
    mockTimeline.mockResolvedValue([]);
    await userEvent.click(screen.getByRole('button', { name: 'Deploy the crew' }));
    await waitFor(() => expect(mockTimeline.mock.calls.filter((call) => call[0] === 'conv-1').length).toBe(2));
    expect(radio(/auto/i)).toBeChecked();

    // A new chat is a fresh scope: ASK again, and the next request carries it.
    await userEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(radio(/ask/i)).toBeChecked();
    expect(screen.queryByRole('radio', { name: /auto/i, checked: true })).toBeNull();

    await sendMessage('fresh start');
    expect(lastStreamOptions()).toEqual(expect.objectContaining({ approvalMode: 'ASK' }));
  });

  it('confirms FULL, stores it only on confirm, and focuses the FULL segment afterwards', async () => {
    await openLatest();
    expect(radio(/ask/i)).toBeChecked();

    // Requesting FULL first opens the explanation; nothing is stored yet.
    await userEvent.click(radio(/full/i));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(radio(/ask/i)).toBeChecked();
    expect(radio(/full/i)).not.toBeChecked();
    expect(window.localStorage.getItem(`${STORAGE_PREFIX}conv-1`)).toBeNull();

    // Cancelling leaves the previous mode, its checked state and focus intact.
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(radio(/ask/i)).toBeChecked();
    expect(radio(/ask/i)).toHaveFocus();

    // Confirming stores FULL and lands focus on the newly checked segment, not
    // on the radio the dialog restored focus to (the previously checked ASK).
    await userEvent.click(radio(/full/i));
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(radio(/full/i)).toBeChecked());
    expect(radio(/ask/i)).not.toBeChecked();
    expect(window.localStorage.getItem(`${STORAGE_PREFIX}conv-1`)).toBe('FULL');
    await waitFor(() => expect(radio(/full/i)).toHaveFocus());
    expect(radio(/full/i)).toHaveAttribute('tabindex', '0');

    await sendMessage('go all the way');
    expect(lastStreamOptions()).toEqual(expect.objectContaining({ approvalMode: 'FULL' }));
  });

  it('keeps the selector enabled during a run and pins the mode that run started with', async () => {
    // Hold the stream open so the page stays busy.
    let settle = () => {};
    mockStream.mockImplementation((_conversationId: string, _message: string, _history: unknown,
      _callbacks: StreamCallbacks) => new Promise<void>((resolve) => {
      settle = resolve;
    }));
    await openLatest();
    await sendMessage('long job');

    // Changing the mode is allowed while a run is active: it governs the next run.
    expect(radio(/ask/i)).not.toBeDisabled();
    expect(radio(/auto/i)).not.toBeDisabled();
    expect(radio(/full/i)).not.toBeDisabled();
    expect(screen.getByTestId('approval-run-hint')).toHaveTextContent(
      'This run keeps Ask; changes apply to the next run.',
    );

    await userEvent.click(radio(/auto/i));
    expect(radio(/auto/i)).toBeChecked();
    expect(window.localStorage.getItem(`${STORAGE_PREFIX}conv-1`)).toBe('AUTO');
    // The active run still keeps ASK — the hint says so after the change too.
    expect(screen.getByTestId('approval-run-hint')).toHaveTextContent(
      'This run keeps Ask; changes apply to the next run.',
    );

    // Settling the run clears the hint; the next turn carries the new mode.
    settle();
    await waitFor(() => expect(screen.queryByTestId('approval-run-hint')).toBeNull());
    await sendMessage('after settle');
    expect(lastStreamOptions()).toEqual(expect.objectContaining({ approvalMode: 'AUTO' }));
  });

  it('states the scope note for the mode that governs the next run', async () => {
    await openLatest();
    const note = () => document.getElementById('mc-scope-note');
    expect(note()).toHaveTextContent(
      'Aria can act on the live system. Approvals are required before destructive actions.',
    );

    await userEvent.click(radio(/auto/i));
    expect(note()).toHaveTextContent(
      'Aria can act on the live system. Writes run automatically; destructive actions still ask.',
    );

    await userEvent.click(radio(/full/i));
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(radio(/full/i)).toBeChecked());
    expect(note()).toHaveTextContent(
      'Aria can act on the live system. All tool operations run automatically; only questions and reviews ask.',
    );
  });

  it('names destructive, OPERATOR_ONLY/identity and host-file operations in the FULL confirmation', async () => {
    await openLatest();
    await userEvent.click(radio(/full/i));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/destructive/i);
    expect(dialog).toHaveTextContent(/OPERATOR_ONLY\/identity/i);
    expect(dialog).toHaveTextContent(/host-file/i);
    expect(dialog).toHaveTextContent(/clarification, question, and review/i);
  });
});
