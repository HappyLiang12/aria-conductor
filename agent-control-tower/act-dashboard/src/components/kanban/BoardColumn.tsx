import type { DragEvent, ReactElement, ReactNode } from 'react';
import type { KanbanItem, KanbanStatus } from '../../types';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';

export interface BoardColumnDef {
  key: KanbanStatus;
  label: string;
  isGate?: boolean;
}

export interface BoardBatchActions {
  running: boolean;
  /** Cards that need an individual decision and are excluded from every preset. */
  heldByAsk: number;
  completedCount: number;
  failedCount: number;
  batchCount: number;
  onAcceptAll: () => void;
  onReworkAll: () => void;
  onCancelAll: () => void;
}

export interface BoardColumnProps {
  column: BoardColumnDef;
  items: KanbanItem[];
  /** REVIEW only: finished cards with no open ask, folded below the decisions. */
  results?: KanbanItem[];
  draggingId: string | null;
  legalTargets: KanbanStatus[];
  onDragOver: (event: DragEvent<HTMLDivElement>, key: KanbanStatus) => void;
  onDrop: (key: KanbanStatus) => void;
  renderCard: (item: KanbanItem) => ReactNode;
  renderResultCard?: (item: KanbanItem) => ReactNode;
  batch?: BoardBatchActions;
}

/**
 * One board lane on a C Card. The visible column is the native drop target:
 * `data-col`, the `lane-<key>` test id and the `drop-legal`/`drop-illegal`
 * hooks stay on the same element the unit/E2E suites select, while the legal
 * affordance is painted with C outline/opacity utilities. The `col-k` class is
 * retained only as the E2E hook; its stylesheet block is reported for
 * retirement with this packet.
 */
export function BoardColumn({
  column,
  items,
  results = [],
  draggingId,
  legalTargets,
  onDragOver,
  onDrop,
  renderCard,
  renderResultCard,
  batch,
}: BoardColumnProps): ReactElement {
  const legal = draggingId !== null && legalTargets.includes(column.key);
  const illegal = draggingId !== null && !legalTargets.includes(column.key);
  const dropClass = `${legal ? ' drop-legal outline-2 outline-dashed outline-primary' : ''}${
    illegal ? ' drop-illegal opacity-50' : ''
  }`;
  const resultCards = renderResultCard ?? renderCard;

  return (
    <Card
      className={`col-k ${dropClass} flex h-full min-h-[460px] min-w-0 flex-col gap-0 p-0 ${
        column.isGate ? 'outline-1 outline-warning/50' : ''
      }`}
      data-col={column.key}
      data-testid={`lane-${column.key}`}
      data-drop={legal ? 'legal' : illegal ? 'illegal' : undefined}
      onDragOver={(event) => onDragOver(event, column.key)}
      onDrop={() => onDrop(column.key)}
    >
      <header className="flex min-h-11 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b px-3 py-2">
        {/* C3.3: lane eyebrow is a short section label (12/18). */}
        <h3 className="text-[12px] leading-[18px] font-semibold tracking-wide whitespace-nowrap text-muted-foreground uppercase">
          {column.label}
        </h3>
        <Badge
          variant="secondary"
          className="min-w-0 max-w-full shrink truncate tabular-nums"
          title={column.isGate ? `${items.length} pending · ${results.length} ready` : undefined}
          aria-label={column.isGate ? `${items.length} pending · ${results.length} ready` : undefined}
        >
          {column.isGate
            ? `${items.length}·${results.length} ready`
            : items.length}
        </Badge>
      </header>
      {column.isGate && items.length + results.length > 0 && batch && (
        <div
          className="flex flex-col gap-1 border-b p-2"
          title={batch.heldByAsk > 0
            ? `${batch.heldByAsk} card${batch.heldByAsk === 1 ? '' : 's'} with pending asks need${batch.heldByAsk === 1 ? 's' : ''} an individual decision`
            : undefined}
        >
          <Button
            variant="ghost"
            size="xs"
            className="h-auto justify-start py-1 text-left leading-snug whitespace-normal"
            disabled={batch.running || batch.completedCount === 0}
            onClick={batch.onAcceptAll}
          >
            Accept all completed ({batch.completedCount})
          </Button>
          <Button
            variant="ghost"
            size="xs"
            className="h-auto justify-start py-1 text-left leading-snug whitespace-normal"
            disabled={batch.running || batch.failedCount === 0}
            onClick={batch.onReworkAll}
          >
            Rework all failed ({batch.failedCount})
          </Button>
          <Button
            variant="ghost"
            size="xs"
            className="h-auto justify-start py-1 text-left leading-snug whitespace-normal"
            disabled={batch.running || batch.batchCount === 0}
            onClick={batch.onCancelAll}
          >
            Cancel all ({batch.batchCount})
          </Button>
        </div>
      )}
      <div className="flex min-h-[60px] min-w-0 flex-1 flex-col gap-2 p-2">
        {items.map((item) => renderCard(item))}
        {column.isGate && results.length > 0 && (
          // Finished cards with no open ask are results, not decisions: they
          // stay reachable but never offer approve/deny.
          <details className="review-results border-t border-border/60 pt-2" data-testid="review-results">
            <summary className="cursor-pointer px-1 py-1 text-xs font-medium text-muted-foreground">
              {results.length} result{results.length === 1 ? '' : 's'}
            </summary>
            <div className="mt-2 flex flex-col gap-2">
              {results.map((item) => resultCards(item))}
            </div>
          </details>
        )}
      </div>
    </Card>
  );
}

export default BoardColumn;
