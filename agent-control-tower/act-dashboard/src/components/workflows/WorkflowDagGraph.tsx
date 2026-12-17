import { useMemo, useState } from 'react';
import { cn } from 'cn';
import type { WorkflowNodeRun } from '../../api/dynamicWorkflows';
import { buildWorkflowGraph, formatDuration } from './workflowYaml';
import { Button } from '../ui/button';

export interface WorkflowDagGraphProps {
  definitionYaml: string | null | undefined;
  nodeRuns: WorkflowNodeRun[];
  activeNodeIds?: string[];
  selectedNodeId?: string | null;
  onSelectNode: (nodeId: string) => void;
}

export const NODE_STATUS_CLASS: Readonly<Record<string, string>> = {
  RUNNING: 'border-primary/60 bg-primary/5',
  COMPLETED: 'border-success bg-success-surface',
  FAILED: 'border-destructive bg-destructive-surface',
  WAITING_DECISION: 'border-warning bg-warning-surface',
  SKIPPED: 'border-border bg-muted/40',
  CANCELLED: 'border-border bg-muted/40',
  PENDING: 'border-border bg-card',
};

export const NODE_STATUS_DOT: Readonly<Record<string, string>> = {
  RUNNING: 'bg-primary',
  COMPLETED: 'bg-success',
  FAILED: 'bg-destructive',
  WAITING_DECISION: 'bg-warning',
  SKIPPED: 'bg-muted-foreground',
  CANCELLED: 'bg-muted-foreground',
  PENDING: 'bg-border',
};

const CARD_WIDTH = 216;
const CARD_HEIGHT = 88;
const COLUMN_GAP = 72;
const ROW_GAP = 20;
const PAD = 8;

function statusLabel(status: string): string {
  return status
    .toLowerCase()
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Interactive DAG: nodes are laid out by topological level (BFS from `entry`),
 * connectors are SVG cubic paths between the fixed-size cards, and every card
 * is a button that reports the selected node. Status colours come from the
 * latest node-run attempt.
 */
export function WorkflowDagGraph({
  definitionYaml,
  nodeRuns,
  activeNodeIds = [],
  selectedNodeId = null,
  onSelectNode,
}: WorkflowDagGraphProps) {
  const [zoom, setZoom] = useState(1);
  const graph = useMemo(
    () => buildWorkflowGraph(definitionYaml, nodeRuns, activeNodeIds),
    [definitionYaml, nodeRuns, activeNodeIds],
  );

  const positions = useMemo(() => {
    const map = new Map<string, { left: number; top: number }>();
    for (const node of graph.nodes) {
      map.set(node.id, {
        left: PAD + node.level * (CARD_WIDTH + COLUMN_GAP),
        top: PAD + node.row * (CARD_HEIGHT + ROW_GAP),
      });
    }
    return map;
  }, [graph.nodes]);

  if (graph.nodes.length === 0) {
    return (
      <div
        className="rounded-lg border border-border bg-muted/20 px-4 py-8 text-center text-sm text-muted-foreground"
        data-testid="dag-empty"
      >
        No workflow graph available for this run.
      </div>
    );
  }

  const rowsPerLevel = new Map<number, number>();
  for (const node of graph.nodes) {
    rowsPerLevel.set(node.level, Math.max(rowsPerLevel.get(node.level) ?? 0, node.row + 1));
  }
  const maxRows = Math.max(...rowsPerLevel.values());
  const width = PAD * 2 + graph.levelCount * CARD_WIDTH + Math.max(0, graph.levelCount - 1) * COLUMN_GAP;
  const height = PAD * 2 + maxRows * CARD_HEIGHT + Math.max(0, maxRows - 1) * ROW_GAP;

  return (
    <div className="min-w-0 max-w-full overflow-hidden rounded-lg border border-border bg-muted/10">
      <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-2 py-1.5">
        <Button type="button" variant="outline" size="xs" aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.1).toFixed(2)))}>−</Button>
        <span className="min-w-[3rem] text-center font-mono text-xs text-muted-foreground">{Math.round(zoom * 100)}%</span>
        <Button type="button" variant="outline" size="xs" aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(2, +(z + 0.1).toFixed(2)))}>+</Button>
        <Button type="button" variant="outline" size="xs" onClick={() => setZoom(1)}>Fit</Button>
        <span className="ml-auto text-[11px] text-muted-foreground">Scroll to explore →</span>
      </div>
      <div className="min-w-0 max-w-full overflow-auto p-2" data-testid="workflow-dag">
      <div className="relative origin-top-left" style={{ width: width * zoom, height: height * zoom }}>
        <div className="relative origin-top-left" style={{ width, height, transform: `scale(${zoom})` }}>
        <svg
          className="pointer-events-none absolute inset-0"
          width={width}
          height={height}
          aria-hidden="true"
          data-testid="dag-connectors"
        >
          <defs>
            <marker
              id="workflow-dag-arrow"
              viewBox="0 0 8 8"
              refX="7"
              refY="4"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M0,0 L8,4 L0,8 z" fill="var(--border)" />
            </marker>
          </defs>
          {graph.edges.map((edge) => {
            const from = positions.get(edge.from);
            const to = positions.get(edge.to);
            if (!from || !to) return null;
            const x1 = from.left + CARD_WIDTH;
            const y1 = from.top + CARD_HEIGHT / 2;
            const x2 = to.left;
            const y2 = to.top + CARD_HEIGHT / 2;
            const mid = x1 + Math.max(24, (x2 - x1) / 2);
            return (
              <path
                key={`${edge.from}->${edge.to}`}
                d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2} ${y2}`}
                fill="none"
                stroke="var(--border)"
                strokeWidth={1.5}
                markerEnd="url(#workflow-dag-arrow)"
                data-testid={`dag-edge-${edge.from}-${edge.to}`}
              />
            );
          })}
        </svg>

        {graph.nodes.map((node) => {
          const position = positions.get(node.id);
          const selected = selectedNodeId === node.id;
          return (
            <button
              key={node.id}
              type="button"
              onClick={() => onSelectNode(node.id)}
              aria-pressed={selected}
              data-testid={`dag-node-${node.id}`}
              data-status={node.status}
              className={cn(
                'absolute flex flex-col justify-between rounded-lg border-2 p-2.5 text-left transition-[box-shadow,background-color] duration-[180ms] ease-out hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:outline-none',
                NODE_STATUS_CLASS[node.status] ?? NODE_STATUS_CLASS.PENDING,
                selected && 'ring-2 ring-ring ring-offset-1',
              )}
              style={{
                left: position?.left,
                top: position?.top,
                width: CARD_WIDTH,
                height: CARD_HEIGHT,
              }}
            >
              <span className="flex w-full items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-2 shrink-0 rounded-full',
                    NODE_STATUS_DOT[node.status] ?? NODE_STATUS_DOT.PENDING,
                  )}
                />
                <span className="truncate text-[13px] leading-5 font-semibold text-foreground" title={node.title}>
                  {node.title}
                </span>
              </span>
              <span className="truncate font-mono text-[11px] leading-4 text-muted-foreground" title={`${node.id} · ${node.kind}`}>
                {node.id} · {node.kind}
              </span>
              <span className="flex w-full items-center justify-between gap-2 text-[11px] leading-4 text-muted-foreground">
                <span>{statusLabel(node.status)}</span>
                <span className="flex items-center gap-2">
                  {node.attempt > 0 && <span>Attempt {node.attempt}</span>}
                  {node.durationMs !== null && <span>{formatDuration(node.durationMs)}</span>}
                </span>
              </span>
            </button>
          );
        })}
        </div>
      </div>
      </div>
    </div>
  );
}

export default WorkflowDagGraph;
