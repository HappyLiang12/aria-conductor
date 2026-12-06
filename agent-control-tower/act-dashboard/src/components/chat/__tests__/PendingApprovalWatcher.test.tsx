import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PendingApprovalWatcher } from '../PendingApprovalWatcher';
import { ApprovalToolUI } from '../ApprovalToolUI';
import { getConversationActiveRun } from '../../../api/ariaConversations';
import { decideApproval, getApproval } from '../../../api/approvals';
import { announceApprovalSettled } from '../../../utils/approvalSignals';

vi.mock('../../../api/ariaConversations', () => ({
  getConversationActiveRun: vi.fn(),
}));
vi.mock('../../../api/approvals', () => ({
  getApproval: vi.fn(),
  decideApproval: vi.fn().mockResolvedValue({}),
}));

const pendingRun = {
  runId: 'run-1',
  status: 'WAITING_INPUT',
  approvals: [{
    approvalId: 'approval-next',
    toolName: 'bash',
    riskTier: 'DESTRUCTIVE',
    expiresAt: null,
    optionsJson: null,
    source: 'ACP_PERMISSION',
    askType: 'APPROVAL',
    content: null,
    contextMd: null,
  }],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getApproval).mockResolvedValue({
    id: 'approval-next',
    toolName: 'bash',
    arguments: '{"command":"ls"}',
  } as never);
});

describe('PendingApprovalWatcher', () => {
  it('surfaces the next ask after a decision without reloading', async () => {
    vi.mocked(getConversationActiveRun)
      .mockResolvedValueOnce(null)
      .mockResolvedValue(pendingRun as never);

    render(<PendingApprovalWatcher conversationId="conv-1" />);
    expect(screen.queryByText(/approve bash/i)).not.toBeInTheDocument();

    announceApprovalSettled();

    expect(await screen.findByText(/approve bash/i)).toBeInTheDocument();
    expect(await screen.findByText(/command: ls/)).toBeInTheDocument();
  });

  it('surfaces the next ask after a real Deny click', async () => {
    vi.mocked(getConversationActiveRun).mockResolvedValue(pendingRun as never);
    vi.mocked(getApproval).mockImplementation(async (id: string) => ({
      id,
      toolName: 'bash',
      arguments: '{"command":"ls"}',
    }) as never);

    render(
      <>
        <ApprovalToolUI
          type="tool-call"
          args={{ approvalId: 'approval-first', toolName: 'bash' } as never}
          toolName="__approval"
          toolCallId="approval-first"
          argsText=""
          status={{ type: 'complete' }}
          addResult={() => {}}
          resume={() => {}}
          respondToApproval={async () => {}}
        />
        <PendingApprovalWatcher conversationId="conv-1" />
      </>,
    );

    expect(await screen.findByText(/approve bash/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /deny/i }));
    await waitFor(() => expect(decideApproval).toHaveBeenCalledWith('approval-first', { approved: false }));

    const next = await screen.findByTestId('next-pending-approvals');
    expect(next).toBeInTheDocument();
    // The denied card collapsed to its receipt; the new ask is the live card.
    expect(screen.getByText(/approve bash/i)).toBeInTheDocument();
  });

  it('stops when the run has no further pending ask', async () => {
    vi.mocked(getConversationActiveRun).mockResolvedValue(null);

    render(<PendingApprovalWatcher conversationId="conv-1" />);
    announceApprovalSettled();

    await waitFor(() => expect(getConversationActiveRun).toHaveBeenCalled());
    expect(screen.queryByTestId('next-pending-approvals')).not.toBeInTheDocument();
  });

  it('does not repaint an ask the thread already shows', async () => {
    vi.mocked(getConversationActiveRun).mockResolvedValue(pendingRun as never);

    render(
      <PendingApprovalWatcher conversationId="conv-1" excludeApprovalIds={['approval-next']} />,
    );
    announceApprovalSettled();

    await waitFor(() => expect(getConversationActiveRun).toHaveBeenCalled());
    expect(screen.queryByTestId('next-pending-approvals')).not.toBeInTheDocument();
    expect(screen.queryByText(/approve bash/i)).not.toBeInTheDocument();
  });

  it('paints each pending ask once even when the run reports it twice', async () => {
    vi.mocked(getConversationActiveRun).mockResolvedValue({
      ...pendingRun,
      approvals: [pendingRun.approvals[0], pendingRun.approvals[0]],
    } as never);

    render(<PendingApprovalWatcher conversationId="conv-1" />);
    announceApprovalSettled();

    expect(await screen.findByTestId('next-pending-approvals')).toBeInTheDocument();
    expect(await screen.findAllByText(/approve bash/i)).toHaveLength(1);
  });
});
