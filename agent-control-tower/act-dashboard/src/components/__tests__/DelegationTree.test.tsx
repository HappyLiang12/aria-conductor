import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DelegationTree from '../DelegationTree';

vi.mock('../../api/runs', () => ({
  getRunToolCalls: vi.fn(),
}));

import { getRunToolCalls } from '../../api/runs';

const getToolCalls = getRunToolCalls as Mock;

function renderTree(agentName?: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <DelegationTree runId="run-1" agentName={agentName} />
    </QueryClientProvider>,
  );
}

describe('DelegationTree', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Wave 2 D2: the delegation panel is a token Card surface; the
  // `.delegation-tree` hook and the worker copy stay unchanged.
  it('renders the orchestrator and its delegated workers on a token card', async () => {
    getToolCalls.mockResolvedValue([
      {
        id: 't1',
        toolName: 'create_agent',
        arguments: JSON.stringify({ role: 'qa' }),
        status: 'COMPLETED',
      },
      {
        id: 't2',
        toolName: 'run_agent',
        arguments: JSON.stringify({ agentId: 'abcdef1234' }),
        status: 'RUNNING',
      },
    ]);
    const { container } = renderTree('Aria');

    expect(await screen.findByText(/created worker · qa/)).toBeInTheDocument();
    expect(screen.getByText('Aria')).toBeInTheDocument();
    expect(screen.getByText(/ran agent/)).toBeInTheDocument();
    // The delegated agent id travels through the readable short label and Copy
    // reference; the full value never prints as text.
    expect(screen.queryByText(/abcdef1234/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy reference/i })).toBeInTheDocument();

    const tree = container.querySelector('.delegation-tree') as HTMLElement;
    expect(tree).not.toBeNull();
    expect(tree).toHaveAttribute('data-slot', 'card');
    expect(tree).toHaveTextContent('Delegation');
  });

  // Task 16: each worker is a relationship list item with a shared readable
  // status label; the full agent reference stays behind the short display.
  it('presents a readable worker status and keeps the full reference', async () => {
    getToolCalls.mockResolvedValue([
      {
        id: 't1',
        toolName: 'create_agent',
        arguments: JSON.stringify({ role: 'qa' }),
        status: 'COMPLETED',
      },
      {
        id: 't2',
        toolName: 'run_agent',
        arguments: JSON.stringify({ agentId: 'abcdef1234' }),
        status: 'RUNNING',
      },
    ]);
    const { container } = renderTree('Aria');

    const workers = await screen.findByRole('list', { name: /delegated workers/i });
    expect(within(workers).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('Completed')).toHaveAttribute('data-tone', 'success');
    expect(screen.getByText('Running')).toHaveAttribute('data-tone', 'info');
    expect(screen.getByText(/ran agent · abcdef12/)).toHaveAttribute('title', 'abcdef1234');
    // A readable relationship line, not a new runtime.
    expect(container.querySelector('.delegation-tree .border-l-2')).not.toBeNull();
    expect(container.querySelector('[role="progressbar"], [aria-valuenow]')).toBeNull();
  });

  it('renders nothing when the run never delegated', async () => {
    getToolCalls.mockResolvedValue([
      { id: 't3', toolName: 'write_file', arguments: '{}', status: 'COMPLETED' },
    ]);
    const { container } = renderTree();

    await waitFor(() => expect(getToolCalls).toHaveBeenCalled());
    expect(container.querySelector('.delegation-tree')).toBeNull();
    expect(screen.queryByText('Delegation')).not.toBeInTheDocument();
  });
});
