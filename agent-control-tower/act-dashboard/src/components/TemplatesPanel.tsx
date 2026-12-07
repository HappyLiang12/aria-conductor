import { useState } from 'react';
import { LayoutTemplate } from 'lucide-react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { listKnowledge, retireKnowledge, approveKnowledge, createKnowledge, getKnowledgeYaml } from '../api/knowledge';
import { instantiateWorkflowTemplate } from '../api/knowledge';
import { extractTemplateParams } from '../utils/workflowTemplateParams';
import { apiErrorMessage } from '../api/operatorSession';
import TemplateEditorModal from './TemplateEditorModal';
import RunTemplateModal from './RunTemplateModal';
import { ConfirmDialog } from './ConfirmDialog';
import { Alert, AlertDescription } from './ui/alert';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card } from './ui/card';
import EmptyState from './layout/EmptyState';
import type { KnowledgeItem } from '../types';

interface Props {
  onInstantiate?: () => void;
}

export default function TemplatesPanel({ onInstantiate }: Props) {
  const queryClient = useQueryClient();
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<KnowledgeItem | null>(null);
  const [runTarget, setRunTarget] = useState<KnowledgeItem | null>(null);
  // Template awaiting retire confirmation. Retiring is irreversible from the
  // UI, so the control only opens the shared dialog (Task 10).
  const [confirmingRetire, setConfirmingRetire] = useState<KnowledgeItem | null>(null);
  const [actionError, setActionError] = useState('');

  // Same surface convention as KanbanBoard: extract the server-provided message
  // when the API client produced an axios error, else fall back to err.message.
  const describeActionError = (e: unknown): string =>
    apiErrorMessage(e, (e as { message?: string } | undefined)?.message || 'Request failed');

  const { data: templates, isLoading, error } = useQuery({
    queryKey: ['knowledge', 'WORKFLOW'],
    queryFn: () => listKnowledge('WORKFLOW'),
  });

  const visible = (templates ?? []).filter((t) => t.status !== 'RETIRED');

  const approveMutation = useMutation({
    mutationFn: (id: string) => approveKnowledge(id),
    onSuccess: () => {
      setActionError('');
      queryClient.invalidateQueries({ queryKey: ['knowledge'] });
    },
    onError: (e) => setActionError(`Approve failed: ${describeActionError(e)}`),
  });

  const retireMutation = useMutation({
    mutationFn: (id: string) => retireKnowledge(id),
    onSuccess: () => {
      setActionError('');
      queryClient.invalidateQueries({ queryKey: ['knowledge'] });
      // Task 10: the confirmed retire is done — drop the pending confirmation.
      setConfirmingRetire(null);
    },
    onError: (e) => {
      setActionError(`Retire failed: ${describeActionError(e)}`);
      // The confirmed action is over (it failed) — never leave it stuck open.
      setConfirmingRetire(null);
    },
  });

  const duplicateMutation = useMutation({
    mutationFn: async (item: KnowledgeItem) => {
      const yaml = await getKnowledgeYaml(item.id);
      return createKnowledge({
        name: item.name + '-copy',
        type: 'WORKFLOW' as any,
        description: item.description ?? '',
        content: yaml || item.description || '',
        yamlContent: yaml,
      } as any);
    },
    onSuccess: () => {
      setActionError('');
      queryClient.invalidateQueries({ queryKey: ['knowledge'] });
    },
    onError: (e) => setActionError(`Duplicate failed: ${describeActionError(e)}`),
  });

  const handleCreate = () => { setEditingItem(null); setEditorOpen(true); };
  const handleEdit = (item: KnowledgeItem) => { setEditingItem(item); setEditorOpen(true); };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="text-sm leading-[22px] text-muted-foreground tabular-nums">
          {visible.length} template{visible.length !== 1 ? 's' : ''}
        </span>
        <Button size="sm" className="ml-auto" onClick={handleCreate}>
          + New Template
        </Button>
      </div>

      {isLoading && (
        <p role="status" className="text-sm leading-[22px] text-muted-foreground">
          Loading templates...
        </p>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertDescription>Failed to load templates.</AlertDescription>
        </Alert>
      )}
      {actionError && (
        <Alert variant="destructive">
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      {visible.length === 0 && !isLoading && (
        <EmptyState
          compact
          icon={LayoutTemplate}
          title="No workflow templates yet."
          description="Create one to define a reusable multi-agent workflow."
        />
      )}

      <div className="flex flex-col gap-3">
        {visible.map((t) => (
          <Card key={t.id} className="gap-3">
            <div className="flex items-center gap-2.5 px-(--card-spacing)">
              <span className="min-w-0 flex-1 truncate text-sm leading-[22px] font-semibold text-card-foreground">{t.name}</span>
              <Badge
                variant="outline"
                className="gap-1.5 px-2 py-0.5 text-xs font-medium"
              >
                <span
                  className={`size-1.5 rounded-full ${t.status === 'APPROVED' ? 'bg-success' : 'bg-warning'}`}
                  aria-hidden="true"
                />
                {t.status}
              </Badge>
              <span className="text-xs leading-[18px] text-muted-foreground tabular-nums">{t.currentVersion}</span>
            </div>
            <div className="space-y-2 px-(--card-spacing)">
              {t.description && (
                <p className="text-sm leading-[22px] text-muted-foreground">{t.description}</p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={t.status !== 'APPROVED'}
                  title={t.status !== 'APPROVED' ? 'Approve first' : 'Run this template'}
                  onClick={() => setRunTarget(t)}
                >
                  Run
                </Button>
                {t.status === 'PENDING' && (
                  <Button variant="outline" size="sm" onClick={() => approveMutation.mutate(t.id)} disabled={approveMutation.isPending}>
                    Approve
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={() => handleEdit(t)}>Edit</Button>
                <Button variant="outline" size="sm" onClick={() => duplicateMutation.mutate(t)} disabled={duplicateMutation.isPending}>
                  Duplicate
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => setConfirmingRetire(t)}
                  disabled={retireMutation.isPending}
                >
                  Retire
                </Button>
              </div>
            </div>
          </Card>
        ))}
      </div>

      {editorOpen && (
        <TemplateEditorModal
          item={editingItem}
          onClose={() => setEditorOpen(false)}
          onSaved={() => { setEditorOpen(false); queryClient.invalidateQueries({ queryKey: ['knowledge'] }); }}
        />
      )}

      {runTarget && (
        <RunTemplateModal
          item={runTarget}
          onClose={() => setRunTarget(null)}
          onSuccess={() => {
            setRunTarget(null);
            queryClient.invalidateQueries({ queryKey: ['workflows'] });
            onInstantiate?.();
          }}
        />
      )}

      {/* Shared destructive-action confirmation (Task 10): the Retire control
          only opens this dialog, and the retire fires from onConfirm. */}
      <ConfirmDialog
        open={confirmingRetire !== null}
        title="Retire template?"
        message={
          <>
            Retire <strong>{confirmingRetire?.name}</strong>? It will be hidden from the
            list (soft delete).
          </>
        }
        danger
        onConfirm={() => {
          if (!confirmingRetire) return;
          const id = confirmingRetire.id;
          // Closed immediately: onSuccess/onError re-clear (idempotent) so a
          // rejection can never strand the dialog open.
          setConfirmingRetire(null);
          retireMutation.mutate(id);
        }}
        onCancel={() => setConfirmingRetire(null)}
      />
    </div>
  );
}
