import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import type { ChatModelAdapter } from '@assistant-ui/react';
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
