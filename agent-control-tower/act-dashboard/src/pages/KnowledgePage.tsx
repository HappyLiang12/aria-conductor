import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import {
  listKnowledge,
  createKnowledge,
  batchReviewKnowledge,
  updateKnowledge,
  retireKnowledge,
  getKnowledgeYaml,
  getKnowledgeVersions,
  updateKnowledgeContent,
} from '../api/knowledge';
import { listAgents } from '../api/agents';
import { apiErrorMessage } from '../api/operatorSession';
import { presentError } from '../api/errorPresentation';
import ErrorNotice from '../components/ErrorNotice';
import { StateNotice } from '../components/StateNotice';
import { useWebSocketContext } from '../components/Layout';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { PageHeader } from '../components/layout/PageHeader';
import { VaultHealthNotice } from '../components/VaultHealthNotice';
import { SectionCard } from '../components/layout/SectionCard';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { Select } from '../components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { Textarea } from '../components/ui/textarea';
import { formatTimestamp } from '../utils/formatTime';
import { displayAgentRole } from '../utils/agentRole';
import type {
  Agent,
  CreateKnowledgeRequest,
  KnowledgeItem,
  KnowledgeType,
} from '../types';

// ---------- static governance data ---------- //

interface FlowStep {
  num: string;
  ttl: string;
  desc: string;
}
const FLOW_STEPS: FlowStep[] = [
  { num: '01', ttl: 'Draft',            desc: 'An agent or operator records a skill, prompt, script or template.' },
  { num: '02', ttl: 'Pending review',   desc: 'Stored items wait for a human decision; agents cannot use them yet.' },
  { num: '03', ttl: 'Approved / Rejected', desc: 'A human decides; only approved items reach prompts and query_knowledge.' },
  { num: '04', ttl: 'Retired',          desc: 'An approved item can be withdrawn and stops reaching agents.' },
];

// ---------- helpers ---------- //

type ExtendedKnowledgeItem = KnowledgeItem & {
  agentId?: string;
  agentName?: string;
};

function stageClass(item: KnowledgeItem): string {
  if (item.status === 'PENDING') return 'review';
  return item.type.toLowerCase();
}

/**
 * Avatar initial. A missing/blank name is never turned into an id character:
 * the placeholder glyph is the only honest thing to draw when no name exists.
 */
function avatarChar(name?: string): string {
  const trimmed = name?.trim();
  if (!trimmed) return '?';
  return trimmed.charAt(0).toUpperCase();
}

function formatDate(iso: string): string {
  return formatTimestamp(iso);
}

export function formatVersion(version: string | number | null | undefined): string {
  if (version === null || version === undefined) return '—';
  const text = String(version).trim();
  if (text === '') return '—';
  return text.startsWith('v') ? text : `v${text}`;
}

/** Stable key for the bucket that owns every item without a real owner. */
const UNATTRIBUTED = '__unattributed__';

/**
 * Truthful ownership: an agent owns an item only when the item names that agent
 * and the agent exists. Missing/unmatched ownership is a fact about the data —
 * it must never be replaced by a hash-picked agent (that invented authority).
 */
function ownerOf(item: ExtendedKnowledgeItem, agents: Agent[]): Agent | null {
  if (!item.agentId) return null;
  return agents.find((a) => a.id === item.agentId) ?? null;
}

/**
 * L4: the closed band of a space. Retired and rejected items no longer reach
 * agents, but they are still data the operator owns — the count names them
 * instead of letting Total silently absorb them.
 */
function retiredCount(items: KnowledgeItem[]): number {
  return items.filter((i) => i.status === 'RETIRED' || i.status === 'REJECTED').length;
}

/** The single bucket key used by the space map and both filters. */
function ownerKeyOf(item: ExtendedKnowledgeItem, agents: Agent[]): string {
  return ownerOf(item, agents)?.id ?? UNATTRIBUTED;
}

/**
 * Partial ownership is a label, never a blank cell or a raw id: an owning agent
 * whose name is missing still owns the item, so the page says the name is
 * unavailable instead of falling back to a UUID or inventing a different owner.
 */
function agentNameLabel(agent: Agent): string {
  const name = agent.name?.trim();
  return name ? name : 'Agent name unavailable';
}

function agentRoleLabel(agent: Agent): string {
  return displayAgentRole(agent, 'Role not recorded');
}

// ---------- aria-modal containment ---------- //

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Open aria-modal dialogs, oldest first. Escape is answered only by the top
 * entry, so a stacked dialog closes one at a time instead of all at once.
 * Module scope is safe because the stack is emptied by each dialog's cleanup.
 */
const openDialogs: object[] = [];

/**
 * The local modal contract for the two hand-rolled knowledge dialogs:
 * focus the declared initial target (or the first control) on open, trap
 * Tab/Shift+Tab inside, restore the opener on close, and let only the
 * topmost dialog consume Escape.
 */
function useDialogContainment<T extends HTMLElement = HTMLElement>(open: boolean, onDismiss: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const initialFocusRef = useRef<T>(null);
  const tokenRef = useRef<object>({});
  const openerRef = useRef<HTMLElement | null>(null);
  const dismissRef = useRef(onDismiss);

  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    if (!open) return;
    const token = tokenRef.current;
    openDialogs.push(token);
    // Capture the opener before the programmatic focus moves inside the dialog.
    const active = document.activeElement;
    openerRef.current =
      active instanceof HTMLElement && active !== document.body ? active : null;

    const focusFirst = () => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const target =
        initialFocusRef.current ?? dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? dialog;
      target.focus();
    };
    focusFirst();
    // Any deferred focus move from an older surface must not win: only the top
    // dialog re-asserts in the next frame, and only into itself.
    const raf = requestAnimationFrame(() => {
      if (openDialogs[openDialogs.length - 1] !== token) return;
      const dialog = dialogRef.current;
      if (dialog && !dialog.contains(document.activeElement)) focusFirst();
    });

    return () => {
      cancelAnimationFrame(raf);
      const index = openDialogs.indexOf(token);
      if (index !== -1) openDialogs.splice(index, 1);
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener?.isConnected) opener.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      const token = tokenRef.current;
      if (e.key === 'Escape') {
        if (openDialogs[openDialogs.length - 1] !== token) return;
        e.preventDefault();
        dismissRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const nodes = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (nodes.length === 0) {
        e.preventDefault();
        return;
      }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (!(active instanceof Node) || !dialog.contains(active)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && (active === first || active === dialog)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return { dialogRef, initialFocusRef };
}

// C type/geometry for the knowledge blocks. Badges are neutral 12/18 at 4px,
// not type-coloured pills; metric labels are sentence-case metadata at 12/18.
const STAGE_BADGE =
  'stage rounded-sm border-border bg-muted px-2 py-0.5 text-xs leading-[18px] font-medium tracking-normal normal-case text-muted-foreground';
const METRIC_LABEL = 'text-xs leading-[18px] tracking-normal normal-case text-muted-foreground';
const METRIC_VALUE = 'block text-sm leading-[22px] text-foreground tabular-nums';
const ITEM_TITLE = 'ttl block break-words text-[13px] leading-5 font-medium text-foreground';
const ITEM_META = 'desc break-words text-xs leading-[18px] text-muted-foreground';
const DETAIL_CONTENT =
  'content max-h-40 overflow-auto rounded-lg border-border bg-background/60 p-3 text-sm leading-relaxed whitespace-pre-wrap text-foreground';
const SPACE_CARD =
  'kspace flex flex-col gap-3 rounded-lg border-border bg-card p-4 text-left text-card-foreground transition-colors hover:border-ring hover:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';

function SpaceMetrics({ owned }: { owned: ExtendedKnowledgeItem[] }) {
  const draft = owned.filter((i) => i.status === 'DRAFT' || i.status === 'PENDING').length;
  const live = owned.filter((i) => i.status === 'APPROVED').length;
  return (
    <div className="metrics grid grid-cols-4 gap-2">
      <div className="rounded-sm border-border bg-muted/50 p-2">
        <b className={METRIC_VALUE}>{owned.length}</b>
        <span className={METRIC_LABEL}>Total</span>
      </div>
      <div className="rounded-sm border-border bg-muted/50 p-2">
        <b className={METRIC_VALUE}>{draft}</b>
        <span className={METRIC_LABEL}>In Review</span>
      </div>
      <div className="rounded-sm border-border bg-muted/50 p-2">
        <b className={METRIC_VALUE}>{live}</b>
        <span className={METRIC_LABEL}>Live</span>
      </div>
      <div className="rounded-sm border-border bg-muted/50 p-2">
        <b className={METRIC_VALUE}>{retiredCount(owned)}</b>
        <span className={METRIC_LABEL}>Retired</span>
      </div>
    </div>
  );
}

// ---------- Page ---------- //

export function KnowledgePage() {
  const queryClient = useQueryClient();
  const { lastMessage } = useWebSocketContext();
  const [showFlow, setShowFlow] = useState(false);

  // queries
  const { data: itemsRaw, isLoading: loadingItems, error: itemsError } = useQuery({
    queryKey: ['knowledge'],
    queryFn: () => listKnowledge(),
  });
  const {
    data: agentsRaw,
    isLoading: agentsLoading,
    error: agentsError,
    refetch: refetchAgents,
  } = useQuery({
    queryKey: ['agents'],
    queryFn: listAgents,
  });
  const items: ExtendedKnowledgeItem[] = useMemo(() => itemsRaw ?? [], [itemsRaw]);
  const agents: Agent[] = useMemo(() => agentsRaw ?? [], [agentsRaw]);
  // Ownership labels and buckets are only as trustworthy as the agent list. A
  // first-load failure means ownership is UNKNOWN, not "nobody owns anything":
  // every item would otherwise be mislabelled Unattributed.
  const ownershipKnown = agentsRaw !== undefined;

  // ui state
  const [activeAgentId, setActiveAgentId] = useState<string | null>(null);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'APPROVED' | 'PENDING' | 'RETIRED'>('APPROVED');
  const [sensitivityFilter, setSensitivityFilter] = useState<'ALL' | 'PUBLIC' | 'INTERNAL' | 'RESTRICTED'>('ALL');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [reviewReason, setReviewReason] = useState('');
  const [showSubmit, setShowSubmit] = useState(false);
  const [form, setForm] = useState<CreateKnowledgeRequest>({
    name: '',
    type: 'SKILL',
    description: '',
    content: '',
    sensitivity: 'INTERNAL',
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'md' | 'yaml'>('md');
  // Pending review awaiting user confirmation; single and batch flows both go
  // through the confirm dialog so no mutation fires on a stray click.
  const [confirmReview, setConfirmReview] = useState<{ ids: string[]; approved: boolean; batch: boolean } | null>(null);
  // Pending promote awaiting user confirmation — promotion is irreversible for
  // the operator, so it must not fire on a stray click either.
  const [confirmingPromote, setConfirmingPromote] = useState(false);
  const [confirmingRetire, setConfirmingRetire] = useState(false);
  const [editingOpen, setEditingOpen] = useState(false);
  const [editForm, setEditForm] = useState({
    description: '',
    content: '',
    yamlContent: '',
  });
  const [editError, setEditError] = useState<string | null>(null);
  const [showVersions, setShowVersions] = useState(false);

  // mutations
  const reviewMut = useMutation({
    mutationFn: (vars: { id: string; approved: boolean; reason?: string }) =>
      updateKnowledge(vars.id, {
        status: vars.approved ? 'APPROVED' : 'REJECTED',
        reason: vars.reason,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['knowledge'] });
      setReviewReason('');
      setConfirmReview(null);
    },
    onError: (err) =>
      setToast(apiErrorMessage(err, (err as Error)?.message ?? 'Review failed.')),
  });

  const batchMut = useMutation({
    mutationFn: (vars: { ids: string[]; approved: boolean; reason?: string }) =>
      batchReviewKnowledge(vars.ids, vars.approved, vars.reason),
    onSuccess: (results, vars) => {
      const fulfilled = results.filter((r) => r.status === 'fulfilled').length;
      setToast(`${vars.approved ? 'Approved' : 'Rejected'} ${fulfilled}/${vars.ids.length} item(s)`);
      setCheckedIds(new Set());
      queryClient.invalidateQueries({ queryKey: ['knowledge'] });
      setConfirmReview(null);
    },
    onError: (err) =>
      setToast(apiErrorMessage(err, (err as Error)?.message ?? 'Review failed.')),
  });

  const retireMut = useMutation({
    mutationFn: (id: string) => retireKnowledge(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['knowledge'] });
      setSelectedItemId(null);
      setConfirmingRetire(false);
      setToast('Knowledge item retired');
    },
    onError: (err) => {
      setConfirmingRetire(false);
      setToast(apiErrorMessage(err, 'Retire failed.'));
    },
  });

  const createMut = useMutation({
    mutationFn: createKnowledge,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['knowledge'] });
      setShowSubmit(false);
      setForm({ name: '', type: 'SKILL', description: '', content: '', sensitivity: 'INTERNAL' });
      setFormError(null);
      setToast('Knowledge submitted for review');
    },
    onError: (err: unknown) => setFormError(apiErrorMessage(err, 'Submission failed.')),
  });

  const editMut = useMutation({
    mutationFn: (vars: {
      id: string;
      payload: { description?: string; content?: string; yamlContent?: string };
    }) => updateKnowledgeContent(vars.id, vars.payload),
    onSuccess: (_updated, vars) => {
      queryClient.invalidateQueries({ queryKey: ['knowledge'] });
      queryClient.invalidateQueries({ queryKey: ['knowledge-versions', vars.id] });
      setEditingOpen(false);
      setEditError(null);
      setToast('Knowledge updated — submitted for review');
    },
    onError: (err: unknown) => setEditError(apiErrorMessage(err, 'Update failed.')),
  });

  // realtime
  useEffect(() => {
    if (lastMessage?.type?.startsWith('knowledge.')) {
      queryClient.invalidateQueries({ queryKey: ['knowledge'] });
    }
  }, [lastMessage, queryClient]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);

  // Escape dismisses either hand-rolled decision surface without mutating and
  // without discarding a typed draft. Containment also owns initial focus, Tab
  // trapping, opener restore and top-of-stack Escape ordering. ConfirmDialog
  // owns its own Escape path.
  const reviewDialog = useDialogContainment<HTMLButtonElement>(!!confirmReview, () => setConfirmReview(null));
  const submitDialog = useDialogContainment<HTMLInputElement>(showSubmit, () => setShowSubmit(false));
  const editDialog = useDialogContainment<HTMLTextAreaElement>(editingOpen, () => setEditingOpen(false));

  useEffect(() => {
    setShowVersions(false);
  }, [selectedItemId]);

  // derived
  const pending = useMemo(() => items.filter((i) => i.status === 'PENDING'), [items]);
  const approved = useMemo(() => items.filter((i) => i.status === 'APPROVED'), [items]);

  const itemsByAgent = useMemo(() => {
    const map = new Map<string, ExtendedKnowledgeItem[]>();
    for (const a of agents) map.set(a.id, []);
    // Seeded even with no agents: unowned items still need a home, and the
    // bucket must never borrow a real agent's identity.
    map.set(UNATTRIBUTED, []);
    for (const it of items) {
      map.get(ownerKeyOf(it, agents))?.push(it);
    }
    return map;
  }, [items, agents]);

  const visiblePending = useMemo(() => {
    if (!ownershipKnown || !activeAgentId) return pending;
    return pending.filter((it) => ownerKeyOf(it, agents) === activeAgentId);
  }, [pending, agents, activeAgentId, ownershipKnown]);

  const unattributedItems = itemsByAgent.get(UNATTRIBUTED) ?? [];

  /** Owner display label; unavailable or partial ownership never reads as an id. */
  const ownerLabelOf = (item: ExtendedKnowledgeItem): string => {
    const owner = ownerOf(item, agents);
    if (owner) return agentNameLabel(owner);
    return ownershipKnown ? 'Unattributed' : 'ownership unavailable';
  };

  const filteredApproved = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((i) => {
      if (statusFilter !== 'ALL' && i.status !== statusFilter) return false;
      if (
        sensitivityFilter !== 'ALL'
        && (i.sensitivity ?? '').toUpperCase() !== sensitivityFilter
      ) {
        return false;
      }
      if (!q) return true;
      return (
        i.name.toLowerCase().includes(q) ||
        i.description.toLowerCase().includes(q) ||
        i.type.toLowerCase().includes(q)
      );
    });
  }, [items, statusFilter, sensitivityFilter, search]);

  const selected = useMemo(
    () => items.find((i) => i.id === selectedItemId) ?? null,
    [items, selectedItemId],
  );

  const yamlQuery = useQuery({
    queryKey: ['knowledge-yaml', selected?.id],
    queryFn: () => getKnowledgeYaml(selected!.id),
    enabled: !!selected && selected.type === 'WORKFLOW' && (viewMode === 'yaml' || editingOpen),
  });

  const versionsQuery = useQuery({
    queryKey: ['knowledge-versions', selected?.id],
    queryFn: () => getKnowledgeVersions(selected!.id),
    enabled: !!selected && showVersions,
  });

  // handlers
  const toggleChecked = (id: string) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleAllVisible = () => {
    setCheckedIds((prev) => {
      const allSelected = visiblePending.every((p) => prev.has(p.id));
      if (allSelected) return new Set();
      return new Set(visiblePending.map((p) => p.id));
    });
  };

  const submitNew = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setFormError('Title is required');
      return;
    }
    if (!form.description.trim()) {
      setFormError('Description is required');
      return;
    }
    setFormError(null);
    createMut.mutate(form);
  };

  const handleConfirmReview = () => {
    if (!confirmReview) return;
    const { ids, approved, batch } = confirmReview;
    if (batch) {
      batchMut.mutate({
        ids,
        approved,
        reason: reviewReason || (approved ? 'Batch approved' : 'Batch rejected'),
      });
    } else if (approved) {
      reviewMut.mutate({ id: ids[0], approved: true, reason: reviewReason });
    } else {
      reviewMut.mutate({ id: ids[0], approved: false, reason: reviewReason || 'Rejected' });
    }
    // Dialog closes in onSuccess only — on failure it stays open so the user
    // can retry or cancel, and the error surfaces via toast.
  };

  const handleConfirmPromote = () => {
    if (!selected) return;
    const target = selected;
    // Closed immediately: the action is settled, so the dialog must not linger
    // over it. The finally re-clears (idempotent) so a failure can never leave
    // it stranded open.
    setConfirmingPromote(false);
    updateKnowledge(target.id, { status: 'PROMOTED', targetType: target.type })
      .then(() => queryClient.invalidateQueries({ queryKey: ['knowledge'] }))
      .catch((err) => setToast(apiErrorMessage(err, 'Promote failed.')))
      .finally(() => setConfirmingPromote(false));
  };

  const openEdit = () => {
    if (!selected) return;
    setEditError(null);
    setEditForm({
      description: selected.description ?? '',
      content: selected.latestVersion?.content ?? '',
      yamlContent: selected.latestVersion?.yamlContent ?? '',
    });
    setEditingOpen(true);
  };

  const submitEdit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    if (!editForm.description.trim()) {
      setEditError('Description is required');
      return;
    }
    setEditError(null);
    const payload: { description?: string; content?: string; yamlContent?: string } = {
      description: editForm.description,
    };
    if (editForm.content !== '' || (selected.latestVersion?.content ?? '') !== '') {
      payload.content = editForm.content;
    }
    const yamlContent = editForm.yamlContent || yamlQuery.data || '';
    if (selected.type === 'WORKFLOW' && yamlContent !== '') {
      payload.yamlContent = yamlContent;
    }
    editMut.mutate({ id: selected.id, payload });
  };

  const spacesCount = ownershipKnown
    ? `${agents.length} agents${unattributedItems.length > 0 ? ` · ${unattributedItems.length} unattributed` : ''}`
    : 'ownership unavailable';
  const activeAgent = activeAgentId && activeAgentId !== UNATTRIBUTED
    ? agents.find((a) => a.id === activeAgentId)
    : undefined;
  const reviewCount = `/ ${visiblePending.length} pending${
    activeAgentId
      ? ` · ${activeAgentId === UNATTRIBUTED ? 'Unattributed' : activeAgent ? agentNameLabel(activeAgent) : 'ownership unavailable'}`
      : ''
  }`;
  // Field-level validation where the message belongs to one control; every
  // other refusal (permission, backend validation) stays a single alert.
  const titleError = formError === 'Title is required' ? formError : undefined;
  const descriptionError = formError === 'Description is required' ? formError : undefined;
  const submitError = formError && !titleError && !descriptionError ? formError : undefined;

  return (
    <div className="view-zone mx-auto w-full max-w-[1400px] space-y-4 p-4 sm:p-6" data-view="knowledge">
      <PageHeader
        title="Knowledge Governance"
        description="Status lifecycle for every skill, prompt, script and template — draft to retirement."
        actions={
          <>
            <Button
              variant="outline"
              onClick={() => queryClient.invalidateQueries({ queryKey: ['knowledge'] })}
            >
              ↻ Refresh
            </Button>
            <Button onClick={() => setShowSubmit(true)}>+ Submit New</Button>
          </>
        }
      />

      {/* M2: the verified read paths behind this library, with their real state. */}
      <VaultHealthNotice scope="knowledge" />

      {itemsError && (
        <ErrorNotice presented={presentError(itemsError, 'Failed to load the knowledge library.')} />
      )}

      {/* ---------- 1. Promotion Path (collapsed by default) ---------- */}
      <section className="panel">
        <div className="rounded-lg border border-border bg-card">
          <button
            type="button"
            className="flex min-h-11 w-full items-center justify-between gap-2 px-4 py-2 text-left text-sm font-semibold text-foreground transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            aria-expanded={showFlow}
            aria-controls="knowledge-flow"
            data-testid="knowledge-how-it-works-toggle"
            onClick={() => setShowFlow((open) => !open)}
          >
            <span>How it works</span>
            <span className="flex items-center gap-1.5 text-xs leading-[18px] font-normal text-muted-foreground">
              Promotion path · 4 stages
              <ChevronDown
                aria-hidden="true"
                className={`size-4 transition-transform ${showFlow ? 'rotate-180' : ''}`}
              />
            </span>
          </button>
          {showFlow && (
            <div id="knowledge-flow" className="border-t border-border px-4 py-3">
              <h2 className="mb-2 text-sm leading-[22px] font-semibold text-foreground">
                Promotion Path / governance flow
              </h2>
              <div className="knowledge-flow grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {FLOW_STEPS.map((s) => (
                  <Card
                    key={s.num}
                    size="sm"
                    className="kstep"
                  >
                    <div className="num text-xs leading-[18px] font-medium tracking-normal text-muted-foreground normal-case">
                      Stage {s.num}
                    </div>
                    <div className="ttl mt-1 text-sm leading-[22px] font-semibold text-foreground">{s.ttl}</div>
                    <div className="desc mt-1 text-xs leading-[18px] text-muted-foreground">{s.desc}</div>
                  </Card>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* ---------- 2. Per-Agent Knowledge Spaces ---------- */}
      <section className="panel">
        <SectionCard title="Per-Agent Spaces" count={`/ ${spacesCount}`}>
          <div className="knowledge-spaces grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {!ownershipKnown && (
              <div className="sm:col-span-2 xl:col-span-3" data-testid="ownership-unavailable">
                {agentsLoading ? (
                  <StateNotice kind="loading" title="Loading agent spaces…" />
                ) : (
                  <StateNotice
                    kind="error"
                    title="Agent ownership unavailable"
                    message={apiErrorMessage(agentsError, 'Items are listed without ownership labels.')}
                    actionLabel="Retry"
                    onAction={() => {
                      void refetchAgents();
                    }}
                  />
                )}
              </div>
            )}
            {ownershipKnown && agents.length === 0 && (
              <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground sm:col-span-2 xl:col-span-3">
                No agents registered yet. Create an agent to allocate a knowledge space.
              </div>
            )}
            {ownershipKnown && agents.map((a) => {
              const owned = itemsByAgent.get(a.id) ?? [];
              const isActive = activeAgentId === a.id;
              return (
                <button
                  type="button"
                  key={a.id}
                  className={`${SPACE_CARD} ${
                    isActive ? 'active border-primary! ring-2 ring-primary' : 'ring-1 ring-foreground/10'
                  }`}
                  aria-pressed={isActive}
                  onClick={() => setActiveAgentId(isActive ? null : a.id)}
                >
                  <div className="top flex items-center gap-3">
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary text-sm font-extrabold tracking-wide text-secondary-foreground">
                      {avatarChar(a.name)}
                    </div>
                    <div className="min-w-0">
                      <div
                        className="name break-words wrap-anywhere text-[13px] leading-5 font-semibold text-foreground"
                        title={a.name?.trim() || undefined}
                      >
                        {agentNameLabel(a)}
                      </div>
                      <div className="sub break-words wrap-anywhere text-xs leading-[18px] text-muted-foreground">
                        {agentRoleLabel(a)}
                      </div>
                    </div>
                  </div>
                  <SpaceMetrics owned={owned} />
                </button>
              );
            })}
            {ownershipKnown && unattributedItems.length > 0 && (() => {
              const owned = unattributedItems;
              const isActive = activeAgentId === UNATTRIBUTED;
              return (
                <button
                  type="button"
                  className={`${SPACE_CARD} ${
                    isActive ? 'active border-primary! ring-2 ring-primary' : 'ring-1 ring-foreground/10'
                  }`}
                  aria-pressed={isActive}
                  onClick={() => setActiveAgentId(isActive ? null : UNATTRIBUTED)}
                >
                  <div className="top flex items-center gap-3">
                    {/* Never a real agent's avatar or name: this bucket means
                        "no owner recorded", not shared authority. */}
                    <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-sm font-extrabold tracking-wide text-muted-foreground">
                      {avatarChar('Unattributed')}
                    </div>
                    <div className="min-w-0">
                      <div className="name">
                        <Badge variant="outline" className="rounded-sm normal-case">
                          Unattributed
                        </Badge>
                      </div>
                      <div className="sub text-xs text-muted-foreground">No owner recorded</div>
                    </div>
                  </div>
                  <SpaceMetrics owned={owned} />
                </button>
              );
            })()}
          </div>
          <p className="mt-2 text-xs text-muted-foreground" data-testid="space-total-semantics">
            Total counts every item in the space — draft, in review, live and retired.
            The approved library below lists live items only; retired items stay counted
            here and stop reaching agents and query_knowledge.
          </p>
        </SectionCard>
      </section>

      {/* ---------- 3 + 4. Review queue + Unified library ---------- */}
      <div className="knowledge-grid grid gap-4 xl:grid-cols-2">
        {/* Review queue */}
        <section className="panel">
          <SectionCard
            title="Submitted For Review"
            count={reviewCount}
            actions={
              activeAgentId ? (
                <Button size="xs" variant="ghost" onClick={() => setActiveAgentId(null)}>
                  Clear filter
                </Button>
              ) : undefined
            }
          >
            <div className="knowledge-review space-y-3">
              {/* Batch toolbar */}
              <div className="flex flex-wrap items-center gap-3 border-b border-dashed border-border pb-3">
                <label className="flex min-h-11 cursor-pointer items-center gap-2 text-[13px] leading-5 text-muted-foreground">
                  <input
                    type="checkbox"
                    className="accent-primary"
                    disabled={visiblePending.length === 0}
                    checked={visiblePending.length > 0 && visiblePending.every((p) => checkedIds.has(p.id))}
                    onChange={toggleAllVisible}
                  />
                  Select all visible
                </label>
                <span className="text-xs text-muted-foreground">{checkedIds.size} selected</span>
                <div className="ml-auto flex gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-success"
                    disabled={checkedIds.size === 0 || batchMut.isPending}
                    onClick={() =>
                      setConfirmReview({
                        ids: Array.from(checkedIds),
                        approved: true,
                        batch: true,
                      })
                    }
                  >
                    ✓ Batch Approve
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="text-destructive"
                    disabled={checkedIds.size === 0 || batchMut.isPending}
                    onClick={() =>
                      setConfirmReview({
                        ids: Array.from(checkedIds),
                        approved: false,
                        batch: true,
                      })
                    }
                  >
                    ✗ Batch Reject
                  </Button>
                </div>
              </div>

              {/* Items */}
              <div className="grid gap-2">
                {loadingItems && (
                  <div className="py-3 text-xs text-muted-foreground">Loading…</div>
                )}
                {!loadingItems && !itemsError && visiblePending.length === 0 && (
                  <div className="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                    Inbox zero. No items waiting for review.
                  </div>
                )}
                {visiblePending.map((it) => {
                  const checked = checkedIds.has(it.id);
                  return (
                    <Card
                      key={it.id}
                      size="sm"
                      className="kitem grid! grid-cols-[auto_auto_1fr_auto] items-center gap-3! border border-border p-3!"
                    >
                      <label className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center sm:min-h-8 sm:min-w-8">
                        <span className="sr-only">Select {it.name}</span>
                        <input
                          type="checkbox"
                          className="size-4 accent-primary"
                          checked={checked}
                          onChange={() => toggleChecked(it.id)}
                        />
                      </label>
                      <Badge variant="outline" className={`${STAGE_BADGE} ${stageClass(it)}`}>
                        {it.type}
                      </Badge>
                      <div className="min-w-0">
                        <div className={ITEM_TITLE} title={it.name}>{it.name}</div>
                        <div className={ITEM_META}>
                          {ownerLabelOf(it)} · created {formatDate(it.createdAt)}
                          {it.description ? ` · ${it.description.slice(0, 60)}${it.description.length > 60 ? '…' : ''}` : ''}
                        </div>
                      </div>
                      <div className="flex gap-1.5">
                        <Button
                          size="icon-sm"
                          variant="outline"
                          className="text-success"
                          onClick={() => setConfirmReview({ ids: [it.id], approved: true, batch: false })}
                          disabled={reviewMut.isPending}
                          title="Approve"
                        >
                          ✓
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="outline"
                          className="text-destructive"
                          onClick={() => setConfirmReview({ ids: [it.id], approved: false, batch: false })}
                          disabled={reviewMut.isPending}
                          title="Reject"
                        >
                          ✗
                        </Button>
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          onClick={() => setSelectedItemId(it.id)}
                          title="View"
                        >
                          ↗
                        </Button>
                      </div>
                    </Card>
                  );
                })}
              </div>

              {/* Reason */}
              {(visiblePending.length > 0 || checkedIds.size > 0) && (
                <Field id="knowledge-review-reason" label="Review note (optional)">
                  {(props) => (
                    <Input
                      {...props}
                      value={reviewReason}
                      onChange={(e) => setReviewReason(e.target.value)}
                      placeholder="e.g. Approved per security review SR-2031"
                    />
                  )}
                </Field>
              )}
            </div>
          </SectionCard>
        </section>

        {/* Unified knowledge space */}
        <section className="panel">
          <SectionCard
            title="Unified Knowledge Space"
            count={`/ ${filteredApproved.length} ${statusFilter === 'ALL' ? 'items' : statusFilter.toLowerCase()}`}
          >
            <div className="kb-toolbar mb-3 flex flex-wrap items-end gap-3">
              <Field id="knowledge-search" label="Search library">
                {(props) => (
                  <Input
                    {...props}
                    className="max-w-xs flex-none rounded-sm border-input bg-background px-2.5 py-1 text-sm"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search title, description, type…"
                  />
                )}
              </Field>
              <Field id="knowledge-status-filter" label="Status">
                {(props) => (
                  <Select
                    {...props}
                    className="w-auto!"
                    value={statusFilter}
                    onChange={(e) =>
                      setStatusFilter(e.target.value as 'ALL' | 'APPROVED' | 'PENDING' | 'RETIRED')
                    }
                  >
                    <option value="ALL">ALL</option>
                    <option value="APPROVED">APPROVED</option>
                    <option value="PENDING">PENDING</option>
                    <option value="RETIRED">RETIRED</option>
                  </Select>
                )}
              </Field>
              <Field id="knowledge-sensitivity-filter" label="Sensitivity">
                {(props) => (
                  <Select
                    {...props}
                    className="w-auto!"
                    value={sensitivityFilter}
                    onChange={(e) =>
                      setSensitivityFilter(
                        e.target.value as 'ALL' | 'PUBLIC' | 'INTERNAL' | 'RESTRICTED',
                      )
                    }
                  >
                    <option value="ALL">ALL</option>
                    <option value="PUBLIC">PUBLIC</option>
                    <option value="INTERNAL">INTERNAL</option>
                    <option value="RESTRICTED">RESTRICTED</option>
                  </Select>
                )}
              </Field>
              <span className="text-xs leading-[18px] text-muted-foreground">{approved.length} total</span>
            </div>

            {/* Split only while the panel is full-page width (lg–xl). Once the
                outer grid halves the panel at xl the detail pane stacks below the
                list, so titles keep a readable column instead of a sliver. */}
            <div className="kb-layout grid gap-3 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] xl:grid-cols-1">
              <div
                role="region"
                aria-label="Unified knowledge library"
                tabIndex={0}
                className="unified-list grid min-w-0 content-start gap-2"
              >
                {!itemsError && filteredApproved.length === 0 && !selectedItemId && (
                  <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                    {approved.length === 0 && statusFilter === 'APPROVED' && sensitivityFilter === 'ALL' && !search.trim()
                      ? 'No approved knowledge yet.'
                      : 'No items match your filters.'}
                  </div>
                )}
                {filteredApproved.map((it) => {
                  const isActive = selectedItemId === it.id;
                  return (
                    <button
                      key={it.id}
                      type="button"
                      className={`kitem selectable flex w-full min-w-0 cursor-pointer flex-col gap-1.5 rounded-lg border border-border bg-card p-3 text-left transition-colors hover:border-ring hover:bg-card ${
                        isActive ? 'active border-primary! ring-2 ring-primary' : 'ring-1 ring-foreground/10'
                      }`}
                      // Selecting an item only reveals it in the detail pane; it
                      // does not toggle back off, so aria-pressed would claim a
                      // state this control never has. The name carries the
                      // context a screen reader needs to tell rows apart.
                      aria-label={`Inspect ${it.name} (${it.type}, ${formatVersion(it.currentVersion)})`}
                      onClick={() => setSelectedItemId(it.id)}
                    >
                      {/* Badge and title share the first row; attribution,
                          date and sensitivity get the full row below so no
                          fixed-width badge can squeeze the title into a
                          character-wide column. */}
                      <div className="flex min-w-0 items-center gap-2">
                        <Badge
                          variant="outline"
                          className={`${STAGE_BADGE} ${stageClass(it)} shrink-0 whitespace-nowrap`}
                        >
                          {it.type}
                        </Badge>
                        <span className={`${ITEM_TITLE} min-w-0 flex-1`} title={it.name}>{it.name}</span>
                      </div>
                      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                        <span className={`${ITEM_META} min-w-0`}>
                          {formatVersion(it.currentVersion)} · {ownerLabelOf(it)} · created {formatDate(it.createdAt)}
                        </span>
                        <span className="ml-auto shrink-0 text-xs leading-[18px] tracking-normal whitespace-nowrap text-muted-foreground normal-case">
                          {it.sensitivity}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="kb-detail min-w-0 rounded-lg border border-border bg-muted/30 p-3 ring-1 ring-foreground/5">
                {!selected && (
                  <div className="text-xs leading-relaxed text-muted-foreground">
                    <div className="ttl mb-1.5 text-sm font-semibold text-foreground">
                      Select a knowledge item
                    </div>
                    Pick any approved entry on the left to inspect its content, lineage and access scope. Items in the unified
                    library are versioned, signed and indexed across the entire fleet.
                  </div>
                )}
                {selected && (
                  <>
                    <div className="ttl break-words wrap-anywhere text-sm leading-[22px] font-semibold text-foreground">
                      {selected.name}
                    </div>
                    <div className="meta mt-2 mb-2 flex flex-wrap items-center gap-2 text-xs leading-[18px] text-muted-foreground">
                      <Badge variant="outline" className={`${STAGE_BADGE} ${stageClass(selected)}`}>
                        {selected.type}
                      </Badge>
                      <Badge variant="outline">{selected.status}</Badge>
                      <span>
                        {formatVersion(selected.currentVersion)} · {ownerLabelOf(selected)} · created{' '}
                        {formatDate(selected.createdAt)} · {selected.sensitivity}
                      </span>
                    </div>
                    {selected.type === 'WORKFLOW' ? (
                      <Tabs
                        value={viewMode}
                        onValueChange={(next) => setViewMode(String(next) === 'yaml' ? 'yaml' : 'md')}
                        className="mb-2"
                      >
                        <TabsList variant="line">
                          <TabsTrigger value="md">Markdown</TabsTrigger>
                          <TabsTrigger value="yaml">YAML</TabsTrigger>
                        </TabsList>
                        <TabsContent value="md">
                          <div className={DETAIL_CONTENT}>
                            {selected.description || '(no description)'}
                          </div>
                        </TabsContent>
                        <TabsContent value="yaml">
                          <div className={DETAIL_CONTENT}>
                            <pre className="m-0 text-xs whitespace-pre-wrap">
                              {yamlQuery.isLoading ? 'Loading YAML…' : yamlQuery.data || '(no YAML available)'}
                            </pre>
                          </div>
                        </TabsContent>
                      </Tabs>
                    ) : (
                      <div className={DETAIL_CONTENT}>
                        {selected.description || '(no description)'}
                      </div>
                    )}
                    <div className="actions mt-3 flex flex-wrap gap-2">
                      {selected.status === 'APPROVED' && (
                        <>
                          <Button variant="outline" onClick={() => setConfirmingPromote(true)}>
                            ⤴ Promote
                          </Button>
                          <Button variant="outline" onClick={() => setConfirmingRetire(true)}>
                            🗑 Retire
                          </Button>
                        </>
                      )}
                      <Button variant="outline" onClick={openEdit}>
                        <span aria-hidden="true">✎</span> Edit
                      </Button>
                      <Button
                        variant="outline"
                        aria-expanded={showVersions}
                        onClick={() => setShowVersions((value) => !value)}
                      >
                        <span aria-hidden="true">🕘</span> Version History
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => navigator.clipboard?.writeText(selected.id)}
                      >
                        ⧉ Copy ID
                      </Button>
                      <Button variant="outline" onClick={() => setSelectedItemId(null)}>
                        Close
                      </Button>
                    </div>
                    {showVersions && (
                      <div
                        className="mt-3 border-t border-border pt-3"
                        data-testid="knowledge-versions"
                      >
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <strong className="text-sm leading-[22px] font-semibold text-foreground">
                            Version History
                          </strong>
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => setShowVersions(false)}
                          >
                            Close history
                          </Button>
                        </div>
                        {versionsQuery.isLoading && (
                          <div className="text-xs text-muted-foreground">Loading versions…</div>
                        )}
                        {versionsQuery.error && (
                          <div role="alert" className="text-xs text-destructive">
                            {apiErrorMessage(versionsQuery.error, 'Failed to load versions.')}
                          </div>
                        )}
                        {!versionsQuery.isLoading && !versionsQuery.error
                          && (versionsQuery.data?.length ?? 0) === 0 && (
                            <div className="text-xs text-muted-foreground">
                              No versions recorded yet.
                            </div>
                          )}
                        <ol className="m-0 grid list-none gap-2 p-0">
                          {(versionsQuery.data ?? []).map((version) => (
                            <li
                              key={version.id ?? version.version}
                              className="rounded-md border border-border bg-card p-2 text-xs leading-[18px] text-card-foreground"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono font-semibold">
                                  {formatVersion(version.version)}
                                </span>
                                <Badge variant="outline">{version.status}</Badge>
                                <span className="ml-auto text-muted-foreground">
                                  {formatDate(version.createdAt)}
                                </span>
                              </div>
                              {(version.yamlContent || version.content) && (
                                <pre className="mt-1.5 max-h-24 overflow-auto rounded bg-muted/50 p-2 text-[11px] whitespace-pre-wrap">
                                  {version.yamlContent || version.content}
                                </pre>
                              )}
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          </SectionCard>
        </section>
      </div>

      {/* ---------- Edit modal ---------- */}
      {editingOpen && selected && (
        <div
          className="modal-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          onClick={() => setEditingOpen(false)}
        >
          <div
            ref={editDialog.dialogRef}
            tabIndex={-1}
            className="modal-dialog w-full max-w-lg max-h-[85vh] overflow-y-auto rounded-[10px] border border-border bg-card p-5 text-card-foreground ring-1 ring-foreground/10"
            role="dialog"
            aria-modal="true"
            aria-label="Edit Knowledge"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg leading-[26px] font-semibold text-foreground">
              Edit {selected.name}
            </h3>
            <p className="mt-1 mb-3 text-xs leading-[18px] text-muted-foreground">
              Saving creates a new revision and returns the item to Pending review.
            </p>
            <form onSubmit={submitEdit} className="grid gap-3">
              <Field id="knowledge-edit-description" label="Description">
                {(props) => (
                  <Textarea
                    {...props}
                    ref={editDialog.initialFocusRef}
                    value={editForm.description}
                    onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                    rows={2}
                    className="min-h-16 resize-y rounded-sm border-input bg-transparent text-sm"
                  />
                )}
              </Field>
              <Field id="knowledge-edit-content" label="Content">
                {(props) => (
                  <Textarea
                    {...props}
                    value={editForm.content}
                    onChange={(e) => setEditForm({ ...editForm, content: e.target.value })}
                    rows={6}
                    placeholder="Body, code, instructions…"
                    className="min-h-28 resize-y rounded-sm border-input bg-transparent font-mono text-sm"
                  />
                )}
              </Field>
              {selected.type === 'WORKFLOW' && (
                <Field id="knowledge-edit-yaml" label="YAML content">
                  {(props) => (
                    <Textarea
                      {...props}
                      value={editForm.yamlContent || yamlQuery.data || ''}
                      onChange={(e) => setEditForm({ ...editForm, yamlContent: e.target.value })}
                      rows={6}
                      placeholder="steps: …"
                      className="min-h-28 resize-y rounded-sm border-input bg-transparent font-mono text-sm"
                    />
                  )}
                </Field>
              )}
              {editError && (
                <div role="alert" className="text-sm leading-[22px] text-destructive">
                  {editError}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setEditingOpen(false)}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={editMut.isPending}>
                  {editMut.isPending ? 'Saving…' : 'Save Changes'}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ---------- Review confirm dialog ---------- */}
      {confirmReview && (
        <div
          className="modal-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          onClick={() => setConfirmReview(null)}
        >
          <div
            ref={reviewDialog.dialogRef}
            tabIndex={-1}
            className="modal-dialog w-full max-w-md max-h-[80vh] overflow-y-auto rounded-[10px] border border-border bg-card p-5 text-card-foreground ring-1 ring-foreground/10"
            role="dialog"
            aria-modal="true"
            aria-label="Confirm Review"
            onClick={(e) => e.stopPropagation()}
          >
            {/* The dialog declares its own C 18/26 title and 14/22 body; the
                legacy unlayered `.modal-dialog h3/p` rules are retired. */}
            <h3 className="text-lg leading-[26px] font-semibold text-foreground">Confirm Review</h3>
            {confirmReview.approved ? (
              <p className="mt-2 text-sm leading-[22px] text-muted-foreground">
                You are about to <strong className="text-foreground">approve</strong> {confirmReview.ids.length} item(s).
                They will be published to the unified knowledge library.
              </p>
            ) : (
              <p className="mt-2 text-sm leading-[22px] text-muted-foreground">
                You are about to <strong className="text-foreground">reject</strong> {confirmReview.ids.length} item(s).
                They will be returned to the submitting agent.
              </p>
            )}
            {reviewReason && (
              <div className="approval-reason-preview mt-2 rounded-sm bg-muted p-2 text-xs leading-[18px] text-muted-foreground">
                Reason: {reviewReason}
              </div>
            )}
            <div className="modal-actions mt-4 flex justify-end gap-2">
              <Button
                variant={confirmReview.approved ? 'default' : 'destructive'}
                onClick={handleConfirmReview}
                disabled={reviewMut.isPending || batchMut.isPending}
              >
                {reviewMut.isPending || batchMut.isPending
                  ? 'Processing...'
                  : confirmReview.approved
                    ? 'Confirm Approve'
                    : 'Confirm Reject'}
              </Button>
              {/* C11: a destructive confirmation initially focuses the safe exit. */}
              <Button
                ref={reviewDialog.initialFocusRef}
                variant="outline"
                onClick={() => setConfirmReview(null)}
              >
                Cancel
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* ---------- Promote confirm dialog (shared, Task 10) ---------- */}
      <ConfirmDialog
        open={confirmingPromote && selected !== null}
        title="Confirm Promote"
        message={
          <>
            You are about to <strong>promote</strong> {selected?.name} ({formatVersion(selected?.currentVersion)}). It will
            leave the approved library and move up the promotion path.
          </>
        }
        onConfirm={handleConfirmPromote}
        onCancel={() => setConfirmingPromote(false)}
      />

      <ConfirmDialog
        open={confirmingRetire && selected !== null}
        title="Retire this knowledge item?"
        message={
          <>
            Retire <strong>{selected?.name}</strong>? It stops reaching agents and query_knowledge,
            and leaves the approved library.
          </>
        }
        danger
        onConfirm={() => {
          if (selected) retireMut.mutate(selected.id);
        }}
        onCancel={() => setConfirmingRetire(false)}
      />

      {/* ---------- Submit modal ---------- */}
      {showSubmit && (
        <>
          <div
            className="knowledge-pop-scrim open fixed inset-0 z-40 bg-black/50 backdrop-blur-sm opacity-100 pointer-events-auto"
            onClick={() => setShowSubmit(false)}
          />
          <div
            // `.knowledge-pop` is the E2E/unit hook. The token utilities are
            // the dialog's only surface; `transform-none` keeps Tailwind's
            // translate as the single centring transform.
            className="knowledge-pop open fixed top-1/2 left-1/2 z-50 flex max-h-[85vh] w-[min(560px,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 transform-none flex-col overflow-hidden rounded-[10px] border border-border bg-card text-card-foreground opacity-100 pointer-events-auto ring-1 ring-foreground/10"
            ref={submitDialog.dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Submit New Knowledge"
          >
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
              <strong className="text-sm leading-[22px] font-semibold text-foreground">Submit New Knowledge</strong>
              <span className="ml-auto text-xs leading-[18px] text-muted-foreground">
                Stored as <em>Pending</em> — a human must approve it before agents can use it.
              </span>
              <Button variant="ghost" size="icon-sm" onClick={() => setShowSubmit(false)} className="ml-1.5" aria-label="Close submit form">
                ✕
              </Button>
            </div>
            <form onSubmit={submitNew} className="grid gap-3 overflow-auto p-4">
              <Field id="knowledge-title" label="Title" error={titleError}>
                {(props) => (
                  <Input
                    {...props}
                    ref={submitDialog.initialFocusRef}
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="e.g. PR Review Checklist v2"
                  />
                )}
              </Field>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field id="knowledge-type" label="Type">
                  {(props) => (
                    <Select
                      {...props}
                      value={form.type}
                      onChange={(e) => setForm({ ...form, type: e.target.value as KnowledgeType })}
                    >
                      <option value="SKILL">Skill</option>
                      <option value="SCRIPT">Script</option>
                      <option value="PROMPT">Prompt</option>
                      <option value="TOOL">Tool</option>
                      <option value="TEMPLATE">Template</option>
                      <option value="GUIDELINE">Guideline</option>
                      <option value="WORKFLOW">Workflow</option>
                      <option value="SPEC">Spec</option>
                    </Select>
                  )}
                </Field>
                <Field id="knowledge-sensitivity" label="Sensitivity">
                  {(props) => (
                    <Select
                      {...props}
                      value={form.sensitivity}
                      onChange={(e) => setForm({ ...form, sensitivity: e.target.value as CreateKnowledgeRequest['sensitivity'] })}
                    >
                      <option value="PUBLIC">Public</option>
                      <option value="INTERNAL">Internal</option>
                      <option value="CONFIDENTIAL">Confidential</option>
                      <option value="RESTRICTED">Restricted</option>
                    </Select>
                  )}
                </Field>
              </div>
              <Field id="knowledge-description" label="Description" error={descriptionError}>
                {(props) => (
                  <Textarea
                    {...props}
                    value={form.description}
                    onChange={(e) => setForm({ ...form, description: e.target.value })}
                    rows={2}
                    placeholder="Plain-language summary"
                    className="min-h-16 resize-y rounded-sm border-input bg-transparent text-sm"
                  />
                )}
              </Field>
              <Field id="knowledge-content" label="Content">
                {(props) => (
                  <Textarea
                    {...props}
                    value={form.content}
                    onChange={(e) => setForm({ ...form, content: e.target.value })}
                    rows={6}
                    placeholder="Body, code, instructions…"
                    className="min-h-32 resize-y rounded-sm border-input bg-transparent font-mono text-sm"
                  />
                )}
              </Field>
              {/* One alert for whichever error just happened. Field errors keep
                  their own aria-describedby message (no role), so the live
                  announcement happens exactly once; the alert mirror is
                  visually hidden when the field itself already shows it. */}
              {formError && (
                <div
                  role="alert"
                  className={submitError ? 'text-sm leading-[22px] text-destructive' : 'sr-only'}
                >
                  {formError}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setShowSubmit(false)}>
                  Cancel
                </Button>
                <Button type="submit" disabled={createMut.isPending}>
                  {createMut.isPending ? 'Submitting…' : 'Submit for Review'}
                </Button>
              </div>
            </form>
          </div>
        </>
      )}

      {/* ---------- Toast ---------- */}
      {toast && (
        <div
          role="status"
          className="fixed right-6 bottom-6 z-[200] rounded-lg border border-primary/40 bg-card px-3.5 py-2.5 text-xs text-card-foreground shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
