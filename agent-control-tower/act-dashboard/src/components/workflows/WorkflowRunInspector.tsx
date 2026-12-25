import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, GitBranch, RotateCcw, Square } from 'lucide-react';
import type {
  WorkflowDefinition,
  WorkflowFailureBrief,
  WorkflowNodeRun,
  WorkflowRunDetail,
} from '../../api/dynamicWorkflows';
import { latestNodeRuns } from '../../api/dynamicWorkflows';
import { ArtifactPreview } from '../ArtifactPreview';
import { StatusBadge } from '../StatusBadge';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import { WorkflowDagGraph } from './WorkflowDagGraph';
import { WorkflowKanbanView } from './WorkflowKanbanView';
import { formatDuration } from './workflowYaml';
import { formatTimestamp as sharedFormatTimestamp } from '../../utils/formatTime';

export interface WorkflowRunInspectorProps {
  detail: WorkflowRunDetail;
  definition?: WorkflowDefinition | null;
  definitionDeleted?: boolean;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
  onSelectRun: (runId: string) => void;
  onResume: (nodeId: string) => void;
  onReplay: (nodeId: string, overrides?: Record<string, unknown>) => void;
  onCancel: () => void;
  resumeBusy?: boolean;
  replayBusy?: boolean;
  cancelBusy?: boolean;
  actionError?: string | null;
  onApproveApproval?: (approvalId: string, note?: string) => void;
  onRejectApproval?: (approvalId: string, note?: string) => void;
  approvalPending?: 'approve' | 'reject' | null;
  approvalError?: string | null;
}

type InspectorView = 'dag' | 'kanban';

function prettyJson(json: string | null): string {
  if (!json || !json.trim()) return '—';
  try {
    return JSON.stringify(JSON.parse(json), null, 2);
  } catch {
    return json;
  }
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return '—';
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? iso : sharedFormatTimestamp(iso);
}

function hasBrief(brief: WorkflowFailureBrief | null | undefined): brief is WorkflowFailureBrief {
  return Boolean(brief) && Object.keys(brief as Record<string, unknown>).length > 0;
}

function gatePrompt(nodeRun: WorkflowNodeRun): string {
  const raw = nodeRun.inputsSnapshotJson;
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        for (const key of ['prompt', 'question', 'message', 'description']) {
          const value = record[key];
          if (typeof value === 'string' && value.trim()) return value.trim();
        }
      }
    } catch {
      // Fall through to the node id when the snapshot is not JSON.
    }
  }
  return nodeRun.nodeId;
}

function DataBlock({ label, value, testId, destructive = false }: {
  label: string;
  value: string;
  testId: string;
  destructive?: boolean;
}) {
  return (
    <div className="flex min-w-0 max-w-full flex-col gap-1">
      <span className="text-[11px] leading-4 font-semibold tracking-wide text-muted-foreground uppercase">
        {label}
      </span>
      <pre
        className={
          destructive
            ? 'm-0 max-h-40 overflow-auto rounded-sm border border-destructive/40 bg-destructive/5 p-2 font-mono text-xs leading-[18px] whitespace-pre-wrap break-all text-destructive'
            : 'm-0 max-h-40 overflow-auto rounded-sm border border-border bg-muted/30 p-2 font-mono text-xs leading-[18px] whitespace-pre-wrap break-all text-muted-foreground'
        }
        data-testid={testId}
      >
        {value}
      </pre>
    </div>
  );
}

/** One-page recovery brief: the failure, its last artifacts and the resume action. */
export function RecoveryBrief({ detail, onResume, busy }: {
  detail: WorkflowRunDetail;
  onResume: (nodeId: string) => void;
  busy?: boolean;
}) {
  const brief = detail.failureBrief;
  if (!hasBrief(brief)) return null;
  const lastArtifacts = (brief.lastArtifactIds ?? [])
    .map((id) => detail.artifacts.find((artifact) => artifact.id === id))
    .filter((artifact): artifact is NonNullable<typeof artifact> => Boolean(artifact));

  return (
    <section
      className="flex flex-col gap-3 rounded-lg border border-destructive/50 bg-destructive/5 p-4"
      aria-label="Failure recovery brief"
      data-testid="recovery-brief"
    >
      <header className="flex flex-wrap items-center gap-2">
        <AlertTriangle aria-hidden="true" className="size-4 text-destructive" />
        <h3 className="text-sm font-semibold text-destructive">Run failed</h3>
        {brief.errorCode && <span className="font-mono text-xs text-destructive">{brief.errorCode}</span>}
        {brief.failedNodeId && (
          <span className="text-xs text-muted-foreground">
            at node <span className="font-mono">{brief.failedNodeId}</span>
          </span>
        )}
      </header>
      {brief.errorSummary && (
        <p className="m-0 text-sm leading-[22px] break-words text-foreground">{brief.errorSummary}</p>
      )}
      {(brief.suggestedActions ?? []).length > 0 && (
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-xs leading-[18px] text-muted-foreground">
          {(brief.suggestedActions ?? []).map((action) => (
            <li key={action}>{action}</li>
          ))}
        </ul>
      )}
      {lastArtifacts.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {lastArtifacts.map((artifact) => (
            <ArtifactPreview key={artifact.id} artifact={artifact} />
          ))}
        </div>
      )}
      {brief.failedNodeId && (
        <div>
          <Button
            type="button"
            size="sm"
            busy={busy}
            onClick={() => onResume(brief.failedNodeId as string)}
          >
            <RotateCcw aria-hidden="true" />
            Resume failed node
          </Button>
        </div>
      )}
    </section>
  );
}

function NodeInspector({
  nodeRun,
  artifacts,
  onResume,
  onReplay,
  resumeBusy,
  replayBusy,
  onApproveApproval,
  onRejectApproval,
  approvalPending = null,
  approvalError = null,
}: {
  nodeRun: WorkflowNodeRun;
  artifacts: WorkflowRunDetail['artifacts'];
  onResume: (nodeId: string) => void;
  onReplay: (nodeId: string, overrides?: Record<string, unknown>) => void;
  resumeBusy?: boolean;
  replayBusy?: boolean;
  onApproveApproval?: (approvalId: string, note?: string) => void;
  onRejectApproval?: (approvalId: string, note?: string) => void;
  approvalPending?: 'approve' | 'reject' | null;
  approvalError?: string | null;
}) {
  const [overridesText, setOverridesText] = useState('');
  const [overridesError, setOverridesError] = useState<string | null>(null);
  const [decisionNote, setDecisionNote] = useState('');
  const approvalBusy = approvalPending !== null;
  const resumable = nodeRun.status === 'FAILED' || nodeRun.status === 'WAITING_DECISION';
  const nodeArtifacts = artifacts.filter((artifact) => artifact.nodeRunId === nodeRun.id);

  const handleReplay = () => {
    const text = overridesText.trim();
    if (!text) {
      setOverridesError(null);
      onReplay(nodeRun.nodeId);
      return;
    }
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setOverridesError('Input overrides must be a JSON object.');
        return;
      }
      setOverridesError(null);
      onReplay(nodeRun.nodeId, parsed as Record<string, unknown>);
    } catch {
      setOverridesError('Input overrides are not valid JSON.');
    }
  };

  return (
    <div className="flex min-w-0 max-w-full flex-col gap-3" data-testid="node-inspector">
      <header className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-foreground">{nodeRun.nodeId}</h3>
        <span className="font-mono text-xs text-muted-foreground">{nodeRun.kind}</span>
        <StatusBadge status={nodeRun.status} />
        <span className="text-xs text-muted-foreground">Attempt {nodeRun.attempt}</span>
        <span className="text-xs text-muted-foreground">{formatDuration(nodeRun.durationMs)}</span>
      </header>

      {nodeRun.status === 'WAITING_DECISION' && (
        <div
          className="flex min-w-0 flex-col gap-2 rounded-md border border-warning/40 bg-warning/5 p-2"
          data-testid="gate-approval"
        >
          {nodeRun.approvalId ? (
            <>
              <span className="text-[11px] leading-4 font-semibold tracking-wide text-muted-foreground uppercase">
                Gate decision
              </span>
              <Input
                aria-label="Decision note"
                placeholder="Optional decision note"
                value={decisionNote}
                disabled={approvalBusy}
                onChange={(event) => setDecisionNote(event.target.value)}
              />
              {approvalError && (
                <p role="alert" className="m-0 text-xs text-destructive">{approvalError}</p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  busy={approvalPending === 'approve'}
                  disabled={approvalBusy}
                  onClick={() => onApproveApproval?.(
                    nodeRun.approvalId as string,
                    decisionNote.trim() || undefined,
                  )}
                >
                  {approvalPending === 'approve' ? 'Approving…' : 'Approve'}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  busy={approvalPending === 'reject'}
                  disabled={approvalBusy}
                  onClick={() => onRejectApproval?.(
                    nodeRun.approvalId as string,
                    decisionNote.trim() || undefined,
                  )}
                >
                  {approvalPending === 'reject' ? 'Rejecting…' : 'Reject'}
                </Button>
              </div>
              <Link
                to="/"
                className="w-fit rounded-sm text-xs text-primary underline-offset-3 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                Open in Decision Queue
              </Link>
            </>
          ) : (
            <>
              <span className="text-xs leading-[18px] text-muted-foreground">
                This gate is waiting for a decision, but its approval is loaded separately.
              </span>
              <Link
                to="/"
                className="w-fit rounded-sm text-xs text-primary underline-offset-3 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                Open in Decision Queue
              </Link>
            </>
          )}
        </div>
      )}

      {resumable && (
        <div>
          <Button type="button" size="sm" busy={resumeBusy} onClick={() => onResume(nodeRun.nodeId)}>
            <RotateCcw aria-hidden="true" />
            Resume here
          </Button>
        </div>
      )}

      <DataBlock label="Inputs snapshot" value={prettyJson(nodeRun.inputsSnapshotJson)} testId="node-inputs" />
      <DataBlock label="Output" value={prettyJson(nodeRun.outputJson)} testId="node-output" />
      {nodeRun.errorSummary && (
        <DataBlock
          label={`Error${nodeRun.errorCode ? ` · ${nodeRun.errorCode}` : ''}`}
          value={nodeRun.errorSummary}
          testId="node-error"
          destructive
        />
      )}

      {nodeArtifacts.length > 0 && (
        <div className="flex flex-col gap-2">
          <span className="text-[11px] leading-4 font-semibold tracking-wide text-muted-foreground uppercase">
            Artifacts
          </span>
          <div className="grid gap-2">
            {nodeArtifacts.map((artifact) => (
              <ArtifactPreview key={artifact.id} artifact={artifact} />
            ))}
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-muted/20 p-2">
        <span className="text-[11px] leading-4 font-semibold tracking-wide text-muted-foreground uppercase">
          Replay / fork from this stage
        </span>
        <label htmlFor={`replay-overrides-${nodeRun.id}`} className="text-xs text-muted-foreground">
          Optional JSON input overrides for the forked run
        </label>
        <Textarea
          id={`replay-overrides-${nodeRun.id}`}
          value={overridesText}
          rows={3}
          spellCheck={false}
          placeholder='{"customer": "Acme"}'
          className="min-w-0 w-full font-mono text-xs"
          aria-invalid={overridesError ? true : undefined}
          onChange={(event) => setOverridesText(event.target.value)}
        />
        {overridesError && <span role="alert" className="text-xs text-destructive">{overridesError}</span>}
        <div>
          <Button type="button" variant="outline" size="sm" busy={replayBusy} onClick={handleReplay}>
            <GitBranch aria-hidden="true" />
            Replay / fork from stage
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * The run observability surface: lineage header, one-page recovery brief,
 * DAG/Kanban toggle, the selected-node inspector, the audit timeline and the
 * artifact gallery.
 */
export function WorkflowRunInspector({
  detail,
  definition,
  definitionDeleted = false,
  selectedNodeId,
  onSelectNode,
  onSelectRun,
  onResume,
  onReplay,
  onCancel,
  resumeBusy = false,
  replayBusy = false,
  cancelBusy = false,
  actionError = null,
  onApproveApproval,
  onRejectApproval,
  approvalPending = null,
  approvalError = null,
}: WorkflowRunInspectorProps) {
  const [view, setView] = useState<InspectorView>('dag');
  const [decisionNote, setDecisionNote] = useState('');
  const { run } = detail;
  const latest = useMemo(() => latestNodeRuns(detail.nodeRuns), [detail.nodeRuns]);
  const selectedNodeRun = selectedNodeId ? latest.get(selectedNodeId) : undefined;
  const pendingGateNode = run.status === 'WAITING_DECISION'
    ? Array.from(latest.values()).find((nodeRun) => (
      nodeRun.status === 'WAITING_DECISION' && nodeRun.kind.toUpperCase() === 'GATE'
    ))
    : undefined;
  const approvalBusy = approvalPending !== null;
  const cancellable = run.status === 'RUNNING' || run.status === 'WAITING_DECISION';

  return (
    <div className="flex w-full min-w-0 max-w-full flex-col gap-4 overflow-x-hidden" data-testid="workflow-run-inspector">
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base leading-6 font-semibold text-foreground">{run.title}</h2>
          <span className="font-mono text-xs text-muted-foreground">
            {run.definitionSlug}@{run.definitionVersion}
          </span>
          {definitionDeleted && (
            <span
              data-testid="definition-deleted"
              className="text-[11px] text-muted-foreground"
            >
              Definition deleted
            </span>
          )}
          <StatusBadge status={run.status} />
          {cancellable && (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="ml-auto"
              busy={cancelBusy}
              onClick={onCancel}
            >
              <Square aria-hidden="true" />
              Cancel run
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>Started {formatTimestamp(run.createdAt)}</span>
          <span>Triggered by {run.triggeredBy}</span>
          {run.resumedFromNodeId && (
            <span>
              Resumed from <span className="font-mono">{run.resumedFromNodeId}</span>
            </span>
          )}
          {run.parentRunId && (
            <button
              type="button"
              onClick={() => onSelectRun(run.parentRunId as string)}
              className="inline-flex items-center gap-1 rounded-sm text-primary underline-offset-3 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              data-testid="run-lineage"
            >
              <GitBranch aria-hidden="true" className="size-3.5" />
              Forked from {run.parentRunId}
            </button>
          )}
        </div>
      </header>

      {pendingGateNode && (
        <section
          className="flex min-w-0 flex-col gap-3 rounded-lg border border-warning/50 bg-warning/5 p-4"
          aria-label="Pending decision"
          data-testid="pending-decision-banner"
        >
          <header className="flex flex-wrap items-center gap-2">
            <AlertTriangle aria-hidden="true" className="size-4 text-warning" />
            <h3 className="text-sm font-semibold text-foreground">Pending Decision</h3>
            <span className="font-mono text-xs text-muted-foreground">{pendingGateNode.nodeId}</span>
          </header>
          <p
            className="m-0 text-sm leading-[22px] break-words text-foreground"
            data-testid="pending-decision-prompt"
          >
            {gatePrompt(pendingGateNode)}
          </p>
          {pendingGateNode.approvalId ? (
            <>
              <Input
                aria-label="Decision note"
                placeholder="Optional decision note"
                value={decisionNote}
                disabled={approvalBusy}
                onChange={(event) => setDecisionNote(event.target.value)}
              />
              {approvalError && (
                <p role="alert" className="m-0 text-xs text-destructive">{approvalError}</p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  busy={approvalPending === 'approve'}
                  disabled={approvalBusy}
                  onClick={() => onApproveApproval?.(
                    pendingGateNode.approvalId as string,
                    decisionNote.trim() || undefined,
                  )}
                >
                  {approvalPending === 'approve' ? 'Approving…' : 'Approve'}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  busy={approvalPending === 'reject'}
                  disabled={approvalBusy}
                  onClick={() => onRejectApproval?.(
                    pendingGateNode.approvalId as string,
                    decisionNote.trim() || undefined,
                  )}
                >
                  {approvalPending === 'reject' ? 'Rejecting…' : 'Reject'}
                </Button>
              </div>
              <Link
                to="/"
                className="w-fit rounded-sm text-xs text-primary underline-offset-3 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                Open in Decision Queue
              </Link>
            </>
          ) : (
            <>
              <span className="text-xs leading-[18px] text-muted-foreground">
                This gate is waiting for a decision, but its approval is loaded separately.
              </span>
              <Link
                to="/"
                className="w-fit rounded-sm text-xs text-primary underline-offset-3 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                Open in Decision Queue
              </Link>
            </>
          )}
        </section>
      )}

      <RecoveryBrief detail={detail} onResume={onResume} busy={resumeBusy} />

      {actionError && (
        <p role="alert" className="m-0 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
          {actionError}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Run view" className="inline-flex gap-1 rounded-sm border border-border p-0.5">
          <Button
            type="button"
            size="sm"
            variant={view === 'dag' ? 'secondary' : 'ghost'}
            aria-pressed={view === 'dag'}
            onClick={() => setView('dag')}
          >
            DAG Graph
          </Button>
          <Button
            type="button"
            size="sm"
            variant={view === 'kanban' ? 'secondary' : 'ghost'}
            aria-pressed={view === 'kanban'}
            onClick={() => setView('kanban')}
          >
            Dynamic Kanban
          </Button>
        </div>
        {selectedNodeId && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onSelectNode(null)}>
            Clear selection
          </Button>
        )}
      </div>

      {view === 'dag' ? (
        <WorkflowDagGraph
          definitionYaml={definition?.definitionYaml ?? null}
          nodeRuns={detail.nodeRuns}
          selectedNodeId={selectedNodeId}
          onSelectNode={onSelectNode}
        />
      ) : (
        <WorkflowKanbanView
          definitionYaml={definition?.definitionYaml ?? null}
          nodeRuns={detail.nodeRuns}
          selectedNodeId={selectedNodeId}
          onSelectNode={onSelectNode}
        />
      )}

      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section className="flex min-w-0 max-w-full flex-col gap-2 overflow-hidden rounded-lg border border-border bg-card p-3" aria-label="Selected node">
          <h3 className="text-xs leading-[18px] font-semibold tracking-wide text-muted-foreground uppercase">
            Node inspector
          </h3>
          {selectedNodeRun ? (
            <NodeInspector
              key={selectedNodeRun.id}
              nodeRun={selectedNodeRun}
              artifacts={detail.artifacts}
              onResume={onResume}
              onReplay={onReplay}
              resumeBusy={resumeBusy}
              replayBusy={replayBusy}
              onApproveApproval={onApproveApproval}
              onRejectApproval={onRejectApproval}
              approvalPending={approvalPending}
              approvalError={approvalError}
            />
          ) : (
            <p className="m-0 py-6 text-center text-sm text-muted-foreground">
              {selectedNodeId
                ? `Node ${selectedNodeId} has not run yet — pick another node.`
                : 'Select a node in the graph or the board to inspect its inputs, output and artifacts.'}
            </p>
          )}
        </section>

        <section className="flex min-w-0 max-w-full flex-col gap-2 overflow-hidden rounded-lg border border-border bg-card p-3" aria-label="Audit timeline">
          <h3 className="text-xs leading-[18px] font-semibold tracking-wide text-muted-foreground uppercase">
            Audit events
          </h3>
          {detail.events.length === 0 && (
            <p className="m-0 text-sm text-muted-foreground">No events recorded yet.</p>
          )}
          <ol className="m-0 flex list-none flex-col gap-2 p-0" data-testid="workflow-event-timeline">
            {detail.events.map((event) => (
              <li
                key={event.id}
                className="flex flex-col gap-1 border-l-2 border-border pl-2"
                data-testid={`workflow-event-${event.id}`}
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-foreground">{event.eventType}</span>
                  <span className="text-[11px] text-muted-foreground">by {event.actor}</span>
                  {event.nodeRunId && (
                    <span className="font-mono text-[11px] text-muted-foreground">{event.nodeRunId}</span>
                  )}
                </span>
                <span className="text-[11px] text-muted-foreground">{formatTimestamp(event.createdAt)}</span>
                {event.payloadJson && (
                  <details>
                    <summary className="cursor-pointer text-[11px] text-muted-foreground">Payload</summary>
                    <pre className="m-0 mt-1 max-h-40 overflow-auto rounded-sm border border-border bg-muted/30 p-2 font-mono text-[11px] leading-4 whitespace-pre-wrap break-all text-muted-foreground">
                      {prettyJson(event.payloadJson)}
                    </pre>
                  </details>
                )}
              </li>
            ))}
          </ol>
        </section>
      </div>

      <section className="flex flex-col gap-2" aria-label="Artifact gallery">
        <h3 className="text-xs leading-[18px] font-semibold tracking-wide text-muted-foreground uppercase">
          Artifacts ({detail.artifacts.length})
        </h3>
        {detail.artifacts.length === 0 ? (
          <p className="m-0 rounded-lg border border-border bg-muted/20 px-4 py-6 text-center text-sm text-muted-foreground">
            This run has not produced artifacts yet.
          </p>
        ) : (
          <div className="grid min-w-0 gap-3 md:grid-cols-2 xl:grid-cols-3" data-testid="artifact-gallery">
            {detail.artifacts.map((artifact) => (
              <ArtifactPreview key={artifact.id} artifact={artifact} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export default WorkflowRunInspector;
