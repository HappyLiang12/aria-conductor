import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Workflow } from 'lucide-react';
import {
  archiveDefinition,
  cancelRun,
  createDefinition,
  deleteDefinition,
  getDefinition,
  getRunDetail,
  listDefinitions,
  listRuns,
  publishDefinition,
  replayFromStage,
  resumeNode,
  startRun,
  updateDefinition,
  validateYaml,
} from '../api/dynamicWorkflows';
import type {
  WorkflowCategory,
  WorkflowDefinition,
  WorkflowDefinitionStatus,
  WorkflowRunStatus,
} from '../api/dynamicWorkflows';
import { approveApproval, rejectApproval } from '../api/approvals';
import { listAgents } from '../api/agents';
import { queryKeys } from '../api/queryKeys';
import { queryPhase } from '../utils/queryState';
import { PageFrame } from '../components/layout/PageFrame';
import { PageHeader } from '../components/layout/PageHeader';
import { SectionCard } from '../components/layout/SectionCard';
import { EmptyState } from '../components/layout/EmptyState';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { WorkflowDefinitionCatalog } from '../components/workflows/WorkflowDefinitionCatalog';
import {
  WorkflowDefinitionEditor,
  type WorkflowDefinitionDraft,
} from '../components/workflows/WorkflowDefinitionEditor';
import { WorkflowRunList } from '../components/workflows/WorkflowRunList';
import { WorkflowRunInspector } from '../components/workflows/WorkflowRunInspector';
import { StartRunDialog } from '../components/workflows/StartRunDialog';

function errorMessage(error: unknown): string | null {
  if (!error) return null;
  const candidate = error as {
    response?: { data?: { message?: unknown; error?: unknown } };
    message?: unknown;
  };
  const bodyMessage = candidate.response?.data?.message;
  if (typeof bodyMessage === 'string' && bodyMessage.trim()) return bodyMessage;
  const bodyError = candidate.response?.data?.error;
  if (typeof bodyError === 'string' && bodyError.trim()) return bodyError;
  if (typeof candidate.message === 'string' && candidate.message.trim()) return candidate.message;
  return 'The request failed.';
}

function isNotFoundError(error: unknown): boolean {
  const candidate = error as
    | { response?: { status?: number }; status?: number }
    | undefined;
  return candidate?.response?.status === 404 || candidate?.status === 404;
}

/**
 * Dynamic Workflow Engine v2 surface: a filterable definition catalog with YAML
 * authoring, a run launcher generated from the inputs schema, and an
 * Argo/n8n-inspired run inspector (DAG or Kanban, node detail, recovery brief,
 * audit timeline and artifact gallery).
 */
export function WorkflowsPage() {
  const queryClient = useQueryClient();
  const [category, setCategory] = useState<WorkflowCategory | 'ALL'>('ALL');
  const [definitionStatus, setDefinitionStatus] = useState<WorkflowDefinitionStatus | 'ALL'>('ALL');
  const [runStatus, setRunStatus] = useState<WorkflowRunStatus | 'ALL'>('ALL');

  const [selectedRunId, setSelectedRunId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    const runId = new URLSearchParams(window.location.search).get('runId');
    return runId && runId.trim() ? runId.trim() : null;
  });
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingDefinition, setEditingDefinition] = useState<WorkflowDefinition | null>(null);
  const [runTarget, setRunTarget] = useState<WorkflowDefinition | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WorkflowDefinition | null>(null);

  const definitionsQuery = useQuery({
    queryKey: queryKeys.workflowDefinitions(category, definitionStatus),
    queryFn: () => listDefinitions(category, definitionStatus),
  });

  const agentsQuery = useQuery({
    queryKey: queryKeys.agents,
    queryFn: listAgents,
  });

  const runsQuery = useQuery({
    queryKey: queryKeys.workflowRuns(runStatus, ''),
    queryFn: () => listRuns(runStatus),
    refetchInterval: 10000,
  });

  const detailQuery = useQuery({
    queryKey: queryKeys.workflowRun(selectedRunId ?? 'none'),
    queryFn: () => getRunDetail(selectedRunId as string),
    enabled: selectedRunId !== null,
    refetchInterval: (query) => {
      const status = query.state.data?.run.status;
      return status === 'RUNNING' || status === 'WAITING_DECISION' ? 5000 : false;
    },
  });

  const runDefinitionId = detailQuery.data?.run.definitionId;
  const detailDefinitionQuery = useQuery({
    queryKey: ['workflow-definitions', 'detail', runDefinitionId ?? 'none'],
    queryFn: () => getDefinition(runDefinitionId as string),
    enabled: Boolean(runDefinitionId),
    retry: (failureCount, error) => !isNotFoundError(error) && failureCount < 1,
  });

  const invalidateDefinitions = () =>
    queryClient.invalidateQueries({ queryKey: ['workflow-definitions'] });
  const invalidateRuns = () =>
    queryClient.invalidateQueries({ queryKey: ['workflow-runs'] });

  const saveMutation = useMutation({
    mutationFn: async ({ draft, publish }: { draft: WorkflowDefinitionDraft; publish: boolean }) => {
      let saved = editingDefinition
        ? await updateDefinition(editingDefinition.id, {
          name: draft.name,
          description: draft.description,
          category: draft.category,
          yaml: draft.yaml,
        })
        : await createDefinition({
          slug: draft.slug,
          name: draft.name,
          description: draft.description,
          category: draft.category,
          yaml: draft.yaml,
          createdBy: 'USER',
        });
      if (publish) {
        saved = await publishDefinition(saved.id);
      }
      return saved;
    },
    onSuccess: () => {
      setEditorOpen(false);
      setEditingDefinition(null);
      invalidateDefinitions();
    },
  });

  const publishMutation = useMutation({
    mutationFn: (id: string) => publishDefinition(id),
    onSuccess: () => {
      invalidateDefinitions();
    },
  });

  const archiveMutation = useMutation({
    mutationFn: (id: string) => archiveDefinition(id),
    onSuccess: () => {
      setEditorOpen(false);
      setEditingDefinition(null);
      invalidateDefinitions();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (definition: WorkflowDefinition) =>
      deleteDefinition(definition.id, definition.status === 'ACTIVE'),
    onSuccess: () => {
      setDeleteTarget(null);
      invalidateDefinitions();
    },
    onError: () => {
      // Keep the confirmation open so the refusal is visible in context.
    },
  });

  const startMutation = useMutation({
    mutationFn: ({ definition, inputs, title }: {
      definition: WorkflowDefinition;
      inputs: Record<string, unknown>;
      title: string;
    }) => startRun({
      definitionId: definition.id,
      inputs,
      triggeredBy: 'USER',
      title: title || undefined,
    }),
    onSuccess: (run) => {
      setRunTarget(null);
      setSelectedRunId(run.id);
      setSelectedNodeId(null);
      invalidateRuns();
    },
  });

  const resumeMutation = useMutation({
    mutationFn: ({ runId, nodeId }: { runId: string; nodeId: string }) => resumeNode(runId, nodeId),
    onSuccess: () => {
      invalidateRuns();
      queryClient.invalidateQueries({ queryKey: queryKeys.workflowRun(selectedRunId ?? 'none') });
    },
  });

  const replayMutation = useMutation({
    mutationFn: ({ runId, nodeId, overrides }: {
      runId: string;
      nodeId: string;
      overrides?: Record<string, unknown>;
    }) => replayFromStage(runId, nodeId, overrides),
    onSuccess: (fork) => {
      setSelectedRunId(fork.id);
      setSelectedNodeId(null);
      invalidateRuns();
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (runId: string) => cancelRun(runId),
    onSuccess: () => {
      invalidateRuns();
      queryClient.invalidateQueries({ queryKey: queryKeys.workflowRun(selectedRunId ?? 'none') });
    },
  });

  const invalidateAfterDecision = () => {
    invalidateRuns();
    queryClient.invalidateQueries({ queryKey: queryKeys.workflowRun(selectedRunId ?? 'none') });
    queryClient.invalidateQueries({ queryKey: queryKeys.approvals });
    queryClient.invalidateQueries({ queryKey: queryKeys.summary });
  };

  const approveApprovalMutation = useMutation({
    mutationFn: ({ approvalId, note }: { approvalId: string; note?: string }) =>
      approveApproval(approvalId, note),
    onSuccess: invalidateAfterDecision,
  });

  const rejectApprovalMutation = useMutation({
    mutationFn: ({ approvalId, note }: { approvalId: string; note?: string }) =>
      rejectApproval(approvalId, note),
    onSuccess: invalidateAfterDecision,
  });

  const openNewEditor = () => {
    setEditingDefinition(null);
    setEditorOpen(true);
  };

  const openEditor = (definition: WorkflowDefinition) => {
    setEditingDefinition(definition);
    setEditorOpen(true);
  };

  const inspectorDefinition = detailDefinitionQuery.data
    ?? definitionsQuery.data?.find((definition) => definition.id === runDefinitionId)
    ?? null;
  const definitionDeleted = inspectorDefinition === null
    && isNotFoundError(detailDefinitionQuery.error);

  const detail = detailQuery.data ?? null;
  const actionError = errorMessage(resumeMutation.error)
    ?? errorMessage(replayMutation.error)
    ?? errorMessage(cancelMutation.error);
  const approvalError = errorMessage(approveApprovalMutation.error)
    ?? errorMessage(rejectApprovalMutation.error);
  const approvalPending = approveApprovalMutation.isPending
    ? 'approve'
    : rejectApprovalMutation.isPending
      ? 'reject'
      : null;
  const deleteError = errorMessage(deleteMutation.error);
  const catalogError = deleteError
    ?? errorMessage(publishMutation.error);

  return (
    <PageFrame className="overflow-x-clip">
      <PageHeader
        title="Workflows"
        description="Declarative, runnable workflows: build steps visually or edit YAML, launch a run, and recover it from a single page."
        actions={(
          <Button type="button" onClick={openNewEditor}>
            <Plus aria-hidden="true" />
            New workflow
          </Button>
        )}
      />

      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <SectionCard
          title="Template catalog"
          count={definitionsQuery.data?.length}
          meta="Filter by category and lifecycle status"
        >
          {catalogError && (
            <div
              role="alert"
              className="mb-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs leading-[18px] text-destructive"
            >
              {catalogError}
            </div>
          )}
          <WorkflowDefinitionCatalog
            definitions={definitionsQuery.data ?? []}
            phase={queryPhase(definitionsQuery)}
            category={category}
            status={definitionStatus}
            onCategoryChange={setCategory}
            onStatusChange={setDefinitionStatus}
            onRetry={() => void definitionsQuery.refetch()}
            onNew={openNewEditor}
            onEdit={openEditor}
            onRun={setRunTarget}
            onPublish={(definition) => {
              publishMutation.reset();
              publishMutation.mutate(definition.id);
            }}
            publishingId={publishMutation.isPending ? publishMutation.variables ?? null : null}
            onDelete={(definition) => {
              deleteMutation.reset();
              setDeleteTarget(definition);
            }}
          />
        </SectionCard>

        <SectionCard
          title="Runs"
          count={runsQuery.data?.length}
          meta="Newest first; select a run to inspect it"
        >
          <WorkflowRunList
            runs={runsQuery.data ?? []}
            phase={queryPhase(runsQuery)}
            status={runStatus}
            onStatusChange={setRunStatus}
            selectedRunId={selectedRunId}
            onSelect={(runId) => {
              setSelectedRunId(runId);
              setSelectedNodeId(null);
            }}
            onRetry={() => void runsQuery.refetch()}
          />
        </SectionCard>
      </div>

      <div className="mt-4 min-w-0">
        <SectionCard title="Run inspector" meta="Recovery brief, DAG/Kanban, node detail, audit and artifacts">
          {detail ? (
            <WorkflowRunInspector
              detail={detail}
              definition={inspectorDefinition}
              definitionDeleted={definitionDeleted}
              selectedNodeId={selectedNodeId}
              onSelectNode={setSelectedNodeId}
              onSelectRun={(runId) => {
                setSelectedRunId(runId);
                setSelectedNodeId(null);
              }}
              onResume={(nodeId) => {
                if (selectedRunId) resumeMutation.mutate({ runId: selectedRunId, nodeId });
              }}
              onReplay={(nodeId, overrides) => {
                if (selectedRunId) replayMutation.mutate({ runId: selectedRunId, nodeId, overrides });
              }}
              onCancel={() => {
                if (selectedRunId) cancelMutation.mutate(selectedRunId);
              }}
              resumeBusy={resumeMutation.isPending}
              replayBusy={replayMutation.isPending}
              cancelBusy={cancelMutation.isPending}
              actionError={actionError}
              onApproveApproval={(approvalId, note) => {
                rejectApprovalMutation.reset();
                approveApprovalMutation.mutate({ approvalId, note });
              }}
              onRejectApproval={(approvalId, note) => {
                approveApprovalMutation.reset();
                rejectApprovalMutation.mutate({ approvalId, note });
              }}
              approvalPending={approvalPending}
              approvalError={approvalError}
            />
          ) : detailQuery.isPending && selectedRunId ? (
            <EmptyState icon={Workflow} title="Loading run…" compact />
          ) : detailQuery.isError && selectedRunId ? (
            <EmptyState
              icon={Workflow}
              title="Run unavailable"
              description={errorMessage(detailQuery.error) ?? undefined}
              action={(
                <Button type="button" variant="outline" size="sm" onClick={() => void detailQuery.refetch()}>
                  Retry
                </Button>
              )}
            />
          ) : (
            <EmptyState
              icon={Workflow}
              title="Select a run"
              description="Pick a run from the ledger to see its DAG, node attempts, audit trail and artifacts."
              compact
            />
          )}
        </SectionCard>
      </div>

      <WorkflowDefinitionEditor
        open={editorOpen}
        onOpenChange={(open) => {
          setEditorOpen(open);
          if (!open) setEditingDefinition(null);
        }}
        definition={editingDefinition}
        agents={agentsQuery.data ?? []}
        busy={saveMutation.isPending || archiveMutation.isPending}
        error={errorMessage(saveMutation.error) ?? errorMessage(archiveMutation.error)}
        validate={validateYaml}
        onSave={(draft) => saveMutation.mutate({ draft, publish: false })}
        onPublish={(draft) => saveMutation.mutate({ draft, publish: true })}
        onArchive={() => {
          if (editingDefinition) archiveMutation.mutate(editingDefinition.id);
        }}
      />

      <StartRunDialog
        open={runTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRunTarget(null);
        }}
        definition={runTarget}
        busy={startMutation.isPending}
        error={errorMessage(startMutation.error)}
        onStart={(inputs, title) => {
          if (runTarget) startMutation.mutate({ definition: runTarget, inputs, title });
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete this workflow?"
        danger
        confirmLabel="Delete"
        message={
          <>
            Delete <strong>{deleteTarget?.name}</strong> ({deleteTarget?.slug}@
            {deleteTarget?.version})?{' '}
            {deleteTarget?.status === 'ACTIVE'
              ? 'This published revision will be deleted with force; runs still in flight block deletion.'
              : 'Archived revisions with no active runs can be deleted; historical runs keep their snapshot.'}
          </>
        }
        onConfirm={() => {
          if (deleteTarget) deleteMutation.mutate(deleteTarget);
        }}
        onCancel={() => setDeleteTarget(null)}
      />
    </PageFrame>
  );
}

export default WorkflowsPage;
