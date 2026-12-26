import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GraduationCap } from 'lucide-react';
import {
  createMemoryEntity,
  getMemoryEntity,
  listMemoryAssertions,
  listMemoryEntities,
  listMemoryFacts,
  listMemoryProposals,
  listMemoryRelations,
  patchMemoryEntity,
  retireMemoryFact,
  decideMemoryProposal,
  type CreateMemoryEntityRequest,
  type MemoryEntityStatus,
  type MemoryEntityView,
  type MemoryFactStatus,
  type MemoryFactView,
  type MemoryProposalDecision,
  type MemoryProposalView,
  type MemorySensitivity,
} from '../api/memory';
import { dismissLesson, listLessons, verifyLesson } from '../api/lessons';
import { queryKeys } from '../api/queryKeys';
import { apiErrorMessage } from '../api/operatorSession';
import { listAgents } from '../api/agents';
import { presentError } from '../api/errorPresentation';
import ErrorNotice from '../components/ErrorNotice';
import { StateNotice } from '../components/StateNotice';
import { StatusBadge } from '../components/StatusBadge';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CopyReferenceButton } from '../components/TechnicalReference';
import { PageHeader } from '../components/layout/PageHeader';
import { VaultHealthNotice } from '../components/VaultHealthNotice';
import { EmptyState } from '../components/layout/EmptyState';
import { SectionCard } from '../components/layout/SectionCard';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Card } from '../components/ui/card';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { Select } from '../components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { agentRef } from '../utils/reference';

/**
 * The memory operator page (spec C1/C2, F11).
 *
 * Two reads carry the whole surface: the entity list (filtered by lifecycle
 * status, so a PENDING entity proposal is visible) and the proposal inbox (the
 * same PENDING rows Aria proposes in the conversation). A PENDING row opens
 * through the operator review read (`status=PENDING`, spec :309-313), so the
 * operator can see the very entity they are being asked to approve. Every
 * mutation goes through the operator-only memory route, so a 401/403 renders the
 * operator-session notice — never an empty list, which would claim there is
 * nothing to decide.
 *
 * Wave 2 C (Task 14): the status filters are the shared `Tabs` (roving focus,
 * `aria-selected`), the create form composes the shared `Field`/`Select`, the
 * results are C tables, and the hand-rolled create dialog is a contained
 * aria-modal (initial focus, Tab trap, opener restore, top-of-stack Escape).
 * The `.memory-page`/`.data-table` hooks stay for the E2E specs until the
 * cleanup owner retires their CSS.
 */

const ENTITY_PAGES: Array<{ status: MemoryEntityStatus; label: string }> = [
  { status: 'ACTIVE', label: 'Active' },
  { status: 'PENDING', label: 'Pending' },
];

const PROPOSAL_PAGES: Array<{ status: MemoryFactStatus; label: string }> = [
  { status: 'PENDING', label: 'Pending' },
  { status: 'ACTIVE', label: 'Active' },
  { status: 'RETIRED', label: 'Retired' },
];

/**
 * Decision-lesson filters. The engine has three stored statuses (CANDIDATE,
 * VERIFIED, DISMISSED); PROMOTED is the VERIFIED subset whose memoryFactId links
 * it into governed memory, so that tab reads VERIFIED and narrows client-side.
 */
type LessonFilter = 'ALL' | 'CANDIDATE' | 'VERIFIED' | 'PROMOTED' | 'DISMISSED';

const LESSON_PAGES: Array<{ value: LessonFilter; label: string; aria: string }> = [
  { value: 'ALL', label: 'All', aria: 'All lessons' },
  { value: 'CANDIDATE', label: 'Candidates', aria: 'Candidate lessons' },
  { value: 'VERIFIED', label: 'Verified', aria: 'Verified lessons' },
  { value: 'PROMOTED', label: 'Promoted', aria: 'Promoted lessons' },
  { value: 'DISMISSED', label: 'Dismissed', aria: 'Dismissed lessons' },
];

function formatTimestamp(iso: string | null): string {
  if (!iso) return 'unknown';
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? iso : new Date(parsed).toLocaleString();
}

/**
 * The server's page cap for both reads on this page. Neither response carries a
 * total — `GET /entities` and the global `GET /proposals?status=` both answer a
 * bare array — and neither read is given a limit here, so the server applies its
 * own default: `MemoryController.DEFAULT_LIST_LIMIT` (50) for the entity list and
 * `MemoryProposalService.INBOX_LIMIT` (50) for the proposal inbox.
 *
 * A full page is therefore the only evidence this page has that more rows may
 * exist, and the length of that page is NOT a total (final review Minor 4).
 */
const LIST_PAGE_CAP = 50;

/**
 * A count that never claims more than the read proved: a page shorter than the
 * cap was the whole set, so its length is the count; a full page may be a slice,
 * so it is reported as "at least" this many. Nothing here invents a total the
 * backend does not return.
 */
function countLabel(length: number, noun: string): string {
  return length >= LIST_PAGE_CAP
    ? `showing ${length} of at least ${length} ${noun}`
    : `${length} ${noun}`;
}

function proposalTitle(proposal: MemoryProposalView): string {
  switch (proposal.subjectType) {
    case 'ENTITY':
      return 'New entity';
    case 'RELATION':
      return 'New relation';
    default:
      return 'New fact';
  }
}

/**
 * The proposal's key label, never its storage id. A proposal the extraction has
 * not keyed yet is a real state (partial data); naming its UUID would present a
 * machine identifier the operator cannot act on as if it were a name.
 */
function proposalKeyLabel(proposal: MemoryProposalView): string {
  const key = proposal.factKey?.trim();
  if (key) return key;
  const predicate = proposal.predicate?.trim();
  if (predicate) return predicate;
  return 'Unknown key';
}

/** The human handle for a proposal in the decision confirmation — never its id. */
function proposalLabel(proposal: MemoryProposalView): string {
  const key = proposal.factKey?.trim();
  if (key) return key;
  const predicate = proposal.predicate?.trim();
  if (predicate) return predicate;
  const value = proposal.valueText?.trim();
  if (value) return value;
  return 'this proposal';
}

/** The human name of an entity; a blank name reads as unnamed, never as its id. */
function entityNameLabel(entity: MemoryEntityView | null | undefined): string {
  const name = entity?.displayName?.trim();
  return name ? name : 'Unnamed entity';
}

/** The retired-entity confirmation handle: a real name, else the canonical key. */
function retireEntityLabel(entity: MemoryEntityView): string {
  const name = entity.displayName?.trim();
  if (name) return name;
  const key = entity.canonicalKey?.trim();
  return key ? key : 'this entity';
}

const PILL_BASE =
  'inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide ring-1';

function statusPill(status: string | null): string {
  if (status === 'ACTIVE') {
    return `${PILL_BASE} pill ok bg-success/10 text-success ring-success/30`;
  }
  if (status === 'PENDING') {
    return `${PILL_BASE} pill warn bg-warning/10 text-warning ring-warning/30`;
  }
  return `${PILL_BASE} pill dim bg-muted text-muted-foreground ring-border`;
}

// C table anatomy. `.data-table` remains a stable E2E hook with no paint; the
// header/border/typography live in these token utilities. The row keeps a
// ≥48px compact height via the cell padding.
const TH_CLASS =
  'border-b border-border bg-muted/40 px-3.5 py-2.5 text-left text-xs leading-[18px] font-medium tracking-normal normal-case text-muted-foreground';
const TD_CLASS =
  'border-b border-border px-3.5 py-3 text-sm leading-[22px] align-middle text-foreground';

// Shared `Tabs` label rows keep the C 44px touch target on a narrow/coarse
// pointer and the 32px desktop control height (C11 / Task 02 ruling).
const TAB_CLASS = 'min-h-11 sm:min-h-8';

/**
 * D4: an agent memory entity's canonical key is `agent:<uuid>` — harness
 * vocabulary, not operator copy. The id is pulled out for the Copy-reference
 * payload; the surface renders the roster name (or the neutral "Agent").
 */
const AGENT_CANONICAL_KEY =
  /^agent:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function agentIdOfCanonicalKey(key: string): string | null {
  return AGENT_CANONICAL_KEY.exec(key.trim())?.[1] ?? null;
}

const EMPTY_FORM: CreateMemoryEntityRequest = {
  kind: 'PERSON',
  canonicalKey: '',
  displayName: '',
  sensitivity: 'INTERNAL',
};

type MemorySection = 'entities' | 'relations' | 'facts' | 'assertions' | 'lessons';

const MEMORY_SECTIONS: Array<{ value: MemorySection; label: string }> = [
  { value: 'entities', label: 'Entities' },
  { value: 'relations', label: 'Relations' },
  { value: 'facts', label: 'Facts' },
  { value: 'assertions', label: 'Assertions' },
  { value: 'lessons', label: 'Lessons Learned' },
];

// Valid backend entity kinds for the operator create flow.
const ENTITY_KINDS = [
  'PERSON',
  'PROJECT',
  'SYSTEM',
  'WORKFLOW',
  'CONCEPT',
  'TOOL',
  'ORGANIZATION',
] as const;

// ---------- aria-modal containment (hand-rolled create dialog) ---------- //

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
 */
const openDialogs: object[] = [];

/**
 * The local modal contract for the hand-rolled create dialog: focus the
 * declared initial target (or the first control) on open, trap Tab/Shift+Tab
 * inside, restore the opener on close, and let only the topmost dialog consume
 * Escape. `ConfirmDialog` keeps its own tested inline containment.
 */
function useDialogContainment<T extends HTMLElement = HTMLElement>(
  open: boolean,
  onDismiss: () => void,
) {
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

export function MemoryPage() {
  const queryClient = useQueryClient();

  const [entityStatus, setEntityStatus] = useState<MemoryEntityStatus>('ACTIVE');
  const [proposalStatus, setProposalStatus] = useState<MemoryFactStatus>('PENDING');
  const [lessonFilter, setLessonFilter] = useState<LessonFilter>('ALL');
  const [section, setSection] = useState<MemorySection>('entities');
  const [search, setSearch] = useState('');
  const searchTerm = search.trim();
  // The selected id AND the review status it was opened with. Deriving the status
  // from the current tab's list meant a tab change dropped `status=PENDING`, the
  // detail re-read fail-closed and the open panel said "Failed to load this
  // entity". The read belongs to the selection, not to the tab showing now.
  const [selection, setSelection] = useState<{
    id: string;
    reviewStatus: 'PENDING' | undefined;
  } | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [form, setForm] = useState<CreateMemoryEntityRequest>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [retireTarget, setRetireTarget] = useState<MemoryEntityView | null>(null);
  const [retireFactTarget, setRetireFactTarget] = useState<MemoryFactView | null>(null);
  const [pendingDecision, setPendingDecision] = useState<{
    proposal: MemoryProposalView;
    decision: MemoryProposalDecision;
  } | null>(null);

  const entitiesQuery = useQuery({
    queryKey: ['memory-entities', entityStatus, searchTerm],
    queryFn: () => listMemoryEntities({
      status: entityStatus,
      ...(searchTerm ? { q: searchTerm } : {}),
    }),
  });
  const proposalsQuery = useQuery({
    queryKey: ['memory-proposals', proposalStatus],
    queryFn: () => listMemoryProposals(proposalStatus),
  });
  const relationsQuery = useQuery({
    queryKey: ['memory-relations', searchTerm],
    queryFn: () => listMemoryRelations({
      status: 'ACTIVE',
      ...(searchTerm ? { q: searchTerm } : {}),
    }),
    enabled: section === 'relations',
  });
  const factsQuery = useQuery({
    queryKey: ['memory-facts', searchTerm],
    queryFn: () => listMemoryFacts({
      status: 'ACTIVE',
      ...(searchTerm ? { q: searchTerm } : {}),
    }),
    enabled: section === 'facts',
  });
  const assertionsQuery = useQuery({
    queryKey: ['memory-assertions', searchTerm],
    queryFn: () => listMemoryAssertions(searchTerm ? { q: searchTerm } : {}),
    enabled: section === 'assertions',
  });

  const lessonStatusParam =
    lessonFilter === 'ALL' ? undefined : lessonFilter === 'PROMOTED' ? 'VERIFIED' : lessonFilter;
  const lessonsQuery = useQuery({
    queryKey: [...queryKeys.lessons, lessonFilter],
    queryFn: () => listLessons(undefined, lessonStatusParam),
  });

  // D4: the roster is the only source of agent names. A failed read leaves the
  // neutral fallback in place; it never prints the uuid as a substitute.
  const { data: agents } = useQuery({
    queryKey: ['agents'],
    queryFn: listAgents,
  });

  const agentNameById = useMemo(
    () => new Map((agents ?? []).map((a) => [a.id, a.name])),
    [agents],
  );

  const entities = useMemo(() => entitiesQuery.data ?? [], [entitiesQuery.data]);
  const proposals = useMemo(() => proposalsQuery.data ?? [], [proposalsQuery.data]);
  const relations = useMemo(() => relationsQuery.data ?? [], [relationsQuery.data]);
  const facts = useMemo(() => factsQuery.data ?? [], [factsQuery.data]);
  const assertions = useMemo(() => assertionsQuery.data ?? [], [assertionsQuery.data]);
  const entityNameById = useMemo(
    () => new Map(entities.map((entity) => [
      entity.id,
      entity.displayName?.trim() || entity.canonicalKey,
    ])),
    [entities],
  );
  const entityLabel = (id: string) => entityNameById.get(id) ?? id;
  // PROMOTED has no stored status: it is the VERIFIED lessons linked into memory.
  const lessons = useMemo(() => {
    const rows = lessonsQuery.data ?? [];
    const needle = searchTerm.toLowerCase();
    const searched = needle
      ? rows.filter((row) =>
          [row.ruleSummary, row.domain, row.userDecision, row.userComment ?? '']
            .some((value) => value.toLowerCase().includes(needle)))
      : rows;
    return lessonFilter === 'PROMOTED'
      ? searched.filter((row) => row.memoryFactId !== null)
      : searched;
  }, [lessonsQuery.data, lessonFilter, searchTerm]);

  const displayCanonicalKey = (key: string): string => {
    const agentId = agentIdOfCanonicalKey(key);
    if (!agentId) return key;
    return agentNameById.get(agentId) ?? 'Agent';
  };

  // A PENDING row is review material: it opens through the operator review read,
  // which asks for `status=PENDING` explicitly. An ACTIVE row keeps the
  // fail-closed default read (no params at all). Both the id and the status are
  // part of the query key, so a cached ACTIVE-shaped read can never answer a
  // PENDING selection of the same id, or vice versa.
  const selectedEntityId = selection?.id ?? null;
  const selectedReviewStatus = selection?.reviewStatus;

  const detailQuery = useQuery({
    queryKey: ['memory-entity', selectedEntityId, selectedReviewStatus ?? 'DEFAULT'],
    queryFn: () => getMemoryEntity(selectedEntityId as string, selectedReviewStatus),
    enabled: selectedEntityId !== null,
  });

  const invalidateEntities = () => {
    queryClient.invalidateQueries({ queryKey: ['memory-entities'] });
  };
  const invalidateProposals = () => {
    queryClient.invalidateQueries({ queryKey: ['memory-proposals'] });
  };
  const invalidateLessons = () => {
    queryClient.invalidateQueries({ queryKey: queryKeys.lessons });
  };
  // Verify promotes a rule into governed memory, so the memory reads are stale
  // too; dismissal leaves memory untouched but both settle through one refresh.
  const refreshAfterLessonDecision = () => {
    invalidateLessons();
    invalidateEntities();
    invalidateProposals();
    queryClient.invalidateQueries({ queryKey: ['memory-entity'] });
  };

  const createMut = useMutation({
    mutationFn: createMemoryEntity,
    onSuccess: () => {
      invalidateEntities();
      setShowCreate(false);
      setForm(EMPTY_FORM);
      setFormError(null);
      setToast('Entity created');
    },
    onError: (err: unknown) => {
      // In the dialog, not on the page: the dialog stays open over it.
      setFormError(apiErrorMessage(err, 'The entity was not created — retry.'));
    },
  });

  const retireEntityMut = useMutation({
    mutationFn: (id: string) => patchMemoryEntity(id, { retire: true }),
    onSuccess: (changed) => {
      invalidateEntities();
      if (selectedEntityId === changed.id) setSelection(null);
      setRetireTarget(null);
      setToast('Entity retired');
    },
    onError: (err: unknown) => {
      setToast(apiErrorMessage(err, 'Retire failed — nothing changed.'));
    },
  });

  const retireFactMut = useMutation({
    mutationFn: (id: string) => retireMemoryFact(id, { sourceRef: 'dashboard' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['memory-entity'] });
      invalidateEntities();
      setRetireFactTarget(null);
      setToast('Fact retired');
    },
    onError: (err: unknown) => {
      setToast(apiErrorMessage(err, 'Retire failed — nothing changed.'));
    },
  });

  const decideMut = useMutation({
    mutationFn: (vars: { id: string; decision: MemoryProposalDecision }) =>
      decideMemoryProposal(vars.id, vars.decision),
    onSuccess: (_result, vars) => {
      invalidateProposals();
      invalidateEntities();
      setPendingDecision(null);
      setToast(vars.decision === 'APPROVE' ? 'Proposal approved' : 'Proposal rejected');
    },
    // The dialog stays open on failure so the operator can retry or cancel.
    onError: () => undefined,
  });

  const verifyLessonMut = useMutation({
    mutationFn: verifyLesson,
    onSuccess: () => setToast('Lesson verified and promoted'),
    onError: (err: unknown) => {
      setToast(apiErrorMessage(err, 'Verify failed — nothing changed.'));
    },
    onSettled: refreshAfterLessonDecision,
  });

  const dismissLessonMut = useMutation({
    mutationFn: dismissLesson,
    onSuccess: () => setToast('Lesson dismissed'),
    onError: (err: unknown) => {
      setToast(apiErrorMessage(err, 'Dismiss failed — nothing changed.'));
    },
    onSettled: refreshAfterLessonDecision,
  });

  // Escape closes the create dialog without submitting and without losing the
  // typed values; Cancel does the same. The kind input owns initial focus.
  const createDialog = useDialogContainment<HTMLElement>(showCreate, () => {
    setShowCreate(false);
  });

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(timer);
  }, [toast]);

  const submitCreate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.kind.trim()) {
      setFormError('Kind is required');
      return;
    }
    if (!form.canonicalKey.trim()) {
      setFormError('Canonical key is required');
      return;
    }
    if (!form.displayName.trim()) {
      setFormError('Display name is required');
      return;
    }
    setFormError(null);
    createMut.mutate(form);
  };

  const detail = detailQuery.data;
  // A failed decision is reported inside the confirmation dialog that caused it,
  // never in the inbox behind that dialog's overlay.
  const decideFailure = decideMut.error;

  return (
    <div className="view-zone memory-page mx-auto max-w-[1400px] space-y-4 p-4 pb-24" data-view="memory">
      <PageHeader
        title="Memory"
        description="Governed long-term memory — entities, facts and the proposals awaiting your decision."
        actions={
          <>
            <Button
              variant="outline"
              onClick={() => {
                invalidateEntities();
                invalidateProposals();
                invalidateLessons();
              }}
            >
              ↻ Refresh
            </Button>
            <Button
              onClick={() => {
                setShowCreate(true);
              }}
            >
              + New Entity
            </Button>
          </>
        }
      />

      {/* M2: the verified vault's real state, not just a line in raw tool JSON. */}
      <VaultHealthNotice scope="memory" />

      {entitiesQuery.error && (
        <ErrorNotice
          presented={presentError(entitiesQuery.error, 'Failed to load memory entities.')}
        />
      )}
      {proposalsQuery.error && (
        <ErrorNotice
          presented={presentError(proposalsQuery.error, 'Failed to load memory proposals.')}
        />
      )}

      <div className="rounded-lg border border-border bg-card p-3">
        <Field id="memory-search" label="Search memory">
          {(props) => (
            <Input
              {...props}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search entities, relations, facts, assertions…"
              className="max-w-md"
            />
          )}
        </Field>
      </div>

      <Tabs
        value={section}
        onValueChange={(next) => setSection(String(next) as MemorySection)}
      >
        <TabsList aria-label="Memory sections" className="max-w-full overflow-x-auto">
          {MEMORY_SECTIONS.map((entry) => (
            <TabsTrigger key={entry.value} value={entry.value} className={TAB_CLASS}>
              {entry.label}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="entities" className="grid gap-4">
      {/* ---------- Entities ---------- */}
      <SectionCard
        title="Entities"
        count={entitiesQuery.error ? '/ unavailable' : `/ ${countLabel(entities.length, entityStatus.toLowerCase())}`}
      >
        <Tabs
          value={entityStatus}
          onValueChange={(next) => {
            // The selection (and the read it opened with) outlives the tab:
            // only the list under it changes.
            setEntityStatus(String(next) as MemoryEntityStatus);
          }}
        >
          <TabsList aria-label="Entity status" className="mb-3 max-w-full overflow-x-auto">
            {ENTITY_PAGES.map((page) => (
              <TabsTrigger
                key={page.status}
                value={page.status}
                aria-label={`${page.label} entities`}
                className={TAB_CLASS}
              >
                {page.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value={entityStatus}>
            {entitiesQuery.isLoading && (
              <StateNotice kind="loading" title="Loading memory…" />
            )}
            {!entitiesQuery.isLoading && !entitiesQuery.error && entities.length === 0 && (
              <StateNotice
                kind="empty"
                title={
                  entityStatus === 'PENDING'
                    ? 'No pending entity proposals'
                    : 'No memory entities yet'
                }
                message={
                  entityStatus === 'PENDING'
                    ? 'Pending entities are the ones Aria proposed; decide them in the inbox below.'
                    : 'Aria proposes one when it learns something about you, and it appears here once you approve it.'
                }
              />
            )}
            {entities.length > 0 && (
              <div className="table-wrapper overflow-x-auto rounded-md border border-border">
                <table className="data-table w-full border-collapse text-sm" aria-label="Memory entities">
                  <thead>
                    <tr>
                      <th className={TH_CLASS}>Name</th>
                      <th className={TH_CLASS}>Canonical key</th>
                      <th className={TH_CLASS}>Kind</th>
                      <th className={TH_CLASS}>Status</th>
                      <th className={TH_CLASS}>Sensitivity</th>
                      <th className={TH_CLASS}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {entities.map((row) => {
                      const agentId = agentIdOfCanonicalKey(row.canonicalKey);
                      return (
                      <tr key={row.id}>
                        <td className={`${TD_CLASS} font-semibold`}>
                          {row.displayName?.trim() || 'Unnamed entity'}
                        </td>
                        <td className={`${TD_CLASS} font-mono text-xs text-muted-foreground`}>
                          <span className="inline-flex items-center gap-1.5">
                            {displayCanonicalKey(row.canonicalKey)}
                            {agentId && (
                              <CopyReferenceButton
                                variant="outline"
                                reference={agentRef(agentId, agentNameById.get(agentId))}
                              />
                            )}
                          </span>
                        </td>
                        <td className={TD_CLASS}>{row.kind}</td>
                        <td className={TD_CLASS}>
                          <span className={statusPill(row.status)}>{row.status ?? 'UNKNOWN'}</span>
                        </td>
                        <td className={TD_CLASS}>{row.sensitivity ?? '—'}</td>
                        <td className={TD_CLASS}>
                          <div className="flex min-h-11 items-center justify-end gap-1.5 sm:min-h-0">
                            {/* A PENDING row opens through the operator review
                                read (`status=PENDING`, spec :309-313, review
                                finding M2): the operator cannot approve what
                                they cannot see. Retire stays ACTIVE-only —
                                approving is the only way out of PENDING. */}
                            {(row.status === 'ACTIVE' || row.status === 'PENDING') && (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  setSelection({
                                    id: row.id,
                                    reviewStatus: row.status === 'PENDING' ? 'PENDING' : undefined,
                                  })
                                }
                              >
                                Open
                              </Button>
                            )}
                            {row.status === 'ACTIVE' && (
                              <Button
                                size="sm"
                                variant="destructive"
                                aria-label={`Retire entity ${row.displayName?.trim() || row.canonicalKey}`}
                                onClick={() => setRetireTarget(row)}
                              >
                                Retire
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </SectionCard>

      {/* ---------- Proposal inbox ---------- */}
      <SectionCard
        title="Proposal Inbox"
        count={proposalsQuery.error ? '/ unavailable' : `/ ${countLabel(proposals.length, proposalStatus.toLowerCase())}`}
      >
        <Tabs
          value={proposalStatus}
          onValueChange={(next) => setProposalStatus(String(next) as MemoryFactStatus)}
        >
          <TabsList aria-label="Proposal status" className="mb-3 max-w-full overflow-x-auto">
            {PROPOSAL_PAGES.map((page) => (
              <TabsTrigger
                key={page.status}
                value={page.status}
                aria-label={`${page.label} proposals`}
                className={TAB_CLASS}
              >
                {page.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value={proposalStatus}>
            {proposalsQuery.isLoading && <StateNotice kind="loading" title="Loading proposals…" />}
            {!proposalsQuery.isLoading && !proposalsQuery.error && proposals.length === 0 && (
              <StateNotice
                kind="empty"
                title={
                  proposalStatus === 'PENDING'
                    ? 'No proposals awaiting a decision'
                    : `No ${proposalStatus.toLowerCase()} proposals`
                }
              />
            )}
            <div className="grid gap-2">
              {proposals.map((row) => (
                <Card
                  key={row.id}
                  size="sm"
                  className="p-3"
                  data-testid="memory-proposal"
                  data-proposal-status={row.status ?? ''}
                >
                  <div className="flex min-h-11 flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="ttl text-sm leading-[22px] font-medium text-foreground">
                        {proposalTitle(row)}{' '}
                        <Badge variant="outline" className="max-w-full font-mono">
                          {proposalKeyLabel(row)}
                        </Badge>
                      </div>
                      <div className="desc mt-1 text-xs leading-[18px] text-muted-foreground">
                        {row.valueText?.trim() || row.predicate?.trim() || '—'}
                        {row.sensitivity ? ` · ${row.sensitivity}` : ''}
                        {row.origin ? ` · proposed by ${row.origin}` : ''}
                      </div>
                    </div>
                    {row.status === 'PENDING' ? (
                      <div className="ask-actions flex gap-1.5">
                        <Button
                          size="sm"
                          onClick={() => {
                            // The confirmation dialog is the only place a refused
                            // decision is reported (Task 35), so a new decision
                            // starts from no failure: a stale refusal would read
                            // as this proposal's outcome.
                            decideMut.reset();
                            setPendingDecision({ proposal: row, decision: 'APPROVE' });
                          }}
                        >
                          Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            decideMut.reset();
                            setPendingDecision({ proposal: row, decision: 'REJECT' });
                          }}
                        >
                          Reject
                        </Button>
                      </div>
                    ) : (
                      <span className={statusPill(row.status)}>{row.status ?? 'UNKNOWN'}</span>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          </TabsContent>
        </Tabs>
      </SectionCard>
        </TabsContent>

        <TabsContent value="relations">
          <SectionCard
            title="Relations"
            count={relationsQuery.error ? '/ unavailable' : `/ ${relations.length} active`}
          >
            {relationsQuery.isLoading && (
              <StateNotice kind="loading" title="Loading relations…" />
            )}
            {relationsQuery.error && (
              <ErrorNotice
                presented={presentError(relationsQuery.error, 'Failed to load memory relations.')}
              />
            )}
            {!relationsQuery.isLoading && !relationsQuery.error && relations.length === 0 && (
              <StateNotice
                kind="empty"
                title={searchTerm ? 'No relations match your search' : 'No memory relations yet'}
              />
            )}
            {relations.length > 0 && (
              <div className="table-wrapper overflow-x-auto rounded-md border border-border">
                <table className="data-table w-full border-collapse text-sm" aria-label="Memory relations">
                  <thead>
                    <tr>
                      <th className={TH_CLASS}>From</th>
                      <th className={TH_CLASS}>Predicate</th>
                      <th className={TH_CLASS}>To</th>
                      <th className={TH_CLASS}>Status</th>
                      <th className={TH_CLASS}>Origin</th>
                      <th className={TH_CLASS}>Sensitivity</th>
                      <th className={TH_CLASS}>Confidence</th>
                      <th className={TH_CLASS}>Valid from</th>
                    </tr>
                  </thead>
                  <tbody>
                    {relations.map((row) => (
                      <tr key={row.id}>
                        <td className={TD_CLASS}>{entityLabel(row.fromEntityId)}</td>
                        <td className={`${TD_CLASS} font-mono text-xs`}>{row.predicate}</td>
                        <td className={TD_CLASS}>{entityLabel(row.toEntityId)}</td>
                        <td className={TD_CLASS}>
                          <span className={statusPill(row.status)}>{row.status ?? 'UNKNOWN'}</span>
                        </td>
                        <td className={TD_CLASS}>{row.origin ?? '—'}</td>
                        <td className={TD_CLASS}>{row.sensitivity ?? '—'}</td>
                        <td className={TD_CLASS}>{row.confidence ?? '—'}</td>
                        <td className={TD_CLASS}>{formatTimestamp(row.validFrom)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>
        </TabsContent>

        <TabsContent value="facts">
          <SectionCard
            title="Facts"
            count={factsQuery.error ? '/ unavailable' : `/ ${facts.length} active`}
          >
            {factsQuery.isLoading && <StateNotice kind="loading" title="Loading facts…" />}
            {factsQuery.error && (
              <ErrorNotice
                presented={presentError(factsQuery.error, 'Failed to load memory facts.')}
              />
            )}
            {!factsQuery.isLoading && !factsQuery.error && facts.length === 0 && (
              <StateNotice
                kind="empty"
                title={searchTerm ? 'No facts match your search' : 'No memory facts yet'}
              />
            )}
            {facts.length > 0 && (
              <div className="table-wrapper overflow-x-auto rounded-md border border-border">
                <table className="data-table w-full border-collapse text-sm" aria-label="Memory facts">
                  <thead>
                    <tr>
                      <th className={TH_CLASS}>Entity</th>
                      <th className={TH_CLASS}>Fact key</th>
                      <th className={TH_CLASS}>Value</th>
                      <th className={TH_CLASS}>Status</th>
                      <th className={TH_CLASS}>Sensitivity</th>
                      <th className={TH_CLASS}>Origin</th>
                      <th className={TH_CLASS}>Valid from</th>
                    </tr>
                  </thead>
                  <tbody>
                    {facts.map((row) => (
                      <tr key={row.id}>
                        <td className={TD_CLASS}>{entityLabel(row.entityId)}</td>
                        <td className={`${TD_CLASS} font-mono text-xs text-muted-foreground`}>
                          {row.factKey}
                        </td>
                        <td className={TD_CLASS}>{row.valueText}</td>
                        <td className={TD_CLASS}>
                          <span className={statusPill(row.status)}>{row.status ?? 'UNKNOWN'}</span>
                        </td>
                        <td className={TD_CLASS}>{row.sensitivity ?? '—'}</td>
                        <td className={TD_CLASS}>{row.origin ?? '—'}</td>
                        <td className={TD_CLASS}>{formatTimestamp(row.validFrom)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>
        </TabsContent>

        <TabsContent value="assertions">
          <SectionCard
            title="Assertions"
            count={assertionsQuery.error ? '/ unavailable' : `/ ${assertions.length}`}
            meta="Append-only audit timeline, newest first"
          >
            {assertionsQuery.isLoading && (
              <StateNotice kind="loading" title="Loading assertions…" />
            )}
            {assertionsQuery.error && (
              <ErrorNotice
                presented={presentError(assertionsQuery.error, 'Failed to load memory assertions.')}
              />
            )}
            {!assertionsQuery.isLoading && !assertionsQuery.error && assertions.length === 0 && (
              <StateNotice
                kind="empty"
                title={searchTerm ? 'No assertions match your search' : 'No memory assertions yet'}
              />
            )}
            {assertions.length > 0 && (
              <div className="table-wrapper overflow-x-auto rounded-md border border-border">
                <table className="data-table w-full border-collapse text-sm" aria-label="Memory assertions">
                  <thead>
                    <tr>
                      <th className={TH_CLASS}>Time</th>
                      <th className={TH_CLASS}>Subject</th>
                      <th className={TH_CLASS}>Action</th>
                      <th className={TH_CLASS}>Actor</th>
                      <th className={TH_CLASS}>Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {assertions.map((row) => (
                      <tr key={row.id}>
                        <td className={TD_CLASS}>{formatTimestamp(row.createdAt)}</td>
                        <td className={TD_CLASS}>
                          <span className="font-mono text-xs text-muted-foreground">
                            {row.subjectType}
                          </span>{' '}
                          {row.subjectType === 'ENTITY'
                            ? entityLabel(row.subjectId)
                            : row.subjectId}
                        </td>
                        <td className={TD_CLASS}>{row.action}</td>
                        <td className={TD_CLASS}>
                          {row.actorType ?? '—'}
                          {row.actorRef ? ` · ${row.actorRef}` : ''}
                        </td>
                        <td className={TD_CLASS}>{row.sourceRef ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>
        </TabsContent>

        <TabsContent value="lessons">
      {/* ---------- Lessons Learned ---------- */}
      {/* The compounding loop's operator surface: a decided gate becomes a
          CANDIDATE rule; verifying it promotes the rule into governed memory. */}
      <SectionCard
        title="Lessons Learned"
        count={lessonsQuery.error ? '/ unavailable' : lessons.length}
        meta="Decided gates distilled into rules — verify one to promote it into memory"
      >
        <Tabs
          value={lessonFilter}
          onValueChange={(next) => setLessonFilter(String(next) as LessonFilter)}
        >
          <TabsList aria-label="Lesson status" className="mb-3 max-w-full overflow-x-auto">
            {LESSON_PAGES.map((page) => (
              <TabsTrigger
                key={page.value}
                value={page.value}
                aria-label={page.aria}
                className={TAB_CLASS}
              >
                {page.label}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value={lessonFilter}>
            {lessonsQuery.isLoading && (
              <StateNotice kind="loading" title="Loading lessons…" />
            )}
            {lessonsQuery.error && (
              <ErrorNotice
                presented={presentError(lessonsQuery.error, 'Failed to load decision lessons.')}
              />
            )}
            {!lessonsQuery.isLoading && !lessonsQuery.error && lessons.length === 0 && (
              <EmptyState
                icon={GraduationCap}
                compact
                title={
                  lessonFilter === 'ALL'
                    ? 'No decision lessons yet'
                    : `No ${lessonFilter.toLowerCase()} lessons`
                }
                description="A decided workflow gate becomes a candidate lesson; verifying it promotes the rule into governed memory."
              />
            )}
            <div className="grid gap-2">
              {lessons.map((row) => (
                <Card
                  key={row.id}
                  size="sm"
                  className="p-3"
                  data-testid="decision-lesson"
                  data-lesson-status={row.status}
                >
                  <div className="flex min-h-11 flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className="font-mono">
                          {row.domain}
                        </Badge>
                        <StatusBadge status={row.status} />
                        <span className="text-xs text-muted-foreground">
                          {row.hitCount} hit{row.hitCount === 1 ? '' : 's'}
                        </span>
                      </div>
                      <div className="ttl text-sm leading-[22px] font-medium text-foreground">
                        {row.ruleSummary}
                      </div>
                      <div className="desc text-xs leading-[18px] text-muted-foreground">
                        Decision {row.userDecision}
                        {row.userComment?.trim() ? ` · ${row.userComment.trim()}` : ''}
                      </div>
                      {row.status === 'VERIFIED' && row.memoryFactId && (
                        <Badge variant="outline" className="font-mono">
                          memory fact {row.memoryFactId}
                        </Badge>
                      )}
                      <div className="text-[11px] text-muted-foreground">
                        Created {formatTimestamp(row.createdAt)} · Updated{' '}
                        {formatTimestamp(row.updatedAt)}
                      </div>
                    </div>
                    {row.status === 'CANDIDATE' && (
                      <div className="ask-actions flex gap-1.5">
                        <Button
                          size="sm"
                          busy={
                            verifyLessonMut.isPending && verifyLessonMut.variables === row.id
                          }
                          onClick={() => verifyLessonMut.mutate(row.id)}
                        >
                          Verify &amp; Promote
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          busy={
                            dismissLessonMut.isPending && dismissLessonMut.variables === row.id
                          }
                          onClick={() => dismissLessonMut.mutate(row.id)}
                        >
                          Dismiss
                        </Button>
                      </div>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          </TabsContent>
        </Tabs>
      </SectionCard>
        </TabsContent>
      </Tabs>

      {/* ---------- Entity detail ---------- */}
      {selectedEntityId && (
        <SectionCard
          title="Entity Detail"
          count={detail ? `/ ${entityNameLabel(detail.entity)}` : undefined}
          actions={
            <Button size="sm" variant="outline" onClick={() => setSelection(null)}>
              Close
            </Button>
          }
        >
          {detailQuery.isLoading && <StateNotice kind="loading" title="Loading entity…" />}
          {detailQuery.error && (
            <ErrorNotice
              presented={presentError(detailQuery.error, 'Failed to load this entity.')}
            />
          )}
          {detail && (
            <>
              {/* Provenance from the entity view: status, origin and sensitivity
                  are recorded facts, so they are labelled; a missing value reads
                  as unknown rather than being guessed. */}
              <div className="ask-ctx mb-3 flex flex-wrap items-center gap-1.5 text-xs leading-[18px] text-muted-foreground">
                <span className={statusPill(detail.entity.status)}>
                  {detail.entity.status ?? 'UNKNOWN'}
                </span>
                <span>{`origin ${detail.entity.origin?.trim() || 'unknown'}`}</span>
                <span>{`sensitivity ${detail.entity.sensitivity?.trim() || 'unrecorded'}`}</span>
                <span>
                  {detail.facts.length} fact(s) · {detail.relations.length} relation(s) ·{' '}
                  {detail.links.length} knowledge link(s) · {detail.assertions.length} assertion(s)
                </span>
              </div>
              <div className="table-wrapper overflow-x-auto rounded-md border border-border">
                <table className="data-table w-full border-collapse text-sm" aria-label="Entity facts">
                  <thead>
                    <tr>
                      <th className={TH_CLASS}>Fact key</th>
                      <th className={TH_CLASS}>Value</th>
                      <th className={TH_CLASS}>Status</th>
                      <th className={TH_CLASS}>Sensitivity</th>
                      <th className={TH_CLASS}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.facts.map((row) => (
                      <tr key={row.id}>
                        <td className={`${TD_CLASS} font-mono text-xs text-muted-foreground`}>
                          {row.factKey}
                        </td>
                        <td className={TD_CLASS}>{row.valueText}</td>
                        <td className={TD_CLASS}>
                          <span className={statusPill(row.status)}>{row.status ?? 'UNKNOWN'}</span>
                        </td>
                        <td className={TD_CLASS}>{row.sensitivity ?? '—'}</td>
                        <td className={TD_CLASS}>
                          <div className="flex min-h-11 items-center justify-end sm:min-h-0">
                            {/* A fact is mutable only once it is memory. A PENDING
                                fact is review material: its decision belongs to the
                                proposal card's approve/reject, and retiring it here
                                would leave the proposal itself dangling. */}
                            {row.status === 'ACTIVE' && (
                              <Button
                                size="sm"
                                variant="destructive"
                                aria-label={`Retire fact ${row.factKey}`}
                                onClick={() => setRetireFactTarget(row)}
                              >
                                Retire
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </SectionCard>
      )}

      {/* ---------- Create entity ---------- */}
      {showCreate && (
        <div
          className="modal-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          onClick={() => {
            setShowCreate(false);
          }}
        >
          <div
            ref={createDialog.dialogRef}
            tabIndex={-1}
            className="modal-dialog w-full max-w-md max-h-[80vh] overflow-y-auto rounded-xl border border-border bg-card p-5 text-card-foreground ring-1 ring-foreground/10"
            role="dialog"
            aria-modal="true"
            aria-label="Create memory entity"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 className="text-lg leading-[26px] font-semibold text-foreground">
              Create memory entity
            </h3>
            <form onSubmit={submitCreate} className="mt-3 grid gap-3">
              <Field id="memory-kind" label="Kind">
                {(props) => (
                  <Select
                    {...props}
                    aria-invalid={formError ? true : undefined}
                    aria-describedby={formError ? 'memory-form-error' : props['aria-describedby']}
                    value={form.kind}
                    onChange={(event) => setForm({ ...form, kind: event.target.value })}
                  >
                    {ENTITY_KINDS.map((kind) => (
                      <option key={kind} value={kind}>{kind}</option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field id="memory-canonical-key" label="Canonical key">
                {(props) => (
                  <Input
                    {...props}
                    aria-invalid={formError ? true : undefined}
                    aria-describedby={formError ? 'memory-form-error' : props['aria-describedby']}
                    value={form.canonicalKey}
                    onChange={(event) => setForm({ ...form, canonicalKey: event.target.value })}
                    placeholder="e.g. person:happy"
                  />
                )}
              </Field>
              <Field id="memory-display-name" label="Display name">
                {(props) => (
                  <Input
                    {...props}
                    aria-invalid={formError ? true : undefined}
                    aria-describedby={formError ? 'memory-form-error' : props['aria-describedby']}
                    value={form.displayName}
                    onChange={(event) => setForm({ ...form, displayName: event.target.value })}
                    placeholder="e.g. Happy"
                  />
                )}
              </Field>
              <Field id="memory-sensitivity" label="Sensitivity">
                {(props) => (
                  <Select
                    {...props}
                    value={form.sensitivity}
                    onChange={(event) =>
                      setForm({ ...form, sensitivity: event.target.value as MemorySensitivity })
                    }
                  >
                    <option value="PUBLIC">Public</option>
                    <option value="INTERNAL">Internal</option>
                    <option value="CONFIDENTIAL">Confidential</option>
                    <option value="RESTRICTED">Restricted</option>
                  </Select>
                )}
              </Field>
              {formError && (
                <div id="memory-form-error" className="error-text text-xs text-destructive" role="alert">
                  {formError}
                </div>
              )}
              <div className="modal-actions flex justify-end gap-2">
                <Button type="submit" disabled={createMut.isPending}>
                  {createMut.isPending ? 'Creating…' : 'Create entity'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setShowCreate(false);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ---------- Confirmations ---------- */}
      <ConfirmDialog
        open={pendingDecision !== null}
        title="Confirm memory decision"
        danger={pendingDecision?.decision === 'REJECT'}
        message={
          <>
            You are about to{' '}
            <strong>{pendingDecision?.decision === 'APPROVE' ? 'approve' : 'reject'}</strong> the
            proposal{' '}
            <span className="font-mono text-xs text-muted-foreground">
              {pendingDecision ? proposalLabel(pendingDecision.proposal) : 'this proposal'}
            </span>
            .{' '}
            {pendingDecision?.proposal.subjectType === 'ENTITY'
              ? 'Approving an entity proposal applies its pending facts as one batch.'
              : 'A decision is final for this proposal.'}
            {/* A failed decision is reported here, in the dialog the operator is
                looking at, rather than in the inbox behind this dialog's
                overlay. The dialog stays open so the decision can be retried or
                abandoned. */}
            {decideFailure != null && (
              <>
                {' '}
                <span className="error-text text-destructive" role="alert">
                  {apiErrorMessage(decideFailure, 'The proposal was not decided.')}
                </span>
              </>
            )}
          </>
        }
        onConfirm={() => {
          if (!pendingDecision) return;
          decideMut.mutate({
            id: pendingDecision.proposal.id,
            decision: pendingDecision.decision,
          });
        }}
        onCancel={() => setPendingDecision(null)}
      />

      <ConfirmDialog
        open={retireTarget !== null}
        title="Retire entity"
        danger
        message={
          <>
            You are about to <strong>retire</strong>{' '}
            {retireTarget ? retireEntityLabel(retireTarget) : 'this entity'}
            {retireTarget?.displayName?.trim() && retireTarget?.canonicalKey
              ? ` (${retireTarget.canonicalKey})`
              : ''}
            . It stays readable as retired but no longer reaches a prompt.
          </>
        }
        onConfirm={() => {
          if (retireTarget) retireEntityMut.mutate(retireTarget.id);
        }}
        onCancel={() => setRetireTarget(null)}
      />

      <ConfirmDialog
        open={retireFactTarget !== null}
        title="Retire fact"
        danger
        message={
          <>
            You are about to <strong>retire</strong> the fact{' '}
            {retireFactTarget?.factKey} = {retireFactTarget?.valueText}. It stays readable in the
            fact history but no longer reaches a prompt.
          </>
        }
        onConfirm={() => {
          if (retireFactTarget) retireFactMut.mutate(retireFactTarget.id);
        }}
        onCancel={() => setRetireFactTarget(null)}
      />

      {toast && (
        <div
          className="toast fixed right-6 bottom-6 z-[200] rounded-lg border border-primary/40 bg-card px-3.5 py-2.5 text-xs text-card-foreground shadow-lg"
          role="status"
        >
          {toast}
        </div>
      )}
    </div>
  );
}

export default MemoryPage;
