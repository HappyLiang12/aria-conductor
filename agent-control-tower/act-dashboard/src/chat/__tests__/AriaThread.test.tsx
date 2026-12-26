import { describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import type { ChatModelAdapter, ThreadMessageLike } from '@assistant-ui/react';
import { AriaRuntimeProvider } from '../AriaRuntimeProvider';
import { AriaThread, activeApprovalSeeds } from '../AriaThread';
import type { ConversationActiveRun } from '../../api/ariaConversations';

vi.mock('../../api/approvals', () => ({
  decideApproval: vi.fn().mockResolvedValue({}),
  // The card reads the ask it names; an unreadable detail is its own state.
  getApproval: vi.fn().mockRejectedValue({ response: { status: 404 } }),
}));

const adapter = { async *run() {} } as unknown as ChatModelAdapter;

// jsdom ships no ResizeObserver; the generated thread observes its size.
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

async function renderSeeded(run: ConversationActiveRun) {
  const initialMessages = activeApprovalSeeds(run);
  await act(async () => {
    render(
      <AriaRuntimeProvider adapter={adapter} initialMessages={initialMessages}>
        <AriaThread />
      </AriaRuntimeProvider>,
    );
  });
}

const pendingApproval = {
  approvalId: 'ap-1',
  toolName: 'mcp__aria-conductor__recall_memory',
  riskTier: 'READ',
  expiresAt: '2026-11-20T11:00:00Z',
  optionsJson: JSON.stringify([
    { optionId: 'proceed_once', choice: 'ALLOW_ONCE' },
    { optionId: 'cancel', choice: 'DENY' },
  ]),
  source: 'ACP_PERMISSION',
  askType: 'APPROVAL',
  content: null,
  contextMd: null,
};

describe('activeApprovalSeeds', () => {
  it('seeds the pending approval as the reserved __approval tool call the stream emits', () => {
    const [seed] = activeApprovalSeeds({
      runId: 'run-live',
      status: 'RUNNING',
      approvals: [pendingApproval],
    });

    expect(seed.content).toEqual([
      expect.objectContaining({
        type: 'tool-call',
        toolName: '__approval',
        args: expect.objectContaining({
          approvalId: 'ap-1',
          toolName: 'mcp__aria-conductor__recall_memory',
          riskTier: 'READ',
        }),
      }),
    ]);
  });

  it('seeds a parked question as the clarification card, not an approval', () => {
    const [seed] = activeApprovalSeeds({
      runId: 'run-live',
      status: 'WAITING_INPUT',
      approvals: [{
        ...pendingApproval,
        askType: 'QUESTION',
        source: 'CLARIFICATION',
        content: 'Which environment?',
      }],
    });

    expect(seed.content).toEqual([
      expect.objectContaining({
        type: 'tool-call',
        toolName: '__question',
        args: expect.objectContaining({ approvalId: 'ap-1', question: 'Which environment?' }),
      }),
    ]);
  });

  it('seeds nothing for a conversation with no in-flight run', () => {
    expect(activeApprovalSeeds(null)).toEqual([]);
    expect(activeApprovalSeeds({ runId: 'r', status: 'RUNNING', approvals: [] })).toEqual([]);
  });
});

describe('AriaThread decision cards (H1 rehydration)', () => {
  it('renders the rehydrated approval as a decidable card in the transcript', async () => {
    await renderSeeded({ runId: 'run-live', status: 'RUNNING', approvals: [pendingApproval] });

    expect(screen.getByText(/Approve mcp__aria-conductor__recall_memory/i)).toBeTruthy();
    expect(screen.getByText('READ')).toBeTruthy();
    // The core's offered option is the card's action, so the decision is one click.
    expect(screen.getByRole('button', { name: 'Proceed once' })).toBeTruthy();
  });

  it('renders the rehydrated question as the clarification card', async () => {
    await renderSeeded({
      runId: 'run-live',
      status: 'WAITING_INPUT',
      approvals: [{
        ...pendingApproval,
        askType: 'QUESTION',
        source: 'CLARIFICATION',
        content: 'Which environment?',
      }],
    });

    expect(screen.getByText('Which environment?')).toBeTruthy();
    expect(screen.getByLabelText('Your answer')).toBeTruthy();
  });
});

// W3-B: message alignment and the inline AG-UI HTML surface. The operator's
// turn is a right-aligned, distinct bubble labelled "You"; Aria's answer is a
// wide left-aligned reading column labelled "Aria"; an HTML document in the
// answer renders as a scripts-only sandbox card with the source one click away.
describe('AriaThread message identity and inline HTML (W3-B)', () => {
  async function renderMessages(messages: ThreadMessageLike[]) {
    await act(async () => {
      render(
        <AriaRuntimeProvider adapter={adapter} initialMessages={messages}>
          <AriaThread />
        </AriaRuntimeProvider>,
      );
    });
  }

  const userTurn: ThreadMessageLike = {
    id: 'u-1',
    role: 'user',
    content: 'What needs my decision?',
    createdAt: new Date(),
  };

  const assistantTurn = (text: string): ThreadMessageLike => ({
    id: 'a-1',
    role: 'assistant',
    content: [{ type: 'text', text }],
    createdAt: new Date(),
    status: { type: 'complete', reason: 'stop' },
  });

  it('right-aligns a labelled user bubble and left-aligns a labelled Aria reply', async () => {
    await renderMessages([userTurn, assistantTurn('Two runs are waiting on you.')]);

    const userRoot = document.querySelector('[data-role="user"]') as HTMLElement;
    expect(userRoot).not.toBeNull();
    expect(within(userRoot).getByText('You')).toBeInTheDocument();
    const userBubble = userRoot.querySelector('.aui-user-message-content-wrapper') as HTMLElement;
    expect(userRoot).toHaveClass('grid-cols-1');
    expect(userBubble).toHaveClass('ml-auto', 'max-w-[80%]', 'w-fit');
    expect(within(userRoot).getByText('What needs my decision?')).toBeInTheDocument();

    const assistantRoot = document.querySelector('[data-role="assistant"]') as HTMLElement;
    expect(assistantRoot).not.toBeNull();
    expect(within(assistantRoot).getByText('Aria')).toBeInTheDocument();
    expect(assistantRoot).toHaveClass('me-auto');
    expect(await within(assistantRoot).findByText('Two runs are waiting on you.')).toBeInTheDocument();
  });

  it('shows each message timestamp beside its label (ARIA-F5)', async () => {
    const when = new Date('2026-12-17T10:30:00Z');
    await renderMessages([
      { ...userTurn, createdAt: when },
      { ...assistantTurn('Noted.'), createdAt: new Date('2026-12-17T10:31:00Z') },
    ]);

    const userRoot = document.querySelector('[data-role="user"]') as HTMLElement;
    const assistantRoot = document.querySelector('[data-role="assistant"]') as HTMLElement;
    const userTime = userRoot.querySelector('time[data-slot="aui_message-timestamp"]');
    const assistantTime = assistantRoot.querySelector('time[data-slot="aui_message-timestamp"]');
    expect(userTime).not.toBeNull();
    expect(assistantTime).not.toBeNull();
    expect(userTime).toHaveAttribute('dateTime', when.toISOString());
    expect(assistantTime).toHaveAttribute('dateTime', '2026-12-17T10:31:00.000Z');
    // The label element still carries the participant name.
    expect(within(userRoot).getByText('You')).toBeInTheDocument();
    expect(within(assistantRoot).getByText('Aria')).toBeInTheDocument();
  });

  it('renders a fenced HTML block as a sandboxed preview and keeps the prose', async () => {
    await renderMessages([
      assistantTurn(
        'Here is the report:\n\n'
        + '```html\n<!DOCTYPE html><html><body><h1>Revenue</h1></body></html>\n```\n\n'
        + 'That is all.',
      ),
    ]);

    const frame = await screen.findByTestId('sandboxed-html-frame');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    expect(frame.getAttribute('srcdoc')).toContain('<h1>Revenue</h1>');

    expect(screen.getByText('Here is the report:')).toBeInTheDocument();
    expect(screen.getByText('That is all.')).toBeInTheDocument();

    await act(async () => {
      screen.getByRole('button', { name: 'View HTML source' }).click();
    });
    const source = await screen.findByTestId('sandboxed-html-source');
    expect(source).toHaveTextContent('<!DOCTYPE html>');
  });

  it('lifts a bare DOCTYPE document out of the prose into the same card', async () => {
    await renderMessages([
      assistantTurn(
        'Intro\n\n<!DOCTYPE html><html><body><p>Bare</p></body></html>\n\nOutro',
      ),
    ]);

    const frame = await screen.findByTestId('sandboxed-html-frame');
    expect(frame.getAttribute('srcdoc')).toContain('<p>Bare</p>');
    expect(screen.getByText('Intro')).toBeInTheDocument();
    expect(screen.getByText('Outro')).toBeInTheDocument();
  });
});
