import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { listProviders, createProvider, updateProvider, deleteProvider, testProvider, activateProvider } from '../api/llmProviders';
import { apiErrorMessage, isOperatorRejection } from '../api/operatorSession';
import { presentError } from '../api/errorPresentation';
import { ErrorNotice } from '../components/ErrorNotice';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Input } from '../components/ui/input';
import type { LlmProvider, LlmProviderType, CreateLlmProviderRequest } from '../types';

interface ToastMessage {
  id: number;
  message: string;
  type: 'success' | 'error' | 'info';
}

interface EditState {
  open: boolean;
  provider: LlmProvider | null;
}

interface ConfirmDeleteState {
  open: boolean;
  id: string;
  name: string;
}

let toastCounter = 0;

const PROVIDER_TYPES: LlmProviderType[] = ['OPENAI', 'AZURE', 'ANTHROPIC', 'LOCAL'];

const emptyForm: CreateLlmProviderRequest = {
  name: '',
  type: 'OPENAI',
  baseUrl: '',
  apiKey: '',
  defaultModel: '',
  maxTokens: 4096,
};

/** Toast tone as a token pair: the tint, the border and the reading colour. */
const toastTone = (type: ToastMessage['type']): string => {
  if (type === 'success') return 'border-success/40 bg-success/10';
  if (type === 'error') return 'border-destructive/40 bg-destructive/10';
  return 'border-border bg-muted';
};

export function SettingsPage() {
  const queryClient = useQueryClient();
  const [showForm, setShowForm] = useState(false);
  const [editState, setEditState] = useState<EditState>({ open: false, provider: null });
  const [confirmDelete, setConfirmDelete] = useState<ConfirmDeleteState>({ open: false, id: '', name: '' });
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [form, setForm] = useState<CreateLlmProviderRequest>(emptyForm);
  const [testingId, setTestingId] = useState<string | null>(null);
  // Every provider mutation is operator-only server-side. A refusal is a session
  // problem, not a failed save, so it renders one actionable notice instead of a
  // toast that repeats whatever the transport said.
  const [refusal, setRefusal] = useState<unknown | null>(null);
  // The delete refusal belongs to the Confirm Delete dialog, which stays open on
  // failure: it renders there, not on the page behind the overlay.
  const [deleteRefusal, setDeleteRefusal] = useState<unknown | null>(null);
  // A non-refusal delete failure keeps the dialog open too, so its text also
  // renders there: the toast container (z-index 1000) is dimmed and blurred
  // behind `.modal-overlay` (z-index 2000), unreadable where it matters.
  const [deleteFailure, setDeleteFailure] = useState<unknown | null>(null);

  const { data: providers, isLoading, error } = useQuery({
    queryKey: ['llm-providers'],
    queryFn: listProviders,
  });

  const createMutation = useMutation({
    mutationFn: createProvider,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['llm-providers'] });
      setRefusal(null);
      setShowForm(false);
      setForm(emptyForm);
      setFormErrors({});
      addToast('Provider created successfully', 'success');
    },
    onError: (err: unknown) => reportMutationError(err, 'Failed to create provider'),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, req }: { id: string; req: Partial<CreateLlmProviderRequest> }) => updateProvider(id, req),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['llm-providers'] });
      setRefusal(null);
      setEditState({ open: false, provider: null });
      setForm(emptyForm);
      setFormErrors({});
      addToast('Provider updated successfully', 'success');
    },
    onError: (err: unknown) => reportMutationError(err, 'Failed to update provider'),
  });

  const deleteMutation = useMutation({
    mutationFn: deleteProvider,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['llm-providers'] });
      setRefusal(null);
      setDeleteRefusal(null);
      setDeleteFailure(null);
      setConfirmDelete({ open: false, id: '', name: '' });
      addToast('Provider deleted', 'success');
    },
    // Task 37 / Item 6: only a success closes the Confirm Delete dialog, so a
    // refusal must land INSIDE it. Page-level copy would sit behind the overlay
    // — in the document, invisible to the operator who caused it.
    onError: (err: unknown) => {
      if (isOperatorRejection(err)) {
        setDeleteRefusal(err);
        return;
      }
      // Task 41 m3: same for a fault — the toast alone is behind the overlay.
      setDeleteFailure(err);
      reportMutationError(err, 'Failed to delete provider');
    },
  });

  const activateMutation = useMutation({
    mutationFn: activateProvider,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['llm-providers'] });
      setRefusal(null);
      addToast('Provider activated', 'success');
    },
    onError: (err: unknown) => reportMutationError(err, 'Failed to activate provider'),
  });

  /**
   * The one place a provider-mutation failure is classified: a 401/403 means the
   * operator session, everything else keeps the ordinary error toast.
   */
  const reportMutationError = (err: unknown, fallback: string) => {
    if (isOperatorRejection(err)) {
      setRefusal(err);
      return;
    }
    addToast(apiErrorMessage(err, fallback), 'error');
  };

  const addToast = (message: string, type: ToastMessage['type']) => {
    const id = ++toastCounter;
    setToasts((prev) => [...prev.slice(-4), { id, message, type }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4000);
  };

  const validateForm = (f: CreateLlmProviderRequest): boolean => {
    const errors: Record<string, string> = {};
    if (!f.name.trim()) errors.name = 'Name is required';
    if (!f.type) errors.type = 'Type is required';
    if (!f.baseUrl.trim()) errors.baseUrl = 'Base URL is required';
    if (!editState.open && !f.apiKey?.trim()) errors.apiKey = 'API Key is required';
    if (!f.defaultModel.trim()) errors.defaultModel = 'Model is required';
    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateForm(form)) return;
    if (editState.open && editState.provider) {
      const req: Partial<CreateLlmProviderRequest> = { ...form };
      if (!req.apiKey?.trim()) delete req.apiKey;
      updateMutation.mutate({ id: editState.provider.id, req });
    } else {
      createMutation.mutate(form);
    }
  };

  const handleEdit = (provider: LlmProvider) => {
    setForm({
      name: provider.name,
      type: provider.type,
      baseUrl: provider.baseUrl || '',
      apiKey: '',
      defaultModel: provider.defaultModel || '',
      maxTokens: provider.defaultMaxTokens,
    });
    setFormErrors({});
    setEditState({ open: true, provider });
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    try {
      const result = await testProvider(id);
      addToast(result.message, result.success ? 'success' : 'error');
    } catch (err) {
      reportMutationError(err, 'Connection test failed');
    } finally {
      setTestingId(null);
    }
  };

  const handleCancel = () => {
    setShowForm(false);
    setEditState({ open: false, provider: null });
    setForm(emptyForm);
    setFormErrors({});
  };

  const activeProvider = providers?.find((p) => p.active);

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h2>Model providers</h2>
          {/* M1 (live QA): this list is the MODEL providers behind platform LLM
              calls, not the agent cores that run agents. Saying so here keeps
              "No model providers configured" from reading as a contradiction of
              the header's agent-core health badge. */}
          <p
            data-testid="model-provider-scope"
            className="mt-1 max-w-2xl text-xs text-muted-foreground"
          >
            Used for platform LLM calls (reports, Aria). They are not agent cores: Qoder and
            OpenCode run the agents, and their health is the <strong>Agent cores</strong> badge
            in the header. The fleet runtime is applied on the Runtime tab.
          </p>
        </div>
        <Button size="sm" onClick={() => { setShowForm(true); setEditState({ open: false, provider: null }); setForm(emptyForm); setFormErrors({}); }}>
          + Add Provider
        </Button>
      </div>

      {/* Active Provider Info */}
      {activeProvider && (
        <Card className="mb-4 border border-success/40">
          <div className="flex flex-wrap items-center gap-2 px-(--card-spacing)">
            <span className="text-sm font-bold text-success">● Active Provider</span>
            <span className="text-sm font-semibold text-card-foreground">{activeProvider.name}</span>
            <Badge variant="secondary" className="type-badge">{activeProvider.type}</Badge>
            <span className="text-sm text-muted-foreground">
              {activeProvider.defaultModel} @ {activeProvider.baseUrl}
            </span>
          </div>
        </Card>
      )}

      {/* Fallback YAML Config Notice — the fallback covers platform LLM calls
          only; agent cores resolve their own credentials and are unaffected. */}
      {!activeProvider && (
        <Card className="mb-4">
          <div
            data-testid="model-provider-fallback"
            className="flex flex-wrap items-center gap-2 px-(--card-spacing) text-sm"
          >
            <span className="font-semibold text-card-foreground">No active model provider configured.</span>
            <span className="text-muted-foreground">
              Platform LLM calls (reports, Aria) fall back to the server&apos;s{' '}
              <code className="rounded bg-muted px-1 py-0.5 text-foreground">llm.provider.*</code>{' '}
              configuration — an active provider here overrides it. Agent cores are unaffected.
            </span>
          </div>
        </Card>
      )}

      {/* Create/Edit Form */}
      {(showForm || editState.open) && (
        <Card className="form-card mb-4">
          <form onSubmit={handleSubmit}>
            <h3 className="form-title text-sm font-bold text-card-foreground">
              {editState.open ? `Edit Provider: ${editState.provider?.name}` : 'Add LLM Provider'}
            </h3>
            <div className="form-grid">
              <div className={`form-field ${formErrors.name ? 'field-error' : ''}`}>
                <label htmlFor="settings-provider-name">Name *</label>
                <Input id="settings-provider-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                {formErrors.name && <span className="error-text">{formErrors.name}</span>}
              </div>
              <div className={`form-field ${formErrors.type ? 'field-error' : ''}`}>
                <label htmlFor="settings-provider-type">Type *</label>
                <select
                  id="settings-provider-type"
                  className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm text-foreground"
                  value={form.type}
                  onChange={(e) => setForm({ ...form, type: e.target.value as LlmProviderType })}
                >
                  {PROVIDER_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                {formErrors.type && <span className="error-text">{formErrors.type}</span>}
              </div>
              <div className={`form-field ${formErrors.baseUrl ? 'field-error' : ''}`}>
                <label htmlFor="settings-provider-base-url">Base URL *</label>
                <Input id="settings-provider-base-url" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://api.openai.com/v1" />
                {formErrors.baseUrl && <span className="error-text">{formErrors.baseUrl}</span>}
              </div>
              <div className={`form-field ${formErrors.apiKey ? 'field-error' : ''}`}>
                <label htmlFor="settings-provider-api-key">API Key {editState.open ? '(leave empty to keep current)' : '*'}</label>
                <Input id="settings-provider-api-key" type="password" value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} />
                {formErrors.apiKey && <span className="error-text">{formErrors.apiKey}</span>}
              </div>
              <div className={`form-field ${formErrors.defaultModel ? 'field-error' : ''}`}>
                <label htmlFor="settings-provider-model">Default Model *</label>
                <Input id="settings-provider-model" value={form.defaultModel} onChange={(e) => setForm({ ...form, defaultModel: e.target.value })} placeholder="gpt-4" />
                {formErrors.defaultModel && <span className="error-text">{formErrors.defaultModel}</span>}
              </div>
              <div className="form-field">
                <label htmlFor="settings-provider-max-tokens" title="Caps platform LLM calls such as report generation. Agent runs are bounded by the run deadline, not by this value.">
                  Max Tokens (platform calls)
                </label>
                <Input
                  id="settings-provider-max-tokens"
                  type="number"
                  value={form.maxTokens}
                  title="Agent runs are not capped by this value."
                  onChange={(e) => setForm({ ...form, maxTokens: parseInt(e.target.value) || 4096 })}
                />
              </div>
            </div>
            <div className="form-actions">
              <Button type="submit" size="sm" disabled={createMutation.isPending || updateMutation.isPending}>
                {createMutation.isPending || updateMutation.isPending ? 'Saving...' : editState.open ? 'Update' : 'Create'}
              </Button>
              <Button variant="outline" size="sm" type="button" onClick={handleCancel}>Cancel</Button>
            </div>
          </form>
        </Card>
      )}

      {isLoading && <div className="loading-spinner"><div className="spinner" /><span>Loading providers...</span></div>}
      {error && <div className="error-state">Failed to load providers.</div>}

      {refusal != null && (
        <div className="mb-4">
          <ErrorNotice
            presented={presentError(refusal, 'The provider change was refused.')}
            operatorSession
            actionLabel="Changing LLM providers"
          />
        </div>
      )}

      {providers && providers.length === 0 && !isLoading && (
        <div className="empty-state">
          No model providers configured. Click &quot;Add Provider&quot; to get started — platform LLM
          calls keep using the server&apos;s llm.provider.* fallback until one is active.
        </div>
      )}

      {providers && providers.length > 0 && (
        <div className="table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Type</th>
                <th>Base URL</th>
                <th>Model</th>
                <th>API Key</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {providers.map((provider) => (
                <tr key={provider.id} className={provider.active ? 'row-active' : ''}>
                  <td className="cell-primary">{provider.name}</td>
                  <td><Badge variant="secondary" className="type-badge">{provider.type}</Badge></td>
                  <td className="cell-mono text-xs">{provider.baseUrl}</td>
                  <td>{provider.defaultModel}</td>
                  <td className="cell-mono">{provider.apiKeyMasked}</td>
                  <td>
                    {provider.active
                      ? (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-success">
                          <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />
                          Active
                        </span>
                      )
                      : (
                        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                          <span className="size-1.5 rounded-full bg-muted-foreground" aria-hidden="true" />
                          Inactive
                        </span>
                      )
                    }
                  </td>
                  <td className="action-cell">
                    {!provider.active && (
                      <Button size="sm" onClick={() => activateMutation.mutate(provider.id)} disabled={activateMutation.isPending}>
                        Activate
                      </Button>
                    )}
                    <Button variant="outline" size="sm" onClick={() => handleTest(provider.id)} disabled={testingId === provider.id}>
                      {testingId === provider.id ? 'Testing...' : 'Test'}
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => handleEdit(provider)}>Edit</Button>
                    <Button variant="destructive" size="sm" onClick={() => { setConfirmDelete({ open: true, id: provider.id, name: provider.name }); setDeleteFailure(null); setDeleteRefusal(null); }}>
                      Delete
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Confirm Delete Dialog */}
      {confirmDelete.open && (
        <div className="modal-overlay" onClick={() => { setConfirmDelete({ open: false, id: '', name: '' }); setDeleteRefusal(null); setDeleteFailure(null); }}>
          <div
            className="modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-confirm-delete-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="settings-confirm-delete-title">Confirm Delete</h3>
            <p>Are you sure you want to delete <strong>{confirmDelete.name}</strong>?</p>
            {deleteRefusal != null && (
              <ErrorNotice
                presented={presentError(deleteRefusal, 'The provider was not deleted.')}
                operatorSession
                actionLabel="Deleting the LLM provider"
              />
            )}
            {deleteFailure != null && (
              // Ordinary path, inside the dialog: the dialog stays open on a
              // fault, and a toast would be behind this overlay.
              <ErrorNotice presented={presentError(deleteFailure, 'The provider was not deleted.')} />
            )}
            <div className="modal-actions">
              <Button variant="destructive" size="sm" onClick={() => deleteMutation.mutate(confirmDelete.id)} disabled={deleteMutation.isPending}>
                {deleteMutation.isPending ? 'Deleting...' : 'Delete'}
              </Button>
              <Button variant="outline" size="sm" onClick={() => { setConfirmDelete({ open: false, id: '', name: '' }); setDeleteRefusal(null); setDeleteFailure(null); }}>Cancel</Button>
            </div>
          </div>
        </div>
      )}

      {/* Toasts */}
      {toasts.length > 0 && (
        <div className="toast-container" style={{ position: 'fixed', bottom: '1rem', right: '1rem', zIndex: 1000 }}>
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className={`toast-item rounded-md border px-4 py-2 text-sm text-card-foreground shadow-lg ${toastTone(toast.type)}`}
              style={{ marginBottom: '0.5rem' }}
            >
              {toast.message}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
