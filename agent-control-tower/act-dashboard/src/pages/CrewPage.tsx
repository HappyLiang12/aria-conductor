import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { listAgents, createAgent, getTemplates, getRoleDefaults, setAgentSkills, retireAgent } from '../api/agents';
import { getAgentTelemetry, getSummary } from '../api/dashboard';
import { listAdkProviders, getAdkProviderHealth } from '../api/adk';
import { presentError, type PresentedError } from '../api/errorPresentation';
import { isOperatorRejection, apiErrorMessage } from '../api/operatorSession';
import { sanitizeTechnicalText } from '../utils/reference';
import { TOKEN_COUNT_NOT_REPORTED } from '../utils/tokenUsage';
import type {
  Agent,
  AgentCore,
  CreateAgentRequest,
  AgentTelemetry,
  ExecutionMode,
  WorkspaceMode,
} from '../types';
import { Users } from 'lucide-react';
import { AgentCard } from '../components/AgentCard';
import { AgentCatalog } from '../components/AgentCatalog';
import { isTestOrStaleAgent } from '../components/AgentTeam';
import { ConfirmDialog } from '../components/ConfirmDialog';
import ErrorNotice from '../components/ErrorNotice';
import { EmptyState } from '../components/layout/EmptyState';
import { PageFrame } from '../components/layout/PageFrame';
import { PageHeader } from '../components/layout/PageHeader';
import { SectionCard } from '../components/layout/SectionCard';
import { StatTile } from '../components/layout/StatTile';


interface CreateAgentError extends Error {
  agentCreated?: boolean;
}

/**
 * Crew view — a "control room" for the agent roster.
 *
 * Layout:
 *  1. View header with title + "Add Agent" CTA.
 *  2. Live cost banner derived from the current roster.
 *  3. Active agent grid (rendered as <AgentCard>).
 *  4. Hire-from-catalog template grid (<AgentCatalog>).
 *
 * Add-Agent flow uses the .mini-scrim / .mini-dialog convention so the
 * roster page never navigates away to a separate form. The dialog selects the
 * governed core explicitly from the provider inventory, the execution mode
 * through an explicit picker (Host is never preselected) and, for Host runs,
 * the workspace binding (worktree default, base ref, or an explicitly selected
 * Direct directory). A removed-core value renders as an explicit unsupported
 * state instead of silently falling back to another core.
 */

interface AddAgentForm {
  name: string;
  role: string;
  model: string;
  /** Core id from the live provider inventory; '' until one is selected. */
  adkProvider: string;
  executionMode: ExecutionMode;
  workspaceMode: WorkspaceMode;
  workspacePath: string;
  workspaceBaseRef: string;
}

const EMPTY_FORM: AddAgentForm = {
  name: '',
  role: 'dev',
  model: '',
  // No invented core: the dialog applies the inventory's declared default (or
  // asks for an explicit choice when none is declared).
  adkProvider: '',
  // The documented placement default; Host is never preselected.
  executionMode: 'SANDBOX',
  // Worktree is the default when a Host repository is configured.
  workspaceMode: 'WORKTREE',
  workspacePath: '',
  workspaceBaseRef: '',
};

const EXECUTION_MODE_LABELS: Record<ExecutionMode, string> = {
  SANDBOX: 'Sandbox',
  HOST: 'Host',
};

/** The execution contract's documented pair; a core's declared list wins over it. */
const DOCUMENTED_EXECUTION_MODES: ExecutionMode[] = ['SANDBOX', 'HOST'];

/**
 * Explicit execution-mode selector. The trigger displays exactly the current
 * mode; choosing another mode — including Host — is an explicit action in the
 * opened list, so no mode is ever selected implicitly.
 */
function ExecutionModePicker({
  value,
  modes,
  disabled,
  onChange,
}: {
  value: ExecutionMode;
  modes: ExecutionMode[];
  disabled: boolean;
  onChange: (mode: ExecutionMode) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <span
        id="add-agent-execution-mode-label"
        className="mt-2 mb-1 block text-[10.5px] font-semibold tracking-[.8px] text-muted-foreground uppercase"
      >
        Execution mode
      </span>
      <button
        type="button"
        id="add-agent-execution-mode"
        className="mode-picker-trigger flex w-full items-center justify-between rounded-lg border border-input bg-background px-2.5 py-2 text-left text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50"
        aria-labelledby="add-agent-execution-mode-label"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
      >
        {EXECUTION_MODE_LABELS[value]}
      </button>
      {open && (
        <div
          role="listbox"
          aria-label="Execution modes"
          className="absolute inset-x-0 top-full z-20 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-xl"
        >
          {modes.map((mode) => (
            <button
              key={mode}
              type="button"
              role="option"
              aria-selected={mode === value}
              onClick={() => {
                onChange(mode);
                setOpen(false);
              }}
              className={`block w-full rounded-md px-2 py-1.5 text-left text-sm text-foreground ${
                mode === value ? 'bg-primary/15' : 'hover:bg-muted'
              }`}
            >
              {EXECUTION_MODE_LABELS[mode]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function CrewPage() {
  const queryClient = useQueryClient();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState<AddAgentForm>(EMPTY_FORM);
  const [error, setError] = useState<PresentedError | null>(null);
  // H3 bulk retire selection.
  const [selectedAgents, setSelectedAgents] = useState<Set<string>>(new Set());
  const [retireBusy, setRetireBusy] = useState(false);
  const [retireNote, setRetireNote] = useState<string | null>(null);
  // retireAgent is operator-only server-side; a refusal is rendered as the
  // operator-session notice (what to do), never as the transport message.
  const [retireRefusal, setRetireRefusal] = useState<unknown | null>(null);
  // Bulk retire is destructive, so it is gated behind a confirmation: the
  // Retire selected… control only opens this flag, never the retire itself.
  const [confirmingRetire, setConfirmingRetire] = useState(false);
  const [selectedSkills, setSelectedSkills] = useState<Set<string>>(new Set());

  const toggle = (prev: Set<string>, id: string, on: boolean) => {
    const next = new Set(prev);
    if (on) next.add(id); else next.delete(id);
    return next;
  };

  const { data: agents, isLoading, error: queryError } = useQuery({
    queryKey: ['agents'],
    queryFn: listAgents,
  });

  const { data: templates } = useQuery({
    queryKey: ['agent-templates'],
    queryFn: getTemplates,
  });

  const { data: roleDefaults } = useQuery({
    queryKey: ['role-defaults', form.role],
    queryFn: () => getRoleDefaults(form.role),
    enabled: dialogOpen && !!form.role,
  });

  const { data: adkProviders, isLoading: coreInventoryLoading } = useQuery({
    queryKey: ['adk-providers'],
    queryFn: listAdkProviders,
  });

  // The live provider inventory is the only core list: no built-in fallback,
  // so a removed core can never be offered as a selectable option.
  const coreInventoryAvailable = (adkProviders?.length ?? 0) > 0;
  const selectedCoreInfo = (adkProviders ?? []).find((p) => p.id === form.adkProvider);

  // Apply the inventory's declared default core explicitly; an operator's (or a
  // template's) own value is never overwritten.
  useEffect(() => {
    if (!dialogOpen || form.adkProvider !== '') return;
    const declaredDefault = (adkProviders ?? []).find((p) => p.isDefault)?.id;
    if (!declaredDefault) return;
    setForm((prev) => (prev.adkProvider === '' ? { ...prev, adkProvider: declaredDefault } : prev));
  }, [dialogOpen, adkProviders, form.adkProvider]);

  // Readiness of the selected core: configuration/process health, probed
  // without agent context (mode-aware in the sense that the pair being
  // validated is named; the probe itself is core-scoped).
  const { data: coreHealth, isLoading: coreHealthLoading, isError: coreHealthError } = useQuery({
    queryKey: ['adk-provider-health', form.adkProvider],
    queryFn: () => getAdkProviderHealth(form.adkProvider),
    enabled: !!selectedCoreInfo,
    retry: false,
  });

  // Modes the selected core declares; when the inventory declares none the
  // documented pair is offered and the backend admission policy stays the
  // authority that rejects an unsupported pair with its exact message.
  const supportedModes: ExecutionMode[] =
    selectedCoreInfo?.executionModes && selectedCoreInfo.executionModes.length > 0
      ? selectedCoreInfo.executionModes
      : DOCUMENTED_EXECUTION_MODES;

  const trimmedWorkspacePath = form.workspacePath.trim();
  const trimmedWorkspaceBaseRef = form.workspaceBaseRef.trim();

  /**
   * The blocking selection problem of the current form, or null. Messages
   * mirror the backend admission policy's wording so the same rejection reads
   * identically whether it is caught here or returned by the server.
   */
  const selectionError: string | null = coreInventoryLoading
    ? null
    : !coreInventoryAvailable
      ? 'Agent core inventory unavailable — no governed core was reported.'
      : form.adkProvider === ''
        ? 'Select an agent core'
        : !selectedCoreInfo
          ? `Unsupported agent core: ${form.adkProvider}. Select one in Configure > Runtime.`
          : !supportedModes.includes(form.executionMode)
            ? `Unsupported execution mode: ${form.adkProvider}/${form.executionMode}.`
              + ' Select the fleet runtime in Configure > Runtime.'
            : form.executionMode === 'HOST' && trimmedWorkspacePath === ''
              ? form.workspaceMode === 'WORKTREE'
                ? 'Host worktree mode requires a repository path.'
                : 'Direct mode requires an explicitly selected directory.'
              : null;

  // The inventory is the only core source: before it answers, no core has been
  // selected and a submit would carry an empty `adkProvider`, so submission
  // stays closed until the loading resolves (unlike `selectionError`, which is
  // deliberately null while loading).
  const submissionBlocked = coreInventoryLoading || selectionError !== null;

  // Pre-check the role's recommended skills when the dialog opens or the role changes.
  // Reset to the (possibly still-loading) defaults so a stale prior-role selection is never persisted.
  useEffect(() => {
    if (!dialogOpen) return;
    setSelectedSkills(new Set((roleDefaults?.skills ?? []).map((s) => s.id)));
  }, [dialogOpen, roleDefaults]);

  const {
    data: telemetryList,
    isError: telemetryError,
  } = useQuery({
    queryKey: ['agent-telemetry'],
    queryFn: getAgentTelemetry,
    refetchInterval: 30_000,
    retry: 2,
  });

  // L3 (live QA): the crew tile painted "0" under a header that said "not
  // reported". The summary already carries the one authoritative silence count
  // (`runsWithoutUsage`, the same field the header reads), and both queries
  // share its cache key, so the tile can render the silence instead of a zero
  // that reads as a measurement.
  const { data: dashboardSummary } = useQuery({
    queryKey: ['dashboard-summary'],
    queryFn: getSummary,
    refetchInterval: 30_000,
  });

  const createMutation = useMutation({
    mutationFn: async (body: CreateAgentRequest): Promise<Agent> => {
      const agent = await createAgent(body);
      try {
        // Persist the confirmed skill recommendations.
        await setAgentSkills(agent.id, [...selectedSkills]);
      } catch (e) {
        // The agent WAS created; only applying recommendations failed. Surface that
        // accurately (and let onSuccess reveal the agent) instead of "Failed to create".
        const err = (e instanceof Error ? e : new Error(String(e))) as CreateAgentError;
        err.agentCreated = true;
        throw err;
      }
      return agent;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['agents'], refetchType: 'active' });
      setDialogOpen(false);
      setForm(EMPTY_FORM);
      setError(null);
    },
    onError: (err: unknown) => {
      const e = err as CreateAgentError;
      if (e?.agentCreated) {
        queryClient.invalidateQueries({ queryKey: ['agents'], refetchType: 'active' });
        setDialogOpen(false);
        setForm(EMPTY_FORM);
        setError({ text: 'Agent created, but applying the recommended skills failed. Adjust them on the agent card.' });
      } else {
        // The admission policy's exact rejection ("Unsupported agent core: …",
        // "Unsupported execution mode: …", "Direct workspace requires …") is
        // surfaced instead of a generic message.
        setError(presentError(e, e?.message ?? 'Failed to create agent'));
      }
    },
  });

  const activeAgents: Agent[] = useMemo(
    () => (agents ?? []).filter((a) => a.healthStatus !== 'RETIRED'),
    [agents],
  );

  // D2: test/stale fixtures are harness material, not the home crew. The real
  // crew renders first in the grid; fixtures fold into a collapsed section so
  // they stay reachable (and selectable) without crowding the roster.
  const crewAgents = useMemo(
    () => activeAgents.filter((a) => !isTestOrStaleAgent(a)),
    [activeAgents],
  );
  const testAgents = useMemo(
    () => activeAgents.filter(isTestOrStaleAgent),
    [activeAgents],
  );

  const telemetryByAgent = useMemo(() => {
    const map = new Map<string, AgentTelemetry>();
    if (telemetryList) {
      for (const t of telemetryList) {
        map.set(t.agentId, t);
      }
    }
    return map;
  }, [telemetryList]);

  const costSummary = useMemo(() => {
    let totalTokens = 0;
    let totalRuns = 0;
    let quietCount = 0;
    for (const a of activeAgents) {
      if (a.healthStatus === 'UNHEALTHY') continue;
      const t = telemetryByAgent.get(a.id);
      totalTokens += t?.totalTokensToday ?? 0;
      totalRuns += t?.runCountToday ?? 0;
      if ((t?.runCountToday ?? 0) === 0) quietCount += 1;
    }
    return {
      totalTokens,
      totalRuns,
      quietCount,
      onlineCount: activeAgents.filter(a => a.healthStatus !== 'UNHEALTHY').length,
      idleCount: activeAgents.filter(a => a.healthStatus === 'DEGRADED').length,
    };
  }, [activeAgents, telemetryByAgent]);

  // H3: one-click preset for obvious leftovers (e2e test agents / unhealthy).
  const leftoverAgents = useMemo(
    () => activeAgents.filter((a) => a.name.startsWith('e2e-') || a.healthStatus === 'UNHEALTHY'),
    [activeAgents],
  );

  // A zero total beside runs that recorded nothing is a silence, not a
  // measurement: the tile says so, and discloses how many runs were silent.
  const silentRuns = dashboardSummary?.runsWithoutUsage ?? 0;
  const tokensUnrecorded = costSummary.totalTokens === 0 && silentRuns > 0;

  const selectLeftovers = () => {
    if (leftoverAgents.length === 0) {
      setRetireNote('🧹 No leftover agents found (e2e-* / UNHEALTHY).');
      return;
    }
    setRetireNote(null);
    setSelectedAgents(new Set(leftoverAgents.map((a) => a.id)));
  };

  // At zero the control has nothing to select, so it is disabled (with a
  // title that says why) instead of looking actionable and doing nothing.
  const noLeftovers = leftoverAgents.length === 0;

  const retireSelected = async () => {
    setRetireBusy(true);
    setRetireNote(null);
    setRetireRefusal(null);
    const failures: string[] = [];
    let refusal: unknown | null = null;
    for (const id of [...selectedAgents]) {
      try {
        await retireAgent(id);
      } catch (e) {
        // A refused call is an authority problem, not a failed agent: it gets the
        // operator-session notice, and the transport text stays out of the note.
        if (isOperatorRejection(e)) {
          refusal = refusal ?? e;
        } else {
          // Not a refusal: the backend's own text, never the bare transport message.
          const agentName = activeAgents.find((a) => a.id === id)?.name ?? 'Unknown agent';
          failures.push(
            `${agentName}: ${sanitizeTechnicalText(apiErrorMessage(e, (e as Error)?.message ?? 'failed'))}`,
          );
        }
      }
    }
    setSelectedAgents(new Set());
    setRetireBusy(false);
    setRetireRefusal(refusal);
    setRetireNote(
      failures.length
        ? `⚠ Some retires failed — ${failures.join('; ')}`
        : refusal
          ? null
          : '🧹 Selected agents retired.',
    );
    queryClient.invalidateQueries({ queryKey: ['agents'] });
  };

  // Retire runs only from the confirmation's Confirm handler. Clearing the gate
  // first makes a double-fire impossible, and clearing again on completion
  // (success or failure) guarantees the dialog is never left stuck open.
  const confirmRetire = async () => {
    setConfirmingRetire(false);
    try {
      await retireSelected();
    } finally {
      setConfirmingRetire(false);
    }
  };

  const cancelRetire = () => setConfirmingRetire(false);

  const openDialog = () => {
    setForm(EMPTY_FORM);
    setError(null);
    setSelectedSkills(new Set());
    setDialogOpen(true);
  };

  const closeDialog = () => {
    if (createMutation.isPending) return;
    setDialogOpen(false);
    setError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const name = form.name.trim();
    if (!name) {
      setError({ text: 'Name is required' });
      return;
    }
    if (submissionBlocked) {
      // The blocking selection problem is already rendered in the dialog and the
      // submit control is disabled while it is present; the still-loading
      // inventory is likewise not submittable (no core could be named yet).
      return;
    }
    const selectedTemplate = templates?.find((t) => t.role === form.role);
    const body: CreateAgentRequest = {
      name,
      agentType: selectedTemplate?.agentType || 'ADK',
      role: form.role,
      model: form.model.trim() || selectedTemplate?.model || undefined,
      provider: selectedTemplate?.provider || 'openai',
      description: selectedTemplate?.description,
      // Guarded by `selectionError`: the id was validated against the live
      // provider inventory, which is the same source the admission policy uses.
      adkProvider: form.adkProvider as AgentCore,
      executionMode: form.executionMode,
    };
    if (form.executionMode === 'HOST') {
      // The workspace binding only travels with a Host run; a sandbox run has
      // no workspace selection to carry.
      body.workspaceMode = form.workspaceMode;
      body.workspacePath = trimmedWorkspacePath;
      if (form.workspaceMode === 'WORKTREE' && trimmedWorkspaceBaseRef !== '') {
        body.workspaceBaseRef = trimmedWorkspaceBaseRef;
      }
    }
    createMutation.mutate(body);
  };

  return (
    <PageFrame>
      <section className="view-zone" data-view="crew" style={{ display: 'block' }}>
        <PageHeader
          title="Crew"
          description="Agents on the crew, workload signals, and a hiring catalog of pre-configured roles."
          actions={
            <>
              <button
                type="button"
                className="btn inline-flex h-8 items-center justify-center rounded-lg border border-border bg-background px-2.5 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed! disabled:border-border! disabled:bg-muted/40! disabled:text-muted-foreground! disabled:hover:bg-muted/40!"
                disabled={noLeftovers}
                title={
                  noLeftovers
                    ? 'No leftover agents (e2e-* or unhealthy) — nothing to select.'
                    : `Select ${leftoverAgents.length} leftover agent(s) for bulk retire`
                }
                onClick={selectLeftovers}
              >
                Select cleanup candidates ({leftoverAgents.length})
              </button>
              <button
                type="button"
                className="btn primary inline-flex h-8 items-center justify-center rounded-lg border border-transparent bg-primary px-2.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/80"
                onClick={openDialog}
              >
                + Add Agent
              </button>
            </>
          }
        />

        {/* Crew activity: two neutral counts — the roster header already names
            the crew size, so this block adds only the day's usage. */}
        <div className="mb-4">
          <SectionCard title="Crew Activity" meta="today">
            {telemetryError && (
              <div className="mb-2 text-[11px] text-warning">
                ⚠ Telemetry temporarily unavailable — showing cached or zero values
              </div>
            )}
            <div className="crew-cost grid gap-2.5 p-0! sm:grid-cols-3">
              <StatTile
                label="Tokens · today"
                value={tokensUnrecorded ? TOKEN_COUNT_NOT_REPORTED : formatTokens(costSummary.totalTokens)}
                valueClassName={tokensUnrecorded ? 'text-base text-muted-foreground' : undefined}
                detail={
                  silentRuns > 0
                    ? `${silentRuns} run${silentRuns === 1 ? '' : 's'} reported no usage`
                    : 'aggregate across crew'
                }
              />
              <StatTile
                label="Runs · today"
                value={costSummary.totalRuns}
                detail="started across crew"
              />
              <StatTile
                label="Quiet agents"
                value={costSummary.quietCount}
                detail="no runs today"
              />
            </div>
          </SectionCard>
        </div>

        {/* Active agents */}
        <SectionCard title="Agents on Crew" count={`${crewAgents.length} on crew`}>
          {isLoading && (
            <div className="crew-empty px-3 py-7 text-center text-sm text-muted-foreground">Loading crew…</div>
          )}
          {queryError && !isLoading && (
            <div className="crew-empty px-3 py-7 text-center text-sm text-destructive">
              Failed to load agents. Retry from the rail.
            </div>
          )}
          {!isLoading && !queryError && activeAgents.length === 0 && (
            <div className="crew-empty">
              <EmptyState
                icon={Users}
                title="No agents on the crew yet"
                description="Hire a pre-configured role from the catalog below, or click + Add Agent to provision one from scratch."
                compact
              />
            </div>
          )}
          {!isLoading && !queryError && activeAgents.length > 0 && crewAgents.length === 0 && (
            <div className="crew-empty px-3 py-3 text-sm text-muted-foreground">
              No home crew agents — test / stale agents are folded below.
            </div>
          )}
          {!isLoading && crewAgents.length > 0 && (
            <div className="crew-grid grid grid-cols-1! gap-3 sm:grid-cols-2! xl:grid-cols-4!">
              {crewAgents.map((a) => (
                <AgentCard
                  key={a.id}
                  agent={a}
                  telemetry={telemetryByAgent.get(a.id)}
                  selected={selectedAgents.has(a.id)}
                  onSelect={() =>
                    setSelectedAgents((prev) => toggle(prev, a.id, !prev.has(a.id)))
                  }
                />
              ))}
            </div>
          )}
          {/* D2: harness fixtures stay reachable, but collapsed and after the
              real crew — the roster reads as the crew, not as the test history. */}
          {!isLoading && testAgents.length > 0 && (
            <details className="mt-3 border-t border-border/60 pt-2" data-testid="crew-test-rail">
              <summary className="cursor-pointer px-0.5 py-1 text-xs font-medium text-muted-foreground">
                Test / stale ({testAgents.length})
              </summary>
              <div className="crew-test-grid mt-2 grid grid-cols-1! gap-3 sm:grid-cols-2! xl:grid-cols-4!">
                {testAgents.map((a) => (
                  <AgentCard
                    key={a.id}
                    agent={a}
                    telemetry={telemetryByAgent.get(a.id)}
                    selected={selectedAgents.has(a.id)}
                    onSelect={() =>
                      setSelectedAgents((prev) => toggle(prev, a.id, !prev.has(a.id)))
                    }
                  />
                ))}
              </div>
            </details>
          )}
          {selectedAgents.size > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2.5 rounded-xl border border-dashed border-primary/40 px-3 py-2">
              <span>{selectedAgents.size} selected</span>
              <span className="flex-1" />
              <button
                className="btn danger inline-flex h-8 items-center justify-center rounded-lg border border-destructive/40 bg-background px-2.5 text-sm font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:opacity-50"
                disabled={retireBusy}
                onClick={() => setConfirmingRetire(true)}
              >
                Retire selected…
              </button>
            </div>
          )}
          {retireNote && <div className="mt-2 text-[11.5px]">{retireNote}</div>}
          {retireRefusal != null && (
            <div className="mt-2">
              <ErrorNotice
                presented={presentError(retireRefusal, 'The retire was refused.')}
                operatorSession
                actionLabel="Retiring an agent"
              />
            </div>
          )}
        </SectionCard>

        {/* Catalog */}
        <div className="mt-4">
          <SectionCard title="Hire from Catalog">
            <p className="mb-2 text-xs text-muted-foreground">
              Deploy a pre-configured role.
            </p>
            <AgentCatalog />
          </SectionCard>
        </div>
      </section>

      {/* Add Agent mini dialog */}
      <div
        className={`mini-scrim fixed inset-0 z-[165] bg-black/55 backdrop-blur-sm transition-opacity ${
          dialogOpen ? 'open opacity-100' : 'pointer-events-none opacity-0'
        }`}
        onClick={closeDialog}
        aria-hidden={!dialogOpen}
      />
      <div
        className={`mini-dialog fixed top-1/2 left-1/2 z-[170] max-h-[86vh] w-[min(440px,92vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-2xl transition-opacity ${
          dialogOpen ? 'open opacity-100' : 'pointer-events-none opacity-0'
        }`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-agent-title"
        aria-hidden={!dialogOpen}
        inert={!dialogOpen}
      >
        <h3 id="add-agent-title" className="text-base font-semibold text-foreground">Add Agent</h3>
        <p className="mt-1 mb-3 text-xs text-muted-foreground">
          Provision a new agent on the crew. You can refine its prompt in the drawer afterwards.
        </p>
        <form onSubmit={handleSubmit}>
          <label htmlFor="add-agent-name" className="mt-2 mb-1 block text-[10.5px] font-semibold tracking-[.8px] text-muted-foreground uppercase">
            Name
          </label>
          <input
            id="add-agent-name"
            type="text"
            className="w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            value={form.name}
            placeholder="e.g. Atlas-7 · Release Steward"
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            autoFocus
          />

          <label htmlFor="add-agent-role" className="mt-2 mb-1 block text-[10.5px] font-semibold tracking-[.8px] text-muted-foreground uppercase">
            Role
          </label>
          <select
            id="add-agent-role"
            className="w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            value={form.role}
            onChange={(e) => {
              const role = e.target.value;
              // Template-driven form: carry the template's core verbatim. A
              // removed core is kept (and flagged unsupported) — never
              // substituted for another; a template without a core leaves the
              // choice to the inventory default / the operator.
              const template = templates?.find((t) => t.role === role);
              setForm((prev) => ({
                ...prev,
                role,
                adkProvider: template?.adkProvider ?? '',
              }));
            }}
          >
            {(templates ?? []).map((t) => (
              <option key={t.id} value={t.role}>{t.label}</option>
            ))}
          </select>

          <label htmlFor="add-agent-model" className="mt-2 mb-1 block text-[10.5px] font-semibold tracking-[.8px] text-muted-foreground uppercase">
            Model <span className="font-normal tracking-normal text-muted-foreground normal-case">(optional)</span>
          </label>
          <input
            id="add-agent-model"
            type="text"
            className="w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            value={form.model}
            placeholder="e.g. gpt-4o-mini"
            onChange={(e) => setForm({ ...form, model: e.target.value })}
          />

          <label htmlFor="add-agent-core" className="mt-2 mb-1 block text-[10.5px] font-semibold tracking-[.8px] text-muted-foreground uppercase">
            Agent core
          </label>
          <select
            id="add-agent-core"
            className="w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
            value={form.adkProvider}
            onChange={(e) => setForm({ ...form, adkProvider: e.target.value })}
          >
            {form.adkProvider === '' && (
              <option value="" disabled>Select an agent core…</option>
            )}
            {form.adkProvider !== '' && !selectedCoreInfo && (
              // A stored/removed core is shown as unsupported, never remapped.
              <option value={form.adkProvider}>{form.adkProvider} — unsupported core</option>
            )}
            {(adkProviders ?? []).map((p) => (
              <option key={p.id} value={p.id}>{p.displayName}</option>
            ))}
          </select>

          <ExecutionModePicker
            value={form.executionMode}
            modes={supportedModes}
            disabled={!selectedCoreInfo}
            onChange={(mode) =>
              setForm((prev) => ({
                ...prev,
                executionMode: mode,
                // Leaving Host drops nothing; entering Direct clears a base ref
                // so a stale ref can never be submitted with a Direct run.
                workspaceBaseRef: mode === 'HOST' ? prev.workspaceBaseRef : '',
              }))
            }
          />

          {selectedCoreInfo && (
            <div
              className={`mt-2 text-[11.5px] ${
                coreHealthError || coreHealth?.healthy === false
                  ? 'text-warning'
                  : 'text-muted-foreground'
              }`}
            >
              {coreHealthLoading
                ? `Probing ${selectedCoreInfo.displayName}…`
                : coreHealth?.healthy
                  ? `Readiness: ${selectedCoreInfo.displayName}/${form.executionMode} — the core answered its health probe.`
                  : `Readiness: ${selectedCoreInfo.displayName}/${form.executionMode} — the core did not answer its health probe; launches may fail admission.`}
            </div>
          )}

          {form.executionMode === 'HOST' && (
            <>
              <label htmlFor="add-agent-workspace-mode" className="mt-2 mb-1 block text-[10.5px] font-semibold tracking-[.8px] text-muted-foreground uppercase">
                Host workspace mode
              </label>
              <select
                id="add-agent-workspace-mode"
                className="w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                value={form.workspaceMode}
                onChange={(e) => {
                  const workspaceMode = e.target.value as WorkspaceMode;
                  setForm((prev) => ({
                    ...prev,
                    workspaceMode,
                    // Base ref applies only to a worktree.
                    workspaceBaseRef: workspaceMode === 'DIRECT' ? '' : prev.workspaceBaseRef,
                  }));
                }}
              >
                <option value="WORKTREE">Worktree (managed from the admitted repository)</option>
                <option value="DIRECT">Direct (an explicitly selected trusted directory)</option>
              </select>

              {form.workspaceMode === 'WORKTREE' ? (
                <>
                  <label htmlFor="add-agent-workspace-path" className="mt-2 mb-1 block text-[10.5px] font-semibold tracking-[.8px] text-muted-foreground uppercase">
                    Repository path
                  </label>
                  <input
                    id="add-agent-workspace-path"
                    type="text"
                    className="w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                    value={form.workspacePath}
                    placeholder="e.g. /srv/repos/atlas"
                    onChange={(e) => setForm({ ...form, workspacePath: e.target.value })}
                  />
                  <label htmlFor="add-agent-workspace-base-ref" className="mt-2 mb-1 block text-[10.5px] font-semibold tracking-[.8px] text-muted-foreground uppercase">
                    Base ref (optional)
                  </label>
                  <input
                    id="add-agent-workspace-base-ref"
                    type="text"
                    className="w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                    value={form.workspaceBaseRef}
                    placeholder="e.g. main"
                    onChange={(e) => setForm({ ...form, workspaceBaseRef: e.target.value })}
                  />
                </>
              ) : (
                <>
                  <label htmlFor="add-agent-workspace-path" className="mt-2 mb-1 block text-[10.5px] font-semibold tracking-[.8px] text-muted-foreground uppercase">
                    Direct directory
                  </label>
                  <input
                    id="add-agent-workspace-path"
                    type="text"
                    className="w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
                    value={form.workspacePath}
                    placeholder="Trusted backend-local directory"
                    onChange={(e) => setForm({ ...form, workspacePath: e.target.value })}
                  />
                  <div className="mt-1.5 text-[11px] text-muted-foreground">
                    Direct is never inferred from the browser's location and never falls back to
                    a worktree; it leases exactly the directory you name here.
                  </div>
                </>
              )}
            </>
          )}

          <div className="mt-2.5">
            <label className="mt-2 mb-1 block text-[10.5px] font-semibold tracking-[.8px] text-muted-foreground uppercase">
              Recommended skills <span className="font-normal tracking-normal text-muted-foreground normal-case">· {selectedSkills.size} selected</span>
            </label>
            <div className="max-h-[120px] overflow-y-auto rounded-lg border border-border p-1.5">
              {(roleDefaults?.skills ?? []).length === 0 && (
                <div className="text-xs text-muted-foreground">No default skills for this role yet.</div>
              )}
              {(roleDefaults?.skills ?? []).map((s) => (
                <label key={s.id} className="flex items-center gap-2 py-0.5 text-xs">
                  <input
                    type="checkbox"
                    checked={selectedSkills.has(s.id)}
                    onChange={(e) => setSelectedSkills((p) => toggle(p, s.id, e.target.checked))}
                  />
                  <span>{s.name}</span>
                </label>
              ))}
            </div>
          </div>

          {selectionError && (
            <div className="mt-2.5 text-[11.5px] text-warning">{selectionError}</div>
          )}
          {error && (
            <div className="mt-2.5">
              <ErrorNotice presented={error} />
            </div>
          )}

          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              className="btn inline-flex h-8 items-center justify-center rounded-lg border border-border bg-background px-2.5 text-sm font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
              onClick={closeDialog}
              disabled={createMutation.isPending}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn primary inline-flex h-8 items-center justify-center rounded-lg border border-transparent bg-primary px-2.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/80 disabled:opacity-50"
              disabled={createMutation.isPending || submissionBlocked}
            >
              {createMutation.isPending ? 'Hiring…' : 'Hire Agent'}
            </button>
          </div>
        </form>
      </div>

      {/* Bulk retire confirmation — shared destructive-action dialog (Task 10) */}
      <ConfirmDialog
        open={confirmingRetire}
        title="Retire selected agents?"
        message={
          <>
            You are about to retire <strong>{selectedAgents.size}</strong> agent(s). They will be
            removed from the active crew.
          </>
        }
        danger
        onConfirm={confirmRetire}
        onCancel={cancelRetire}
      />
    </PageFrame>
  );
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2) + 'M';
  if (n >= 1_000)     return (n / 1_000).toFixed(1) + 'k';
  return String(n);
}
