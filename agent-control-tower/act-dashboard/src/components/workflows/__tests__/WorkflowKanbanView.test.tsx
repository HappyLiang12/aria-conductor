import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WorkflowKanbanView } from '../WorkflowKanbanView';
import type { WorkflowNodeRun } from '../../../api/dynamicWorkflows';
import { QUOTE_YAML } from './fixtures';

function nodeRun(overrides: Partial<WorkflowNodeRun>): WorkflowNodeRun {
  return {
    id: `nr-${overrides.nodeId ?? 'x'}`,
    workflowRunId: 'run-1',
    nodeId: 'intake',
    kind: 'AGENT',
    attempt: 1,
    status: 'COMPLETED',
    agentRunId: null,
    approvalId: null,
    inputsSnapshotJson: null,
    outputJson: null,
    checkpointStateJson: null,
    durationMs: 1500,
    tokenUsageJson: null,
    errorCode: null,
    errorSummary: null,
    startedAt: null,
    completedAt: null,
    createdAt: '2026-12-01T10:00:00Z',
    ...overrides,
  };
}

describe('WorkflowKanbanView', () => {
  it('renders the five lifecycle columns', () => {
    render(<WorkflowKanbanView definitionYaml={QUOTE_YAML} nodeRuns={[]} onSelectNode={vi.fn()} />);

    for (const status of ['PENDING', 'RUNNING', 'WAITING_DECISION', 'COMPLETED', 'FAILED']) {
      expect(screen.getByTestId(`kanban-column-${status}`)).toBeInTheDocument();
    }
  });

  it('places each node in its status column with kind, attempt and duration', () => {
    render(
      <WorkflowKanbanView
        definitionYaml={QUOTE_YAML}
        nodeRuns={[
          nodeRun({ nodeId: 'intake', status: 'COMPLETED', attempt: 1, durationMs: 1500 }),
          nodeRun({ nodeId: 'review', kind: 'GATE', status: 'WAITING_DECISION', attempt: 2 }),
        ]}
        onSelectNode={vi.fn()}
      />,
    );

    const completed = screen.getByTestId('kanban-column-COMPLETED');
    expect(within(completed).getByTestId('kanban-node-intake')).toHaveTextContent('Attempt 1');
    expect(within(completed).getByTestId('kanban-node-intake')).toHaveTextContent('1.5s');

    const waiting = screen.getByTestId('kanban-column-WAITING_DECISION');
    expect(within(waiting).getByTestId('kanban-node-review')).toHaveTextContent('GATE');
    expect(within(waiting).getByTestId('kanban-node-review')).toHaveTextContent('Waiting for decision');

    // A declared node the engine has not reached stays pending.
    expect(
      within(screen.getByTestId('kanban-column-PENDING')).getByTestId('kanban-node-deliver'),
    ).toBeInTheDocument();
  });

  it('maps skipped to completed and cancelled to failed without changing their badge', () => {
    render(
      <WorkflowKanbanView
        definitionYaml={QUOTE_YAML}
        nodeRuns={[
          nodeRun({ nodeId: 'intake', status: 'SKIPPED' }),
          nodeRun({ nodeId: 'review', kind: 'GATE', status: 'CANCELLED' }),
        ]}
        onSelectNode={vi.fn()}
      />,
    );

    expect(
      within(screen.getByTestId('kanban-column-COMPLETED')).getByTestId('kanban-node-intake'),
    ).toHaveTextContent('Skipped');
    expect(
      within(screen.getByTestId('kanban-column-FAILED')).getByTestId('kanban-node-review'),
    ).toHaveTextContent('Cancelled');
  });

  it('drives node selection from a card click', async () => {
    const onSelectNode = vi.fn();
    render(
      <WorkflowKanbanView
        definitionYaml={QUOTE_YAML}
        nodeRuns={[nodeRun({ nodeId: 'review', kind: 'GATE', status: 'FAILED' })]}
        onSelectNode={onSelectNode}
      />,
    );

    await userEvent.click(screen.getByTestId('kanban-node-review'));
    expect(onSelectNode).toHaveBeenCalledWith('review');
  });

  it('lays the five columns out in a responsive grid with no fixed-width overflow', () => {
    render(<WorkflowKanbanView definitionYaml={QUOTE_YAML} nodeRuns={[]} onSelectNode={vi.fn()} />);

    const kanban = screen.getByTestId('workflow-kanban');
    expect(kanban).toHaveClass('max-w-full', 'min-w-0');
    expect(kanban).not.toHaveClass('overflow-x-auto');

    const grid = kanban.firstElementChild;
    expect(grid).toHaveClass(
      'grid',
      'min-w-0',
      'grid-cols-1',
      'sm:grid-cols-2',
      'lg:grid-cols-3',
      'xl:grid-cols-5',
      'gap-3',
    );
    expect(grid).not.toHaveClass('flex', 'min-w-max');

    for (const status of ['PENDING', 'RUNNING', 'WAITING_DECISION', 'COMPLETED', 'FAILED']) {
      const column = screen.getByTestId(`kanban-column-${status}`);
      expect(column).toHaveClass('min-w-0');
      expect(column).not.toHaveClass('w-56', 'shrink-0');
    }
  });

  it('shows an empty state with no nodes at all', () => {
    render(<WorkflowKanbanView definitionYaml={null} nodeRuns={[]} onSelectNode={vi.fn()} />);
    expect(screen.getByTestId('kanban-empty')).toBeInTheDocument();
  });
});
