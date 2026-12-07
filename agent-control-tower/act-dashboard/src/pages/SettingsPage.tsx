import { useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { listProviders, createProvider, updateProvider, deleteProvider, testProvider, activateProvider } from '../api/llmProviders';
import { apiErrorMessage, isOperatorRejection } from '../api/operatorSession';
import { presentError } from '../api/errorPresentation';
import { ErrorNotice } from '../components/ErrorNotice';
import { StateNotice } from '../components/StateNotice';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { Select } from '../components/ui/select';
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

// C table anatomy. `.data-table` remains a stable hook with no paint; the
// header/border/typography live in these token utilities.
const TH_CLASS =
  'border-b border-border bg-muted/40 px-3.5 py-2.5 text-left text-xs leading-[18px] font-medium tracking-normal normal-case text-muted-foreground';
const TD_CLASS = 'border-b border-border px-3.5 py-2.5 text-sm leading-[22px] align-middle';
// `.type-badge` stays a hook; the shared Badge paints these token utilities.
const TYPE_BADGE =
  'rounded-sm border border-border bg-muted px-2 py-0.5 text-xs leading-[18px] font-medium tracking-normal normal-case text-muted-foreground';
// `.card`/`.form-card` stay compatibility hooks; these utilities state the C
// surface (6px card radius, 16px padding) rather than relying on legacy paint.
const CARD_OVERRIDES =
  'gap-0 rounded-lg border-0 bg-card p-4 ring-1 ring-foreground/10';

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

  const { data: providers, isLoading, error, refetch } = useQuery({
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

  const dismissConfirmDelete = () => {
    setConfirmDelete({ open: false, id: '', name: '' });
    setDeleteRefusal(null);
    setDeleteFailure(null);
  };

  // The delete confirmation is the topmost overlay while it is open: Escape
  // dismisses this layer without deleting. Configure's own Escape handler sees
  // `.modal-overlay` and leaves itself open, so one press closes one layer.
  useEffect(() => {
    if (!confirmDelete.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setConfirmDelete({ open: false, id: '', name: '' });
      setDeleteRefusal(null);
      setDeleteFailure(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirmDelete.open]);

  const activeProvider = providers?.find((p) => p.active);

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="sr-only">Settings</h2>
          {/* The Configure dialog embeds this view on its LLM tab; a level-two
              heading names the major section without competing with the route
              h1s outside the modal. */}
          <h2 className="text-[18px] leading-[26px] font-semibold text-foreground">Model providers</h2>
          {/* M1 (live QA): this list is the MODEL providers behind platform LLM
              calls, not the agent cores that run agents. Saying so here keeps
              "No model providers configured" from reading as a contradiction of
              the header's agent-core health badge. */}
          <p
            data-testid="model-provider-scope"
            className="mt-1 max-w-2xl text-sm leading-[22px] text-muted-foreground"
          >
            Used for platform LLM calls (reports, Aria). They are not agent cores: Qoder and
            OpenCode run the agents, and their health is the <strong>Agent cores</strong> badge
            in the header. The fleet runtime is applied on the Runtime tab.
          </p>
        </div>
        <Button size="sm" onClick={() => { setShowForm(true); setEditState({ open: false, provider: null }); setForm(emptyForm); setFormErrors({}); }}>
          <Plus aria-hidden="true" />
          Add Provider
        </Button>
      </header>

      {/* Active Provider Info */}
      {activeProvider && (
        <Card className={`mb-4 ${CARD_OVERRIDES} ring-success/40`}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold text-success">● Active Provider</span>
            <span className="text-sm font-semibold text-card-foreground">{activeProvider.name}</span>
            <Badge variant="secondary" className={`type-badge ${TYPE_BADGE}`}>{activeProvider.type}</Badge>
            <span className="text-sm text-muted-foreground">
              {activeProvider.defaultModel} @ {activeProvider.baseUrl}
            </span>
          </div>
        </Card>
      )}

      {/* Fallback YAML Config Notice — the fallback covers platform LLM calls
          only; agent cores resolve their own credentials and are unaffected. */}
      {!activeProvider && !isLoading && !error && (
        <Card className={`mb-4 ${CARD_OVERRIDES}`}>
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
        <Card className={`form-card mb-4 ${CARD_OVERRIDES}`}>
          <form onSubmit={handleSubmit} className="space-y-3.5">
            <h3 className="text-sm leading-[22px] font-semibold text-card-foreground">
              {editState.open ? `Edit Provider: ${editState.provider?.name}` : 'Add LLM Provider'}
            </h3>
            <div className="grid gap-3.5 sm:grid-cols-2">
              <Field id="settings-provider-name" label="Name" error={formErrors.name}>
                {(control) => (
                  <Input {...control} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                )}
              </Field>
              <Field id="settings-provider-type" label="Type" error={formErrors.type}>
                {(control) => (
                  <Select
                    {...control}
                    value={form.type}
                    onChange={(e) => setForm({ ...form, type: e.target.value as LlmProviderType })}
                  >
                    {PROVIDER_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                  </Select>
                )}
              </Field>
              <Field id="settings-provider-base-url" label="Base URL" error={formErrors.baseUrl}>
                {(control) => (
                  <Input {...control} value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://api.openai.com/v1" />
                )}
              </Field>
              <Field
                id="settings-provider-api-key"
                label="API Key"
                description={editState.open ? 'Leave empty to keep the current key.' : undefined}
                error={formErrors.apiKey}
              >
                {(control) => (
                  <Input
                    {...control}
                    type="password"
                    autoComplete="off"
                    value={form.apiKey}
                    onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
                  />
                )}
              </Field>
              <Field id="settings-provider-model" label="Default Model" error={formErrors.defaultModel}>
                {(control) => (
                  <Input {...control} value={form.defaultModel} onChange={(e) => setForm({ ...form, defaultModel: e.target.value })} placeholder="gpt-4" />
                )}
              </Field>
              <Field
                id="settings-provider-max-tokens"
                label="Max Tokens (platform calls)"
                description="Caps platform LLM calls such as report generation. Agent runs are bounded by the run deadline, not by this value."
              >
                {(control) => (
                  <Input
                    {...control}
                    type="number"
                    value={form.maxTokens}
                    title="Agent runs are not capped by this value."
                    onChange={(e) => setForm({ ...form, maxTokens: parseInt(e.target.value) || 4096 })}
                  />
                )}
              </Field>
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              <Button type="submit" size="sm" disabled={createMutation.isPending || updateMutation.isPending}>
                {createMutation.isPending || updateMutation.isPending ? 'Saving...' : editState.open ? 'Update' : 'Create'}
              </Button>
              <Button variant="outline" size="sm" type="button" onClick={handleCancel}>Cancel</Button>
            </div>
          </form>
        </Card>
      )}

      {isLoading && <StateNotice kind="loading" title="Loading providers…" />}
      {error && (
        <StateNotice
          kind="error"
          title="Providers unavailable"
          message="The LLM provider list could not be read, so no configured provider is shown. This is not an empty list."
          actionLabel="Retry"
          onAction={() => { void refetch(); }}
        />
      )}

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
        <StateNotice
          kind="empty"
          title="No model providers configured"
          message='Add a provider to replace the YAML fallback configuration — platform LLM calls keep using the server&apos;s llm.provider.* fallback until one is active.'
        />
      )}

      {providers && providers.length > 0 && (
        <div
          role="region"
          aria-label="LLM providers table"
          tabIndex={0}
          className="table-wrapper overflow-x-auto rounded-md border border-border"
        >
          <table className="data-table w-full border-collapse text-sm">
            <thead>
              <tr>
                <th className={TH_CLASS}>Name</th>
                <th className={TH_CLASS}>Type</th>
                <th className={TH_CLASS}>Base URL</th>
                <th className={TH_CLASS}>Model</th>
                <th className={TH_CLASS}>API Key</th>
                <th className={TH_CLASS}>Status</th>
                <th className={TH_CLASS}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {providers.map((provider) => (
                <tr key={provider.id} className={provider.active ? 'row-active bg-primary/10' : ''}>
                  <td className={`${TD_CLASS} font-semibold text-card-foreground`}>{provider.name}</td>
                  <td className={TD_CLASS}>
                    <Badge variant="secondary" className={`type-badge ${TYPE_BADGE}`}>{provider.type}</Badge>
                  </td>
                  <td className={`${TD_CLASS} font-mono text-xs break-words wrap-anywhere`}>{provider.baseUrl}</td>
                  <td className={TD_CLASS}>{provider.defaultModel}</td>
                  <td className={`${TD_CLASS} font-mono text-xs`}>{provider.apiKeyMasked}</td>
                  <td className={TD_CLASS}>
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
                  <td className={TD_CLASS}>
                    <div className="flex flex-wrap items-center gap-1.5">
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
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Confirm Delete Dialog */}
      {confirmDelete.open && (
        <div className="modal-overlay bg-black/50 p-4" onClick={dismissConfirmDelete}>
          <div
            className="modal-dialog w-full max-w-md max-h-[80vh] overflow-y-auto rounded-xl border border-border bg-card p-4 text-card-foreground shadow-lg ring-1 ring-foreground/10"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-confirm-delete-title"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="settings-confirm-delete-title" className="mb-2 text-[18px] leading-[26px] font-semibold text-foreground">
              Confirm Delete
            </h3>
            <p className="mb-3 text-sm leading-[22px] text-muted-foreground">
              Are you sure you want to delete <strong>{confirmDelete.name}</strong>?
            </p>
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
            <div className="modal-actions flex justify-end gap-2">
              <Button variant="destructive" size="sm" onClick={() => deleteMutation.mutate(confirmDelete.id)} disabled={deleteMutation.isPending}>
                {deleteMutation.isPending ? 'Deleting...' : 'Delete'}
              </Button>
              <Button variant="outline" size="sm" onClick={dismissConfirmDelete}>Cancel</Button>
            </div>
          </div>
        </div>
      )}

      {/* Toasts */}
      {toasts.length > 0 && (
        <div
          className="toast-container flex flex-col gap-2"
          aria-live="polite"
          style={{ position: 'fixed', bottom: '1rem', right: '1rem', zIndex: 1000 }}
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              role="status"
              className={`toast-item rounded-md border px-4 py-2 text-sm leading-[22px] text-card-foreground shadow-lg ${toastTone(toast.type)}`}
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
