import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { WorkflowDagGraph } from '../WorkflowDagGraph';
import type { WorkflowNodeRun } from '../../../api/dynamicWorkflows';
import { QUOTE_YAML } from './fixtures';


function nodeRun(overrides: Partial<WorkflowNodeRun>): WorkflowNodeRun {
  return {
    id: `nr-${overrides.nodeId ?? 'x'}-${overrides.attempt ?? 1}`,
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
    durationMs: 1200,
    tokenUsageJson: null,
    errorCode: null,
    errorSummary: null,
    startedAt: null,
    completedAt: null,
    createdAt: '2026-12-01T10:00:00Z',
    ...overrides,
  };
}

describe('WorkflowDagGraph', () => {
  it('lays out YAML nodes by topological level with connectors', () => {
    render(
      <WorkflowDagGraph
        definitionYaml={QUOTE_YAML}
        nodeRuns={[nodeRun({ nodeId: 'intake' })]}
        onSelectNode={vi.fn()}
      />,
    );

    expect(screen.getByTestId('dag-node-intake')).toBeInTheDocument();
    expect(screen.getByTestId('dag-node-review')).toBeInTheDocument();
    expect(screen.getByTestId('dag-node-deliver')).toBeInTheDocument();
    expect(screen.getByTestId('dag-edge-intake-review')).toBeInTheDocument();
    expect(screen.getByTestId('dag-edge-review-deliver')).toBeInTheDocument();
  });

  it('colours nodes from the latest attempt and shows attempt badges', () => {
    render(
      <WorkflowDagGraph
        definitionYaml={QUOTE_YAML}
        nodeRuns={[
          nodeRun({ nodeId: 'intake', attempt: 1, status: 'COMPLETED' }),
          nodeRun({ nodeId: 'review', attempt: 2, status: 'FAILED', durationMs: 3400 }),
        ]}
        onSelectNode={vi.fn()}
      />,
    );

    expect(screen.getByTestId('dag-node-intake')).toHaveAttribute('data-status', 'COMPLETED');
    const review = screen.getByTestId('dag-node-review');
    expect(review).toHaveAttribute('data-status', 'FAILED');
    expect(review).toHaveTextContent('Attempt 2');
    expect(screen.getByTestId('dag-node-deliver')).toHaveAttribute('data-status', 'PENDING');
  });

  it('marks active nodes without a ledger row as running', () => {
    render(
      <WorkflowDagGraph
        definitionYaml={QUOTE_YAML}
        nodeRuns={[]}
        activeNodeIds={['review']}
        onSelectNode={vi.fn()}
      />,
    );

    expect(screen.getByTestId('dag-node-review')).toHaveAttribute('data-status', 'RUNNING');
  });

  it('reports the clicked node and the selected state', async () => {
    const onSelectNode = vi.fn();
    const { rerender } = render(
      <WorkflowDagGraph
        definitionYaml={QUOTE_YAML}
        nodeRuns={[]}
        onSelectNode={onSelectNode}
      />,
    );

    await userEvent.click(screen.getByTestId('dag-node-review'));
    expect(onSelectNode).toHaveBeenCalledWith('review');

    rerender(
      <WorkflowDagGraph
        definitionYaml={QUOTE_YAML}
        nodeRuns={[]}
        selectedNodeId="review"
        onSelectNode={onSelectNode}
      />,
    );
    expect(screen.getByTestId('dag-node-review')).toHaveAttribute('aria-pressed', 'true');
  });

  it('falls back to the node-run ledger when the YAML cannot be read', () => {
    render(
      <WorkflowDagGraph
        definitionYaml={'not: [valid: yaml'}
        nodeRuns={[nodeRun({ nodeId: 'intake', kind: 'AGENT' })]}
        onSelectNode={vi.fn()}
      />,
    );

    expect(screen.getByTestId('dag-node-intake')).toBeInTheDocument();
    expect(screen.queryByTestId('dag-edge-intake-review')).not.toBeInTheDocument();
  });

  it('shows an empty state when there is nothing to draw', () => {
    render(
      <WorkflowDagGraph definitionYaml={null} nodeRuns={[]} onSelectNode={vi.fn()} />,
    );
    expect(screen.getByTestId('dag-empty')).toBeInTheDocument();
  });
});
