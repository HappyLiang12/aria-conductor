import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2, Circle, LoaderCircle, SkipForward, Workflow, XCircle,
} from 'lucide-react';
import { listWorkflows, cancelWorkflow, retryWorkflow, deleteWorkflow, mergeWorkflows, executeYaml, resubmitApproval } from '../api/workflows';
import { listRuns } from '../api/runs';
import { listAgents } from '../api/agents';
import { apiErrorMessage } from '../api/operatorSession';
import { presentError } from '../api/errorPresentation';
import ErrorNotice from '../components/ErrorNotice';
import { formatTimestamp } from '../utils/formatTime';
import { useWebSocketContext } from '../components/Layout';
import TemplatesPanel from '../components/TemplatesPanel';
import { ConfirmDialog } from '../components/ConfirmDialog';
import PageHeader from '../components/layout/PageHeader';
import PageFrame from '../components/layout/PageFrame';
import EmptyState from '../components/layout/EmptyState';
import { Badge } from '../components/ui/badge';
import { Button, buttonVariants } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { ChoiceControl } from '../components/ui/choice-control';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../components/ui/dialog';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { Textarea } from '../components/ui/textarea';
import type { WorkflowChain, WorkflowStepInfo, WorkflowStatus, WorkflowStepStatus } from '../types';

// Tone classes rather than fixed colours: the status chip and the completed-step
// bar read the same tokens in both themes. The chip renders the tone as a dot so
// the token colour never competes with the Badge variant's own text/border.
const statusDot = (s: WorkflowStatus): string => {
  switch (s) {
    case 'COMPLETED': return 'bg-success';
    case 'RUNNING': return 'bg-warning';
    case 'WAITING_APPROVAL': return 'bg-warning';
    case 'FAILED': return 'bg-destructive';
    default: return 'bg-muted-foreground';
  }
};

// C3.3/C20: status is raised by a 16px Lucide mark and its text label, never by
// an emoji glyph. The icon is decorative — the adjacent status word carries the
// meaning for assistive technology.
function StepStatusIcon({ status }: { status: WorkflowStepStatus }) {
  const shared = 'size-4 shrink-0';
  switch (status) {
    case 'COMPLETED': return <CheckCircle2 aria-hidden="true" className={`${shared} text-success`} />;
    case 'RUNNING': return <LoaderCircle aria-hidden="true" className={`${shared} text-warning`} />;
    case 'FAILED': return <XCircle aria-hidden="true" className={`${shared} text-destructive`} />;
    case 'SKIPPED': return <SkipForward aria-hidden="true" className={`${shared} text-muted-foreground`} />;
    default: return <Circle aria-hidden="true" className={`${shared} text-muted-foreground`} />;
  }
}

// Run statuses that mean the step's run will never advance again. A step still
// labelled RUNNING whose run reached one of these is stale — display the run's
// terminal status instead.
const TERMINAL_RUN_STATUSES = new Set(['COMPLETED', 'FAILED', 'CANCELLED', 'ABORTED']);

function displayedStepStatus(step: WorkflowStepInfo, runStatusById: Map<string, string>): WorkflowStepStatus {
  if (step.status === 'RUNNING' && step.runId) {
    const runStatus = runStatusById.get(step.runId);
    if (runStatus && TERMINAL_RUN_STATUSES.has(runStatus)) return runStatus as WorkflowStepStatus;
  }
  return step.status;
}

function StepCard({ step, agentName }: { step: WorkflowStepInfo; agentName: string }) {
  const [expanded, setExpanded] = useState(false);
  const interactive = Boolean(step.outputPreview);
  const shellClass = `w-full rounded-md border px-3.5 py-2.5 text-left ${
    step.status === 'RUNNING'
      ? 'border-warning/40 bg-warning-surface'
      : 'border-border bg-muted/30'
  } ${interactive ? 'cursor-pointer focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background' : ''}`;

  const content = (
    <>
      <div className="mb-1 flex items-center gap-2">
        <StepStatusIcon status={step.status} />
        <span className="min-w-0 flex-1 truncate text-sm leading-[22px] font-semibold text-foreground">
          Step {step.index + 1}: {agentName}
        </span>
        <span className="text-xs leading-[18px] text-muted-foreground">{step.status}</span>
      </div>
      <div className="truncate text-xs leading-[18px] text-muted-foreground">
        {step.promptTemplate}
      </div>
      {expanded && step.outputPreview && (
        <div className="mt-2 max-h-[300px] overflow-auto rounded-sm border border-border bg-background p-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground">
          {step.outputPreview}
        </div>
      )}
    </>
  );

  if (!interactive) {
    return <div className={shellClass}>{content}</div>;
  }

  // C20: expandable evidence is a real control — keyboard-reachable and not a
  // clickable div pretending to be a button.
  return (
    <button
      type="button"
      className={shellClass}
      aria-expanded={expanded}
      onClick={() => setExpanded((open) => !open)}
    >
      {content}
    </button>
  );
}

function WorkflowCard({ wf, agentMap, runStatusById, isSelected, onToggleSelect, onCancel, onRetry, onResubmit, onDelete }: {
  wf: WorkflowChain;
  agentMap: Map<string, string>;
  runStatusById: Map<string, string>;
  isSelected: boolean;
  onToggleSelect: (id: string) => void;
  onCancel: (id: string) => void;
  onRetry: (id: string, stepIndex: number) => void;
  onResubmit: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const completedSteps = wf.steps.filter(s => displayedStepStatus(s, runStatusById) === 'COMPLETED').length;
  const progress = wf.totalSteps > 0 ? (completedSteps / wf.totalSteps) * 100 : 0;

  return (
    <Card
      className={`mb-4 gap-3 ${
        isSelected ? 'ring-2 ring-primary' : ''
      }`}
    >
      {/* Header: the name stays a bare <span> (E2E selects the card by its exact text). */}
      <div className="flex flex-wrap items-center gap-2.5 px-(--card-spacing)">
        {/* C04: the native 16px box stays a box; the label row is the target. */}
        <label className="inline-flex min-h-11 cursor-pointer items-center pr-1" title="Select for merge">
          <ChoiceControl
            type="checkbox"
            checked={isSelected}
            onChange={() => onToggleSelect(wf.id)}
            aria-label={`Select ${wf.name} for merge`}
          />
        </label>
        <Badge
          variant="outline"
          className="gap-1.5 px-2 py-0.5 text-xs font-medium"
        >
          <span className={`size-1.5 rounded-full ${statusDot(wf.status)}`} aria-hidden="true" />
          {wf.status}
        </Badge>
        <span className="min-w-0 flex-1 truncate text-sm leading-[22px] font-semibold text-card-foreground">{wf.name}</span>
        <span className="text-xs leading-[18px] text-muted-foreground tabular-nums">
          {completedSteps}/{wf.totalSteps} steps
        </span>
      </div>

      {/* Progress bar — a real producer (completed/total steps) backs the value. */}
      <div
        className="mx-(--card-spacing) h-1 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label={`${completedSteps} of ${wf.totalSteps} steps completed`}
        aria-valuemin={0}
        aria-valuemax={wf.totalSteps}
        aria-valuenow={completedSteps}
      >
        <div
          className={`h-full rounded-full transition-[width] duration-500 ${
            wf.status === 'FAILED' ? 'bg-destructive' : 'bg-success'
          }`}
          style={{ width: `${progress}%` }}
        />
      </div>

      {/* Steps */}
      <div className="flex flex-col gap-2 px-(--card-spacing)">
        {wf.steps.map(step => (
          <StepCard
            key={step.index}
            step={{ ...step, status: displayedStepStatus(step, runStatusById) }}
            agentName={agentMap.get(step.agentId) || 'Agent unavailable'}
          />
        ))}
      </div>

      {/* Footer */}
      <div className="flex flex-wrap gap-4 px-(--card-spacing) text-xs leading-[18px] text-muted-foreground">
        <span>Created: {formatTimestamp(wf.createdAt)}</span>
        {wf.completedAt && <span>Completed: {formatTimestamp(wf.completedAt)}</span>}
        {wf.completedAt && (
          <span className="tabular-nums">
            Duration: {Math.round((new Date(wf.completedAt).getTime() - new Date(wf.createdAt).getTime()) / 1000)}s
          </span>
        )}
      </div>

      {/* Action buttons */}
      <div className="flex flex-wrap gap-2 px-(--card-spacing)">
        {['RUNNING', 'PENDING', 'WAITING_APPROVAL'].includes(wf.status) && (
          <Button variant="destructive" size="sm" onClick={() => onCancel(wf.id)}>
            Cancel
          </Button>
        )}
        {wf.status === 'WAITING_APPROVAL' && (
          <Button variant="outline" size="sm" className="text-warning" onClick={() => onResubmit(wf.id)}>
            Resubmit approval
          </Button>
        )}
        {wf.status === 'FAILED' && (
          <Button size="sm" onClick={() => onRetry(wf.id, wf.currentStepIndex)}>
            Retry Step {wf.currentStepIndex}
          </Button>
        )}
        {wf.status !== 'RUNNING' && (
          <Button variant="outline" size="sm" onClick={() => onDelete(wf.id)}>
            Delete
          </Button>
        )}
      </div>
    </Card>
  );
}

export function WorkflowsPage() {
  const queryClient = useQueryClient();
  const { lastMessage } = useWebSocketContext();
  const [activeTab, setActiveTab] = useState<'chains' | 'templates'>('chains');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // M2: replace native window.prompt() with accessible modal dialogs.
  const [mergeModalOpen, setMergeModalOpen] = useState(false);
  const [yamlModalOpen, setYamlModalOpen] = useState(false);
  const [mergeName, setMergeName] = useState('');
  const [yamlContent, setYamlContent] = useState('');
  // Workflow awaiting delete confirmation. Deletion is irreversible, so the
  // card's Delete control only opens the shared dialog (Task 10).
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // Delete failure notice — the page has no toast, so a rejected delete reuses
  // the same inline error banner the load error above renders (no second toast).
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const { data: workflows, isLoading, error } = useQuery({
    queryKey: ['workflows'],
    queryFn: listWorkflows,
    refetchInterval: activeTab === 'chains' ? 5000 : false,
    enabled: activeTab === 'chains',
  });

  const { data: agents } = useQuery({
    queryKey: ['agents'],
    queryFn: listAgents,
  });

  // Run statuses by id — used to derive the display status of steps whose
  // own status went stale (still RUNNING after the run finished).
  const { data: runs } = useQuery({
    queryKey: ['runs'],
    queryFn: listRuns,
    enabled: activeTab === 'chains',
  });

  // Mutations
  const cancelMutation = useMutation({
    mutationFn: (id: string) => cancelWorkflow(id),
    onSuccess: () => {
      setDeleteError(null);
      queryClient.invalidateQueries({ queryKey: ['workflows'] });
    },
    onError: (err: unknown) => setDeleteError(apiErrorMessage(err, 'Cancel failed.')),
  });

  const retryMutation = useMutation({
    mutationFn: ({ id, stepIndex }: { id: string; stepIndex: number }) => retryWorkflow(id, stepIndex),
    onSuccess: () => {
      setDeleteError(null);
      queryClient.invalidateQueries({ queryKey: ['workflows'] });
    },
    onError: (err: unknown) => setDeleteError(apiErrorMessage(err, 'Retry step failed.')),
  });

  const resubmitMutation = useMutation({
    mutationFn: (id: string) => resubmitApproval(id),
    onSuccess: () => {
      setDeleteError(null);
      queryClient.invalidateQueries({ queryKey: ['workflows'] });
    },
    onError: (err: unknown) => setDeleteError(apiErrorMessage(err, 'Resubmit failed.')),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteWorkflow(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['workflows'] });
      // Task 10: the confirmed delete is done — drop the pending confirmation
      // and any failure notice left by an earlier attempt.
      setDeletingId(null);
      setDeleteError(null);
    },
    // The confirmed action is over (it failed) — never leave the confirmation
    // stuck open, and never let a rejected delete pass silently: the failure is
    // rendered in this page's existing inline error banner.
    onError: (err: unknown) => {
      setDeletingId(null);
      setDeleteError(apiErrorMessage(err, (err as Error)?.message ?? 'Operation failed.'));
    },
  });

  const mergeMutation = useMutation({
    mutationFn: ({ sourceIds, name }: { sourceIds: string[]; name: string }) => mergeWorkflows(sourceIds, name),
    onSuccess: () => {
      setDeleteError(null);
      queryClient.invalidateQueries({ queryKey: ['workflows'] });
      setSelectedIds([]);
    },
    onError: (err: unknown) => setDeleteError(apiErrorMessage(err, 'Merge failed.')),
  });

  const executeYamlMutation = useMutation({
    mutationFn: (yamlContent: string) => executeYaml(yamlContent),
    onSuccess: () => {
      setDeleteError(null);
      queryClient.invalidateQueries({ queryKey: ['workflows'] });
    },
    onError: (err: unknown) => setDeleteError(apiErrorMessage(err, 'YAML execution failed.')),
  });

  // Real-time invalidation on workflow.* or run.* WS events
  useEffect(() => {
    if (!lastMessage) return;
    const t = lastMessage.type;
    if (t.startsWith('workflow.') || t.startsWith('run.')) {
      queryClient.invalidateQueries({ queryKey: ['workflows'] });
    }
  }, [lastMessage, queryClient]);

  // Build agent ID → name map
  const agentMap = new Map<string, string>();
  agents?.forEach(a => agentMap.set(a.id, a.name));

  // Build run ID → status map for stale-step derivation
  const runStatusById = new Map<string, string>();
  runs?.forEach(r => runStatusById.set(r.id, r.status));

  // Sort: running first, then by createdAt desc
  const sorted = [...(workflows || [])].sort((a, b) => {
    if (a.status === 'RUNNING' && b.status !== 'RUNNING') return -1;
    if (b.status === 'RUNNING' && a.status !== 'RUNNING') return 1;
    return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
  });

  const runningCount = workflows?.filter(w => w.status === 'RUNNING').length || 0;
  const completedCount = workflows?.filter(w => w.status === 'COMPLETED').length || 0;

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  return (
    <PageFrame className="space-y-3">
      <PageHeader
        title="Workflows"
        description="Multi-step chains that move work across the crew."
        actions={activeTab === 'chains' ? (
          <>
            {runningCount > 0 && (
              <Badge variant="outline" className="gap-1.5 tabular-nums">
                <span className="size-1.5 rounded-full bg-warning" aria-hidden="true" />
                {runningCount} running
              </Badge>
            )}
            {completedCount > 0 ? (
              <Badge variant="outline" className="gap-1.5 tabular-nums">
                <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                {completedCount} chain{completedCount === 1 ? '' : 's'} completed
              </Badge>
            ) : (
              <span className="text-xs text-muted-foreground tabular-nums">0 chains completed</span>
            )}
            {selectedIds.length >= 2 && (
              <Button size="sm" onClick={() => { setMergeName(''); setMergeModalOpen(true); }}>
                Merge {selectedIds.length} Workflows
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => { setYamlContent(''); setYamlModalOpen(true); }}>
              Execute YAML
            </Button>
          </>
        ) : undefined}
      />

      <Tabs
        value={activeTab}
        onValueChange={(next) => setActiveTab(String(next) as 'chains' | 'templates')}
      >
        <TabsList aria-label="Workflow view">
          <TabsTrigger value="chains">Chains</TabsTrigger>
          <TabsTrigger value="templates">Templates</TabsTrigger>
        </TabsList>

        <TabsContent value="templates">
          <TemplatesPanel onInstantiate={() => setActiveTab('chains')} />
        </TabsContent>

        <TabsContent value="chains" className="space-y-3">
          {isLoading && (
            <p role="status" className="text-sm leading-[22px] text-muted-foreground">
              Loading workflows...
            </p>
          )}
          {error && <ErrorNotice presented={presentError(error, 'Failed to load workflows.')} />}
          {deleteError && (
            <div role="alert" className="text-sm leading-[22px] text-destructive">{deleteError}</div>
          )}

          {!error && sorted.length === 0 && !isLoading && (
            <div className="flex min-h-[calc(100vh-240px)] items-center justify-center">
              <EmptyState
                className="w-full max-w-md"
                icon={Workflow}
                title="No workflow chains yet"
                description="Ask Aria to design a multi-step chain, or switch to Templates for a reusable definition."
                action={(
                  <Link to="/aria" className={buttonVariants()}>
                    Ask Aria to create a workflow
                  </Link>
                )}
              />
            </div>
          )}

          <div>
            {sorted.map(wf => (
              <WorkflowCard
                key={wf.id}
                wf={wf}
                agentMap={agentMap}
                runStatusById={runStatusById}
                isSelected={selectedIds.includes(wf.id)}
                onToggleSelect={toggleSelect}
                onCancel={(id) => cancelMutation.mutate(id)}
                onRetry={(id, stepIndex) => retryMutation.mutate({ id, stepIndex })}
                onResubmit={(id) => resubmitMutation.mutate(id)}
                onDelete={(id) => setDeletingId(id)}
              />
            ))}
          </div>
        </TabsContent>
      </Tabs>

      {/* Merge workflow dialog. Conditionally mounted, so a closed dialog is
          absent from the DOM — no hidden autoFocus/Tab targets. The shared
          Dialog owns focus trap, Escape and opener restore; the legacy
          `.modal`/title id are retained because workflow E2E addresses them. */}
      {mergeModalOpen && (
        <Dialog open onOpenChange={(next) => { if (!next) setMergeModalOpen(false); }}>
          <DialogContent
            className="modal open z-50! max-h-[85vh]! [translate:none]! gap-4 overflow-auto! rounded-[10px]! border-border! bg-card! bg-none! p-4 shadow-lg!"
            aria-modal="true"
            aria-labelledby="merge-modal-title"
            style={{ width: 'min(480px, 94vw)', height: 'auto', maxWidth: 'calc(100vw - 2rem)' }}
          >
            <DialogTitle id="merge-modal-title" className="pr-10">
              Merge {selectedIds.length} workflows
            </DialogTitle>
            <DialogDescription>
              The merged chain keeps the selected steps in this page&apos;s order.
            </DialogDescription>
            <Field id="merge-name" label="Name for merged workflow">
              {(control) => (
                <Input
                  {...control}
                  value={mergeName}
                  onChange={(e) => setMergeName(e.target.value)}
                  placeholder="e.g. Combined onboarding flow"
                />
              )}
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setMergeModalOpen(false)}>Cancel</Button>
              <Button
                size="sm"
                disabled={!mergeName.trim()}
                onClick={() => { mergeMutation.mutate({ sourceIds: selectedIds, name: mergeName.trim() }); setMergeModalOpen(false); }}
              >
                Confirm
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Execute YAML dialog (same conditional-mount and hook contract). */}
      {yamlModalOpen && (
        <Dialog open onOpenChange={(next) => { if (!next) setYamlModalOpen(false); }}>
          <DialogContent
            className="modal open z-50! max-h-[85vh]! [translate:none]! gap-4 overflow-auto! rounded-[10px]! border-border! bg-card! bg-none! p-4 shadow-lg!"
            aria-modal="true"
            aria-labelledby="yaml-modal-title"
            style={{ width: 'min(560px, 94vw)', height: 'auto', maxWidth: 'calc(100vw - 2rem)' }}
          >
            <DialogTitle id="yaml-modal-title" className="pr-10">
              Execute YAML workflow
            </DialogTitle>
            <DialogDescription>
              The server parses and validates this YAML before starting the chain.
            </DialogDescription>
            <Field id="yaml-template" label="YAML workflow template">
              {(control) => (
                <Textarea
                  {...control}
                  value={yamlContent}
                  onChange={(e) => setYamlContent(e.target.value)}
                  placeholder={'name: my-workflow\nsteps:\n  - agent: dev\n    promptTemplate: implement the feature'}
                  rows={10}
                  className="min-h-56 font-mono text-xs"
                />
              )}
            </Field>
            <div className="flex justify-end gap-2">
              <Button variant="outline" size="sm" onClick={() => setYamlModalOpen(false)}>Cancel</Button>
              <Button
                size="sm"
                disabled={!yamlContent.trim()}
                onClick={() => { executeYamlMutation.mutate(yamlContent); setYamlModalOpen(false); }}
              >
                Execute
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Shared destructive-action confirmation (Task 10): the card's Delete
          control only opens this dialog, and the delete fires from onConfirm. */}
      <ConfirmDialog
        open={deletingId !== null}
        title="Delete this workflow?"
        message={
          <>
            Delete <strong>{workflows?.find(w => w.id === deletingId)?.name}</strong>?
            Its chain history is removed and cannot be restored from here.
          </>
        }
        danger
        onConfirm={() => {
          if (!deletingId) return;
          const id = deletingId;
          // Closed immediately: onSuccess/onError re-clear (idempotent) so a
          // rejection can never strand the dialog open. The previous failure
          // notice is dropped so a retry never shows a stale error.
          setDeletingId(null);
          setDeleteError(null);
          deleteMutation.mutate(id);
        }}
        onCancel={() => setDeletingId(null)}
      />
    </PageFrame>
  );
}

export default WorkflowsPage;
