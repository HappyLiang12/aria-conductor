import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DecisionQueue } from '../DecisionQueue';
import type { DecisionRow } from '../../hooks/useDecisionQueue';

const row: DecisionRow = {
  id: 'ap-1',
  approvalId: 'ap-1',
  runId: 'run-1',
  taskId: 'k-1',
  title: 'Fix pickup retry',
  state: 'REVIEW',
  askType: 'REVIEW_REQUEST',
  approvalType: 'TOOL_CALL',
  source: 'LEGACY_GATE',
  reason: 'Check output',
  requestedAt: '2026-10-27T10:00:00Z',
  isPermission: false,
  riskTier: null,
  toolName: null,
  expiresAt: null,
  blocksRunSlot: false,
};

function renderQueue(over: Partial<React.ComponentProps<typeof DecisionQueue>> = {}) {
  return render(
    <DecisionQueue
      rows={[row]}
      phase="success"
      partial={false}
      count={1}
      reviewCount={0}
      retry={vi.fn()}
      onActivate={vi.fn()}
      onDecide={vi.fn()}
      onAnswer={vi.fn()}
      collapsed={false}
      {...over}
    />,
  );
}

describe('DecisionQueue', () => {
  it('renders the decision section with the token surface and the legacy hooks', () => {
    renderQueue({ rows: [row], collapsed: false, count: 1 });
    const section = screen.getByTestId('decision-queue');
    expect(section).toHaveAttribute('data-collapsed', 'false');
    expect(section.querySelector('.decision-queue__count')).toHaveTextContent('1');
    expect(section.querySelector('[data-slot="card"]')).not.toBeNull();
  });

  it('heads the queue as a major decision group on the shared C type scale', () => {
    renderQueue();
    const heading = screen.getByRole('heading', { level: 2, name: /needs your decision/i });
    expect(heading).toHaveClass('text-[18px]', 'leading-[26px]');
  });

  it('marks only the row whose decision is in flight as busy', () => {
    renderQueue({
      rows: [row, { ...row, id: 'ap-2', approvalId: 'ap-2', title: 'Second decision' }],
      count: 2,
      busyIds: new Set(['ap-1']),
    });

    expect(screen.getByTestId('decision-row-ap-1')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId('decision-row-ap-2')).not.toHaveAttribute('aria-busy');
  });

  it('keeps a long title and reason readable without widening the row', () => {
    const long = 'deploy-the-long-running-migration-without-dropping-any-table-'.repeat(4);
    renderQueue({ rows: [{ ...row, title: long, reason: `${long}-reason` }], count: 1 });

    const title = screen.getByText(long);
    expect(title).toHaveClass('break-words');
    expect(screen.getByTestId('decision-row-ap-1')).toHaveClass('min-w-0');
  });

  it('renders the task, reason and one task-backed action', async () => {
    const onActivate = vi.fn();
    renderQueue({ onActivate });
    expect(screen.getByText('Fix pickup retry')).toBeInTheDocument();
    expect(screen.getByText('Check output')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(onActivate).toHaveBeenCalledWith(row);
  });

  // No run/agent/task/approval id may reach visible copy: the fallback heading
  // is human, and the ids stay on the row for correlation only.
  it('never prints a technical id even when the row carries one', () => {
    const untitled: DecisionRow = {
      ...row,
      id: '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607',
      approvalId: '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607',
      runId: '7c1d2e3f-4a5b-6c7d-8e9f-0a1b2c3d4e5f',
      taskId: null,
      title: 'Untitled decision',
      reason: 'A tool call needs sign-off',
    };
    const { container } = renderQueue({ rows: [untitled], count: 1 });

    expect(screen.getByText('Untitled decision')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/3f2a1b4c|7c1d2e3f/);
    expect(container.textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i);
  });

  it('never claims all clear while loading or unavailable', () => {
    const { rerender } = renderQueue({ rows: [], phase: 'loading', count: null });
    expect(screen.queryByText(/no decisions waiting/i)).not.toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
    rerender(
      <DecisionQueue
        rows={[]} phase="error" partial={false} count={null} reviewCount={null}
        retry={vi.fn()} onActivate={vi.fn()} onDecide={vi.fn()} onAnswer={vi.fn()}
        collapsed={false}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/unavailable/i);
    expect(screen.queryByText(/no decisions waiting/i)).not.toBeInTheDocument();
  });

  it('keeps the rows and names the partial source instead of claiming all clear', () => {
    renderQueue({ phase: 'success', partial: true, count: 1 });

    expect(screen.getByText(/refresh failed — showing last known decisions/i)).toBeInTheDocument();
    expect(screen.getByTestId('decision-row-ap-1')).toBeInTheDocument();
    expect(screen.queryByText(/^No decisions waiting$/)).not.toBeInTheDocument();
  });

  it('keeps an unlinked approval actionable with direct decide and inline answer', async () => {
    const onDecide = vi.fn();
    const onAnswer = vi.fn();
    const decideRow: DecisionRow = {
      ...row, id: 'ap-2', approvalId: 'ap-2', taskId: null, state: 'UNKNOWN', source: 'LEGACY_GATE',
    };
    const askRow: DecisionRow = {
      ...decideRow, id: 'ap-3', approvalId: 'ap-3', askType: 'QUESTION', source: 'CLARIFICATION', reason: 'Which environment?',
      blocksRunSlot: true,
    };
    renderQueue({ rows: [decideRow, askRow], count: 2, onDecide, onAnswer });

    expect(screen.getByText(/unavailable — decide here/i)).toBeInTheDocument();
    expect(screen.getByText(/unavailable — answer here/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(onDecide).toHaveBeenCalledWith(decideRow, true);
    await userEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(onDecide).toHaveBeenCalledWith(decideRow, false);

    await userEvent.click(screen.getByRole('button', { name: 'Answer' }));
    await userEvent.type(screen.getByRole('textbox', { name: /answer/i }), 'staging');
    await userEvent.click(screen.getByRole('button', { name: /answer & continue/i }));
    expect(onAnswer).toHaveBeenCalledWith(askRow, 'staging');
  });

  it('renders a served action error on the matching row', () => {
    renderQueue({ actionError: { id: 'ap-1', presented: { text: 'Answer was rejected' } } });
    expect(screen.getByRole('alert')).toHaveTextContent('Answer was rejected');
  });

  // A served action error keeps the ordinary path: the server's own text.
  it('keeps the server text for an action error', () => {
    renderQueue({ actionError: { id: 'ap-1', presented: { text: 'Decision failed.' } } });

    expect(screen.getByRole('alert')).toHaveTextContent('Decision failed.');
  });

  it('collapses only to the one-line all-clear section', () => {
    renderQueue({ rows: [], count: 0, collapsed: true });
    expect(screen.getByText(/no decisions waiting/i)).toBeInTheDocument();
    expect(screen.queryByTestId('state-notice-empty')).not.toBeInTheDocument();
  });

  it('labels a destructive tool ask with its risk and tool name', () => {
    const dangerous: DecisionRow = {
      ...row,
      id: 'ap-danger',
      approvalId: 'ap-danger',
      source: 'ACP_PERMISSION',
      askType: 'APPROVAL',
      riskTier: 'DESTRUCTIVE',
      toolName: 'Bash',
    };
    renderQueue({ rows: [dangerous], count: 1 });
    expect(screen.getByText('Dangerous')).toBeInTheDocument();
    expect(screen.getByText('Bash')).toBeInTheDocument();
  });

  // QA: a native ask's reason is the backend registration correlation. Its raw
  // request/session UUIDs must never reach the visible reason line: the row
  // shows the tool and risk, and the request id stays on the review surfaces'
  // Copy request action.
  it('replaces a native permission correlation with human copy, never its request id', () => {
    const permission: DecisionRow = {
      ...row,
      id: '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607',
      approvalId: '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607',
      source: 'ACP_PERMISSION',
      askType: 'APPROVAL',
      isPermission: true,
      riskTier: 'WRITE_LOCAL',
      toolName: 'write_file',
      reason:
        'Native permission request 3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607 '
        + 'from session 7c1d2e3f-4a5b-6c7d-8e9f-0a1b2c3d4e5f for tool write_file (NATIVE_TOOL)',
    };
    const { container } = renderQueue({ rows: [permission], count: 1 });

    expect(container).toHaveTextContent('The tool write_file needs your permission before it runs');
    expect(container.textContent).not.toContain('3f2a1b4c');
    expect(container.textContent).not.toContain('7c1d2e3f');
    expect(container.textContent).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i);
  });

  it('surfaces post-run reviews as a count, not decision rows', async () => {
    const onOpenReviews = vi.fn();
    renderQueue({ rows: [], count: 0, reviewCount: 3, onOpenReviews });
    expect(screen.getByText(/3 runs awaiting review/i)).toBeInTheDocument();
    expect(screen.queryAllByTestId(/^decision-row-/)).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: /open review board/i }));
    expect(onOpenReviews).toHaveBeenCalled();
  });

  it('tells the operator a clarification holds a run slot', () => {
    const clarification: DecisionRow = {
      ...row,
      id: 'ap-clar',
      approvalId: 'ap-clar',
      taskId: null,
      state: 'UNKNOWN',
      source: 'CLARIFICATION',
      askType: 'QUESTION',
      blocksRunSlot: true,
    };
    renderQueue({ rows: [clarification], count: 1 });
    expect(screen.getByText(/holds a run slot/i)).toBeInTheDocument();
  });

  it('keeps the run-slot warning on a card-linked clarification too', () => {
    const clarification: DecisionRow = {
      ...row,
      id: 'ap-card-clar',
      approvalId: 'ap-card-clar',
      taskId: 'k-1',
      source: 'CLARIFICATION',
      askType: 'QUESTION',
      blocksRunSlot: true,
    };
    renderQueue({ rows: [clarification], count: 1 });
    expect(screen.getByText(/holds a run slot — open the card to answer/i)).toBeInTheDocument();
  });
});

describe('DecisionQueue structured SELECT options', () => {
  it('renders multi-option choices with a Recommended badge and answers with the selected key', async () => {
    const onAnswer = vi.fn();
    const selectRow: DecisionRow = {
      ...row,
      id: 'ap-select',
      approvalId: 'ap-select',
      taskId: null,
      state: 'UNKNOWN',
      source: 'CLARIFICATION',
      askType: 'QUESTION',
      optionsJson: JSON.stringify([
        { key: 'a', label: 'Option A', detail: 'Fastest route' },
        { key: 'b', label: 'Option B', detail: 'Balanced route', recommended: true },
        { key: 'c', label: 'Option C', detail: 'Cheapest route' },
      ]),
    };
    renderQueue({ rows: [selectRow], count: 1, onAnswer });

    expect(screen.getByText('Option A')).toBeInTheDocument();
    expect(screen.getByText('Option B')).toBeInTheDocument();
    expect(screen.getByText('Option C')).toBeInTheDocument();
    expect(screen.getByText('Recommended')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('radio', { name: /option b/i }));
    await userEvent.click(screen.getByRole('button', { name: /submit choice/i }));

    expect(onAnswer).toHaveBeenCalledWith(selectRow, 'b');
  });

  it('never renders native permission options as SELECT cards', () => {
    const nativeRow: DecisionRow = {
      ...row,
      id: 'ap-native',
      approvalId: 'ap-native',
      source: 'ACP_PERMISSION',
      askType: 'APPROVAL',
      isPermission: true,
      toolName: 'Bash',
      optionsJson: JSON.stringify([
        { optionId: 'proceed_once', choice: 'ALLOW_ONCE' },
        { optionId: 'cancel', choice: 'DENY' },
      ]),
    };
    renderQueue({ rows: [nativeRow], count: 1 });

    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /submit choice/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Recommended')).not.toBeInTheDocument();
  });
});
