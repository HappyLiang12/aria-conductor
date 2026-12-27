import type { DragEvent, ReactElement } from 'react';
import { Check, CornerDownRight, Maximize2, Pencil, X } from 'lucide-react';
import type { KanbanItem, KanbanPriority } from '../../types';
import { reviewNeedsHuman } from '../../utils/reviewState';
import { humanizeErrorText } from '../../api/errorPresentation';
import { sanitizeTechnicalText } from '../../utils/reference';
import { RunOutcomeChip } from '../ReviewPanels';
import { Badge } from '../ui/badge';
import { ApprovalModeBadge } from '../approval/ApprovalModeBadge';
import { Button } from '../ui/button';
import { Card } from '../ui/card';
import { Field } from '../ui/field';
import { Input } from '../ui/input';

export type CardFlash = 'ok' | 'err' | 'assign' | null;

export interface KanbanCardProps {
  item: KanbanItem;
  /** The card sits in the REVIEW gate column. */
  isGate: boolean;
  /**
   * A REVIEW card with no open ask is a completed result, not a decision:
   * it renders no approve/deny row. Defaults to true for every other card.
   */
  showDecisions?: boolean;
  dragging: boolean;
  flash: CardFlash;
  agentName?: string;
  transitionPending: boolean;
  feedbackOpen: boolean;
  feedbackValue: string;
  onDragStart: (event: DragEvent<HTMLDivElement>, id: string) => void;
  onDragEnd: () => void;
  onOpen: (id: string) => void;
  onQuickApprove: (id: string) => void;
  onRequestChanges: (id: string) => void;
  onFeedbackChange: (value: string) => void;
  onCancelRequestChanges: () => void;
  onSendRequestChanges: (id: string) => void;
  onQuickDeny: (id: string) => void;
  onExpandReview: (id: string) => void;
  onRequestCancel: (id: string) => void;
}

type BadgeVariant = 'secondary' | 'outline' | 'destructive' | 'default';

function priorityBadge(priority: KanbanPriority): { variant: BadgeVariant; className?: string } {
  switch (priority) {
    case 'CRITICAL':
      return { variant: 'destructive' };
    case 'HIGH':
      return { variant: 'outline', className: 'border-warning/50 text-warning' };
    case 'MEDIUM':
      return { variant: 'secondary' };
    case 'LOW':
    default:
      return { variant: 'outline' };
  }
}

function flashClass(flash: CardFlash): string {
  // Outline, not ring: the card's own state ring is a box-shadow, so a ring
  // flash would be painted over by that state. The outline is a separate
  // property. The REVIEW gate outline below shares the outline property, so it
  // is emitted only while no flash is active (see the className conditional).
  if (flash === 'err') return ' outline-2 outline-destructive/60';
  if (flash === 'assign') return ' outline-2 outline-warning/60';
  if (flash === 'ok') return ' outline-2 outline-primary/60';
  return '';
}

/**
 * One board card on a C Card. Presentation only: drag/click/decision handlers
 * stay in `KanbanBoard` so the LEGAL_DROPS state machine and mutations are
 * unchanged. `data-card`, the `.card`/`.kanban-card`/`card-open`/`t` hooks and
 * the accessible action names are the stable contract; only the G1-only
 * `.card-cancel`/`.card-approve`/`.card .owner`/`.card.moving*` stylesheet
 * child rules are reported for retirement with this packet (the `.card` base
 * rule still paints other pages).
 */
export function KanbanCard({
  item,
  isGate,
  showDecisions = true,
  dragging,
  flash,
  agentName,
  transitionPending,
  feedbackOpen,
  feedbackValue,
  onDragStart,
  onDragEnd,
  onOpen,
  onQuickApprove,
  onRequestChanges,
  onFeedbackChange,
  onCancelRequestChanges,
  onSendRequestChanges,
  onQuickDeny,
  onExpandReview,
  onRequestCancel,
}: KanbanCardProps): ReactElement {
  const priority = priorityBadge(item.priority);
  const assignee = item.assignee?.trim();
  const showAssignee = Boolean(assignee)
    && assignee?.toLowerCase() !== agentName?.trim().toLowerCase();
  const hasCancelButton = item.status !== 'DONE' && item.status !== 'CANCELLED';

  return (
    <Card
      size="sm"
      className={`card kanban-card group relative min-w-0 gap-0 p-0 transition-[ring-color,opacity,box-shadow] duration-[180ms] ease-out motion-reduce:transition-none ${
        dragging ? 'opacity-50' : ''
      }${flashClass(flash)}${isGate && !flash ? ' outline-1 outline-warning/30' : ''}`}
      data-card={item.id}
      data-flash={flash ?? undefined}
      draggable
      data-dragging={dragging || undefined}
      onDragStart={(event) => onDragStart(event, item.id)}
      onDragEnd={onDragEnd}
    >
      <button
        type="button"
        data-card-open
        className="card-open w-full p-3 text-left"
        draggable
        aria-label={`Open task ${item.title}`}
        onClick={(event) => {
          event.stopPropagation();
          onOpen(item.id);
        }}
      >
        {/* C3.3: card title is the object title (14/22); long names wrap. */}
        <div className={`t mt-1 mb-1.5 text-sm leading-[22px] font-semibold break-words text-card-foreground${hasCancelButton ? ' pr-6' : ''}`}>
          {item.title}
        </div>
        {/* F24: REVIEW is a badge only while an ask is open; a finished card in
            the Review column says so instead of reading as "needs you". */}
        {item.status === 'REVIEW' && reviewNeedsHuman(item) && (
          <Badge variant="secondary" className="border-warning/40 text-warning">Review</Badge>
        )}
        {item.status === 'REVIEW' && !reviewNeedsHuman(item) && (
          // QA R1: manual sign-off is retired, so a result card states the
          // neutral facts the drawer states — never a pending sign-off step.
          <span className="text-xs leading-[18px] text-muted-foreground">
            {item.linkedRunId ? 'Result' : 'Result · No linked run'}
          </span>
        )}
        {!!item.pendingAskCount && (
          <Badge
            variant="secondary"
            // `pill warn` stays: journey-agent-run-report.spec.ts parses the
            // "n asks" count out of the `.pill.warn` nodes; data-testid alone
            // would make that assertion vacuous.
            className="pill warn border-warning/40 bg-warning/10 text-warning"
            data-testid="ask-count-badge"
          >
            {item.pendingAskCount} asks
          </Badge>
        )}
        {item.status === 'REVIEW' && item.runOutcome && item.runOutcome !== 'UNKNOWN' && (
          // R-RFUX4: the board's compact REVIEW card carries the linked run's
          // outcome (the exported chip's own tones); UNKNOWN/null claim nothing.
          <RunOutcomeChip outcome={item.runOutcome} />
        )}
        {flash === 'assign' && (
          <span className="text-[12px] leading-[18px] text-warning">Aria assigning…</span>
        )}
        {item.lastError && (
          <div className="line-clamp-3 text-[12px] leading-[18px] break-words text-destructive">
            {humanizeErrorText(sanitizeTechnicalText(item.lastError))}
          </div>
        )}
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <Badge variant={priority.variant} className={priority.className}>
            {item.priority}
          </Badge>
          {/* The authority a dispatch inherits. Once the card has a linked run
              the card value is frozen behind that run's mode; `data-locked`
              flags the read-only state the drawer explains. */}
          <span
            data-testid="card-approval-mode"
            data-locked={item.linkedRunId ? 'true' : undefined}
            className="inline-flex"
          >
            <ApprovalModeBadge mode={item.approvalMode} />
          </span>
          {agentName && (
            <span className="inline-flex items-center gap-1 text-[12px] leading-[18px] break-words text-muted-foreground">
              <CornerDownRight aria-hidden="true" className="size-3 shrink-0" />
              {agentName}
            </span>
          )}
          {showAssignee && (
            <span className="text-[12px] leading-[18px] break-words text-muted-foreground">
              @{assignee}
            </span>
          )}
        </div>
      </button>
      {item.status === 'REVIEW' && showDecisions && (
        // Full quick decision lives on the card face: approve, request changes
        // (inline composer) and deny without opening the drawer/workspace.
        <div
          className="flex flex-wrap items-center gap-1 border-t px-3 py-2"
          onClick={(event) => event.stopPropagation()}
        >
          {feedbackOpen ? (
            <div className="flex w-full min-w-0 flex-col gap-2">
              <Field label="Request changes">
                {(control) => (
                  <Input
                    {...control}
                    autoFocus
                    placeholder="What should change?"
                    aria-label="Request-changes feedback"
                    value={feedbackValue}
                    onChange={(event) => onFeedbackChange(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') onCancelRequestChanges();
                    }}
                  />
                )}
              </Field>
              <div className="flex gap-1">
                <Button
                  size="xs"
                  aria-label="Send request changes"
                  disabled={transitionPending}
                  onClick={() => onSendRequestChanges(item.id)}
                >
                  Send
                </Button>
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label="Cancel request changes"
                  onClick={onCancelRequestChanges}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <>
              <Button
                variant="outline"
                size="xs"
                title={item.pendingAskCount
                  ? `Decide the ${item.pendingAskCount} pending ask${item.pendingAskCount === 1 ? '' : 's'} first`
                  : 'Approve (complete task)'}
                aria-label="Quick approve"
                disabled={transitionPending || !!item.pendingAskCount}
                onClick={() => onQuickApprove(item.id)}
              >
                <Check aria-hidden="true" /> Approve
              </Button>
              <Button
                variant="outline"
                size="xs"
                title="Request changes (sent back to the agent)"
                aria-label="Request changes"
                onClick={() => onRequestChanges(item.id)}
              >
                <Pencil aria-hidden="true" /> Changes
              </Button>
              <Button
                variant="destructive"
                size="xs"
                title="Deny (cancel task)"
                aria-label="Quick deny"
                disabled={transitionPending}
                onClick={() => onQuickDeny(item.id)}
              >
                <X aria-hidden="true" /> Deny
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                title="Expand review workspace"
                aria-label="Expand review workspace"
                onClick={() => onExpandReview(item.id)}
              >
                <Maximize2 aria-hidden="true" />
              </Button>
            </>
          )}
        </div>
      )}
      {hasCancelButton && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="absolute top-1 right-1"
          title="Cancel task"
          aria-label="Cancel task"
          disabled={transitionPending}
          onClick={(event) => {
            event.stopPropagation();
            onRequestCancel(item.id);
          }}
        >
          <X aria-hidden="true" />
        </Button>
      )}
    </Card>
  );
}

export default KanbanCard;
