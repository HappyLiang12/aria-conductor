import { useMemo } from 'react';
import { cn } from 'cn';
import type { WorkflowNodeRun } from '../../api/dynamicWorkflows';
import { StatusBadge } from '../StatusBadge';
import { buildWorkflowGraph, formatDuration } from './workflowYaml';

export interface WorkflowKanbanViewProps {
  definitionYaml: string | null | undefined;
  nodeRuns: WorkflowNodeRun[];
  activeNodeIds?: string[];
  selectedNodeId?: string | null;
  onSelectNode: (nodeId: string) => void;
}

const COLUMNS: ReadonlyArray<{ status: string; label: string; accent: string }> = [
  { status: 'PENDING', label: 'Pending', accent: 'border-t-border' },
  { status: 'RUNNING', label: 'Running', accent: 'border-t-primary' },
  { status: 'WAITING_DECISION', label: 'Waiting for decision', accent: 'border-t-warning' },
  { status: 'COMPLETED', label: 'Completed', accent: 'border-t-success' },
  { status: 'FAILED', label: 'Failed', accent: 'border-t-destructive' },
];

/** Terminal oddities keep their own badge but must land in one of the five columns. */
function columnOf(status: string): string {
  if (status === 'SKIPPED') return 'COMPLETED';
  if (status === 'CANCELLED') return 'FAILED';
  if (status === 'PENDING' || status === 'RUNNING' || status === 'WAITING_DECISION'
    || status === 'COMPLETED' || status === 'FAILED') {
    return status;
  }
  return 'PENDING';
}

/**
 * Dynamic Kanban: one column per node lifecycle state, each card naming the
 * node, its kind, attempt and duration. Cards are buttons so a click drives the
 * same node inspector as the DAG.
 */
export function WorkflowKanbanView({
  definitionYaml,
  nodeRuns,
  activeNodeIds = [],
  selectedNodeId = null,
  onSelectNode,
}: WorkflowKanbanViewProps) {
  const graph = useMemo(
    () => buildWorkflowGraph(definitionYaml, nodeRuns, activeNodeIds),
    [definitionYaml, nodeRuns, activeNodeIds],
  );

  const grouped = useMemo(() => {
    const byColumn = new Map<string, typeof graph.nodes>();
    for (const column of COLUMNS) byColumn.set(column.status, []);
    for (const node of graph.nodes) {
      const column = columnOf(node.status);
      byColumn.get(column)?.push(node);
    }
    return byColumn;
  }, [graph.nodes]);

  if (graph.nodes.length === 0) {
    return (
      <div
        className="rounded-lg border border-border bg-muted/20 px-4 py-8 text-center text-sm text-muted-foreground"
        data-testid="kanban-empty"
      >
        No node runs to show for this workflow.
      </div>
    );
  }

  return (
    <div className="max-w-full min-w-0" data-testid="workflow-kanban">
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {COLUMNS.map((column) => {
          const nodes = grouped.get(column.status) ?? [];
          return (
            <section
              key={column.status}
              aria-label={`${column.label} nodes`}
              data-testid={`kanban-column-${column.status}`}
              className={cn(
                'flex min-w-0 flex-col gap-2 rounded-lg border border-t-4 border-border bg-muted/10 p-2',
                column.accent,
              )}
            >
              <header className="flex items-center justify-between gap-2 px-1">
                <h3 className="text-xs leading-[18px] font-semibold tracking-wide text-muted-foreground uppercase">
                  {column.label}
                </h3>
                <span className="rounded-sm bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">
                  {nodes.length}
                </span>
              </header>
              {nodes.length === 0 && (
                <p className="px-1 py-4 text-center text-xs text-muted-foreground">No nodes</p>
              )}
              {nodes.map((node) => {
                const selected = selectedNodeId === node.id;
                return (
                  <button
                    key={node.id}
                    type="button"
                    onClick={() => onSelectNode(node.id)}
                    aria-pressed={selected}
                    data-testid={`kanban-node-${node.id}`}
                    data-status={node.status}
                    className={cn(
                      'flex flex-col gap-1 rounded-md border border-border bg-card p-2 text-left transition-colors duration-[180ms] ease-out hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:outline-none',
                      selected && 'ring-2 ring-ring ring-offset-1',
                    )}
                  >
                    <span className="truncate text-[13px] leading-5 font-semibold text-card-foreground">
                      {node.title}
                    </span>
                    <span className="truncate font-mono text-[11px] leading-4 text-muted-foreground">
                      {node.id} · {node.kind}
                    </span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4 text-muted-foreground">
                      {node.attempt > 0 && <span>Attempt {node.attempt}</span>}
                      <span>{formatDuration(node.durationMs)}</span>
                    </span>
                    <StatusBadge status={node.status} size="sm" />
                  </button>
                );
              })}
            </section>
          );
        })}
      </div>
    </div>
  );
}

export default WorkflowKanbanView;
