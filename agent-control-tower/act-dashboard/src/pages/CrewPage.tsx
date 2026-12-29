import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Eraser, Sparkles, TriangleAlert, X } from 'lucide-react';
import { listAgents, createAgent, getTemplates, getRoleDefaults, setAgentSkills, retireAgent } from '../api/agents';
import {
  getOrcaCapabilities,
  orcaAgentIdOf,
  orcaAgentLabelOf,
  orcaModelsFor,
  type OrcaCapabilities,
} from '../api/orcaRuntime';
import { OrcaRoutingFields, type OrcaRoutingValue } from '../components/OrcaRoutingFields';
import { getAgentTelemetry, getSummary } from '../api/dashboard';
import { listAdkProviders, getAdkProviderHealth } from '../api/adk';
import { listProviders } from '../api/llmProviders';
import { presentError, type PresentedError } from '../api/errorPresentation';
import { apiErrorMessage } from '../api/operatorSession';
import { sanitizeTechnicalText } from '../utils/reference';
import { isOrcaAgentHidden, useHiddenOrcaAgents } from '../utils/hiddenOrcaAgents';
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
import { Button } from '../components/ui/button';
import { ChoiceControl } from '../components/ui/choice-control';
import { Field } from '../components/ui/field';
import { Input } from '../components/ui/input';
import { Select } from '../components/ui/select';
import { StatTile } from '../components/layout/StatTile';


interface CreateAgentError extends Error {
  agentCreated?: boolean;
}

/**
 * Crew view — a "control room" for the agent roster.
 *
 * Layout:
 *  1. PageHeader (one h1) with the roster actions.
 *  2. Live cost banner derived from the current roster.
 *  3. Active agent grid (rendered as <AgentCard>), with origin-classified
 *     test/stale fixtures folded into one reachable disclosure.
 *  4. Hire-from-catalog template grid (<AgentCatalog>).
 *
 * C (Task 09): the whole surface — cards, test/stale rail, catalog, the
 * Add-Agent form and the retire controls — reads at the C component scale.
 * The Add-Agent flow keeps the roster page in place; its `.mini-scrim` /
 * `.mini-dialog open` hooks remain because the crew E2E flows wait for them.
 * The dialog selects the governed core explicitly from the provider inventory,
 * the execution mode through an explicit picker (Host is never preselected)
 * and, for Host runs, the workspace binding (worktree default, base ref, or an
 * explicitly selected Direct directory). A removed-core value renders as an
 * explicit unsupported state instead of silently falling back to another core.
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
  orca: OrcaRoutingValue;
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
  orca: {
    orcaAgentId: '',
    orcaModelId: '',
    orcaEffort: '',
    worktreeMode: 'EPHEMERAL',
    worktreeSelector: '',
  },
};

const EXECUTION_MODE_LABELS: Record<ExecutionMode, string> = {
  SANDBOX: 'Sandbox',
  HOST: 'Host',
  REMOTE: 'Remote',
};

/** The execution contract's documented modes; a core's declared list wins over it. */
const DOCUMENTED_EXECUTION_MODES: ExecutionMode[] = ['SANDBOX', 'HOST', 'REMOTE'];

function parseExecutionMode(value: unknown): ExecutionMode | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return (DOCUMENTED_EXECUTION_MODES as string[]).includes(normalized)
    ? (normalized as ExecutionMode)
    : null;
}

const MODE_KEYS = ['executionMode', 'executionModeId', 'runtimeMode', 'fleetMode', 'mode', 'runtime'] as const;

/**
 * The active fleet execution mode, when either the Orca capabilities payload
 * or an existing non-retired fleet agent reports it. The fleet is uniform (the
 * backend refuses a mixed runtime), so either source describes the same fleet;
 * an absent or malformed value is unknown, never guessed.
 */
function fleetExecutionModeOf(
  agents: Agent[] | undefined,
  capabilities: OrcaCapabilities | undefined,
): ExecutionMode | null {
  const cap = capabilities as unknown as Record<string, unknown> | undefined;
  if (cap) {
    for (const key of MODE_KEYS) {
      const mode = parseExecutionMode(cap[key]);
      if (mode) return mode;
    }
    for (const nestedKey of ['runtime', 'fleet', 'status', 'capabilities']) {
      const nested = cap[nestedKey];
      if (!nested || typeof nested !== 'object' || Array.isArray(nested)) continue;
      const record = nested as Record<string, unknown>;
      for (const key of MODE_KEYS) {
        const mode = parseExecutionMode(record[key]);
        if (mode) return mode;
      }
    }
  }
  const fleetAgent = (agents ?? []).find(
    (agent) => agent.healthStatus !== 'RETIRED'
      && agent.adkProvider !== undefined
      && parseExecutionMode(agent.executionMode) !== null,
  );
  return fleetAgent ? parseExecutionMode(fleetAgent.executionMode) : null;
}

/**
 * Explicit execution-mode selector. The trigger displays exactly the current
 * mode; choosing another mode — including Host — is an explicit action in the
 * opened list, so no mode is ever selected implicitly.
 *
 * C (Task 09): the label, control and helper copy are the shared Field anatomy;
 * the trigger is a control-sized button (raised to 44px at coarse pointers by
 * the shared rule) with a decorative Lucide chevron.
 */
function ExecutionModePicker({
  id,
  value,
  modes,
  disabled,
  onChange,
}: {
  id: string;
  value: ExecutionMode;
  modes: ExecutionMode[];
  disabled: boolean;
  onChange: (mode: ExecutionMode) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Field id={id} label="Execution mode">
      {(control) => (
        <div className="relative">
          {/* A `<button>` is not reliably named by the Field's `<label>` in
              real AT, so the trigger carries the name explicitly and still
              announces the current mode. */}
          <button
            {...control}
            type="button"
            className="flex h-8 w-full items-center justify-between rounded-sm border border-input bg-transparent px-2.5 text-left text-[13px] leading-5 text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50"
            aria-haspopup="listbox"
            aria-expanded={open}
            aria-label={`Execution mode: ${EXECUTION_MODE_LABELS[value]}`}
            disabled={disabled}
            onClick={() => setOpen((prev) => !prev)}
          >
            {EXECUTION_MODE_LABELS[value]}
            <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          </button>
          {open && (
            <div
              role="listbox"
              aria-label="Execution modes"
              className="absolute inset-x-0 top-full z-30 mt-1 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-lg"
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
                  className={`flex min-h-11 w-full items-center rounded-sm px-2.5 text-left text-[13px] leading-5 text-foreground ${
                    mode === value ? 'bg-primary/15' : 'hover:bg-muted'
                  }`}
                >
                  {EXECUTION_MODE_LABELS[mode]}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </Field>
  );
}

export default function CrewPage() {
  const queryClient = useQueryClient();
  const [hiddenAgents] = useHiddenOrcaAgents();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState<AddAgentForm>(EMPTY_FORM);
  const [error, setError] = useState<PresentedError | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [customModelSelected, setCustomModelSelected] = useState(false);
  // C02: the missing-name validation belongs to the Name field, not to a
  // floating notice; server/admission errors keep the shared ErrorNotice.
  const [nameError, setNameError] = useState<string | null>(null);
  // H3 bulk retire selection.
  const [selectedAgents, setSelectedAgents] = useState<Set<string>>(new Set());
  const [retireBusy, setRetireBusy] = useState(false);
  const [retireNote, setRetireNote] = useState<string | null>(null);
  const [retireNoteFailed, setRetireNoteFailed] = useState(false);
  // Bulk retire is destructive, so it is gated behind a confirmation: the
  // Retire selected… control only opens this flag, never the retire itself.
  const [confirmingRetire, setConfirmingRetire] = useState(false);
  const [selectedSkills, setSelectedSkills] = useState<Set<string>>(new Set());
  // Add-Agent dialog containment (Task 09 review). The surface claims
  // aria-modal, so it owns focus while open: the opener is captured before
  // the programmatic focus, Tab is trapped inside, Escape closes it, and the
  // opener is restored on every close path (cancel, backdrop, Escape, hire).
  const addAgentDialogRef = useRef<HTMLDivElement | null>(null);
  const addAgentOpenerRef = useRef<HTMLElement | null>(null);
  // A fleet-mode default applies until the operator explicitly picks a mode.
  const modeTouchedRef = useRef(false);

  const toggle = (prev: Set<string>, id: string, on: boolean) => {
    const next = new Set(prev);
    if (on) next.add(id); else next.delete(id);
    return next;
  };

  const { data: agents, isLoading, error: queryError, refetch: refetchAgents } = useQuery({
    queryKey: ['agents'],
    queryFn: listAgents,
  });

  // CREW-F13: template defaults (model/provider) may not match the provisioned
  // LLM providers. Read the inventory while the Add Agent dialog is open so the
  // dialog can warn before the operator hires an agent that cannot reach a model.
  const { data: llmProviders } = useQuery({
    queryKey: ['llm-providers'],
    queryFn: listProviders,
    enabled: dialogOpen,
    retry: false,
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

  // Orca discovery: agents/models/worktrees feed the routing controls. Absent
  // capabilities (runtime unreachable) leave the selectors on their defaults
  // and custom input fallback instead of blocking agent creation.
  const { data: orcaCapabilities } = useQuery({
    queryKey: ['orca-capabilities'],
    queryFn: () => getOrcaCapabilities(false),
    enabled: dialogOpen,
    retry: false,
  });

  const provisionedProviders = useMemo(() => llmProviders ?? [], [llmProviders]);

  // Every discovered native model, including Qoder's, is surfaced in the
  // default AI Engine & Model selector without requiring the Orca CLI override.
  const discoveredOrcaModels = useMemo(() => {
    if (!orcaCapabilities) return [] as Array<{
      agentId: string;
      agentLabel: string;
      modelId: string;
      label: string;
    }>;
    const agentEntries = Array.isArray(orcaCapabilities.agents) ? orcaCapabilities.agents : [];
    const agentIds: string[] = [];
    const labelById = new Map<string, string>();
    for (const entry of agentEntries) {
      const id = orcaAgentIdOf(entry);
      if (!id) continue;
      if (!agentIds.includes(id)) agentIds.push(id);
      const label = orcaAgentLabelOf(entry).replace(/\s*\([^)]*\)\s*$/, '').trim();
      if (label) labelById.set(id, label);
    }
    const modelsByAgent = orcaCapabilities.modelsByAgent;
    if (modelsByAgent && typeof modelsByAgent === 'object' && !Array.isArray(modelsByAgent)) {
      for (const key of Object.keys(modelsByAgent as Record<string, unknown>)) {
        if (!agentIds.includes(key)) agentIds.push(key);
      }
    }
    const found: Array<{
      agentId: string;
      agentLabel: string;
      modelId: string;
      label: string;
    }> = [];
    for (const agentId of agentIds) {
      const isActiveSelection = form.orca.orcaAgentId.trim().toLowerCase()
        === agentId.trim().toLowerCase();
      if (!isActiveSelection && isOrcaAgentHidden(agentId, hiddenAgents)) continue;
      for (const model of orcaModelsFor(orcaCapabilities, agentId)) {
        if (found.some((o) => o.agentId === agentId && o.modelId === model.id)) continue;
        found.push({
          agentId,
          agentLabel: labelById.get(agentId) ?? agentId,
          modelId: model.id,
          label: model.label,
        });
      }
    }
    return found;
  }, [orcaCapabilities, hiddenAgents, form.orca.orcaAgentId]);

  const llmModelOptions = useMemo(() => {
    const options: Array<{ model: string; label: string }> = [];
    for (const provider of provisionedProviders) {
      const model = provider.defaultModel?.trim();
      if (!model) continue;
      if (options.some((existing) => existing.model === model)) continue;
      options.push({ model, label: `${provider.name} · ${model}` });
    }
    return options;
  }, [provisionedProviders]);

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

  const fleetMode = fleetExecutionModeOf(agents, orcaCapabilities);

  // Initialize the execution mode from the active fleet runtime on dialog open
  // (when the selected core supports it) so the first submit does not collide
  // with the backend's uniform-runtime admission (409). An operator's explicit
  // choice is never overwritten.
  useEffect(() => {
    if (!dialogOpen || modeTouchedRef.current) return;
    if (!fleetMode || !supportedModes.includes(fleetMode)) return;
    setForm((prev) =>
      prev.executionMode === fleetMode ? prev : { ...prev, executionMode: fleetMode },
    );
  }, [dialogOpen, fleetMode, supportedModes]);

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
      // The header's "Agents" KPI is the dashboard summary, not the roster list;
      // refreshing it here keeps the count in step with the card grid.
      queryClient.invalidateQueries({ queryKey: ['dashboard-summary'], refetchType: 'active' });
      setDialogOpen(false);
      setForm(EMPTY_FORM);
      setError(null);
    },
    onError: (err: unknown) => {
      const e = err as CreateAgentError;
      if (e?.agentCreated) {
        queryClient.invalidateQueries({ queryKey: ['agents'], refetchType: 'active' });
        queryClient.invalidateQueries({ queryKey: ['dashboard-summary'], refetchType: 'active' });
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

  // D2: test/stale fixtures belong to the harness, not the home crew. An
  // authoritative origin decides (E2E folds, USER never does); a record without
  // one falls back to the `e2e-` harness name so the rail stays reachable on the
  // current backend, which serves no origin yet. The real crew renders first in
  // the grid; fixtures fold into a collapsed section so they stay reachable
  // (and selectable) without crowding the roster.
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
    let runsWithoutUsage = 0;
    let quietCount = 0;
    for (const a of activeAgents) {
      if (a.healthStatus === 'UNHEALTHY') continue;
      const t = telemetryByAgent.get(a.id);
      totalTokens += t?.totalTokensToday ?? 0;
      totalRuns += t?.runCountToday ?? 0;
      // L3: a zero beside recorded runs means nothing was measured, not a
      // measured zero. Count those runs so the banner can say "not reported".
      if (t && t.runCountToday > 0 && t.totalTokensToday === 0) {
        runsWithoutUsage += t.runCountToday;
      }
      if ((t?.runCountToday ?? 0) === 0) quietCount += 1;
    }
    return {
      totalTokens,
      totalRuns,
      runsWithoutUsage,
      quietCount,
      onlineCount: activeAgents.filter(a => a.healthStatus !== 'UNHEALTHY').length,
      idleCount: activeAgents.filter(a => a.healthStatus === 'DEGRADED').length,
    };
  }, [activeAgents, telemetryByAgent]);

  // The aggregate only exists once a telemetry read has answered; before that
  // (loading, or a failed first read) a token total is unknown, not zero.
  const telemetryMissing = telemetryList === undefined;

  // H3: one-click preset for obvious leftovers (e2e test agents / unhealthy).
  const leftoverAgents = useMemo(
    () => activeAgents.filter((a) => a.name.startsWith('e2e-') || a.healthStatus === 'UNHEALTHY'),
    [activeAgents],
  );

  // The tile is scoped to today, so its silence count is too: an older silent
  // run must not turn today's zero into "not reported".
  const silentRuns = dashboardSummary?.runsWithoutUsageToday ?? 0;
  const tokensUnrecorded = costSummary.totalTokens === 0 && silentRuns > 0;

  const selectLeftovers = () => {
    setRetireNoteFailed(false);
    if (leftoverAgents.length === 0) {
      setRetireNote('No leftover agents found (e2e-* / UNHEALTHY).');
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
    const failures: string[] = [];
    for (const id of [...selectedAgents]) {
      try {
        await retireAgent(id);
      } catch (e) {
        // The backend's own text, never the bare transport message.
        // UX-03: name the agent from the roster; an unknown one is human text,
        // never an eight-character slice of a technical id.
        const agentName =
          activeAgents.find((a) => a.id === id)?.name?.trim() || 'Unknown agent';
        failures.push(
          `${agentName}: ${sanitizeTechnicalText(apiErrorMessage(e, (e as Error)?.message ?? 'failed'))}`,
        );
      }
    }
    setSelectedAgents(new Set());
    setRetireBusy(false);
    setRetireNoteFailed(failures.length > 0);
    setRetireNote(
      failures.length
        ? `Some retires failed — ${failures.join('; ')}`
        : 'Selected agents retired.',
    );
    queryClient.invalidateQueries({ queryKey: ['agents'] });
    // Retire changes the active crew size the header KPI counts.
    queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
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

  // CREW-F13: effective template model/provider vs the configured providers.
  const selectedTemplate = templates?.find((t) => t.role === form.role);
  const effectiveModel = form.model.trim() || selectedTemplate?.model || '';
  const effectiveProvider = selectedTemplate?.provider ?? '';
  const modelUnprovisioned = provisionedProviders.length > 0
    && effectiveModel !== ''
    && !provisionedProviders.some((p) => p.defaultModel === effectiveModel);
  const providerUnprovisioned = provisionedProviders.length > 0
    && effectiveProvider !== ''
    && !provisionedProviders.some((p) => p.id === effectiveProvider || p.name === effectiveProvider);
  const templateMismatch = modelUnprovisioned || providerUnprovisioned;
  const provisionedModelList = provisionedProviders
    .map((p) => (p.defaultModel ? `${p.id}/${p.defaultModel}` : p.id))
    .join(', ');
  // The warning must name what actually mismatches: an operator-typed Model is
  // not a "template default", and a provider-only mismatch is the template's.
  const typedModel = form.model.trim();
  const mismatchSubject = typedModel
    ? `Model ${typedModel}${providerUnprovisioned && effectiveProvider ? ` / template provider ${effectiveProvider}` : ''}`
    : `Template default ${effectiveModel || 'model'}${effectiveProvider ? ` / ${effectiveProvider}` : ''}`;

  const currentOrcaModelValue = form.orca.orcaModelId !== ''
    ? `orca:${form.orca.orcaAgentId}:${form.orca.orcaModelId}`
    : '';
  const currentLlmModelValue = form.model.trim() !== '' ? `llm:${form.model.trim()}` : '';
  const unifiedModelValue = customModelSelected
    ? '__custom__'
    : currentOrcaModelValue || currentLlmModelValue || '';
  const currentOrcaModelKnown = discoveredOrcaModels.some(
    (option) => option.agentId === form.orca.orcaAgentId && option.modelId === form.orca.orcaModelId,
  );
  const currentLlmModelKnown = llmModelOptions.some(
    (option) => option.model === form.model.trim(),
  );

  // One selector writes whichever underlying routing/model state the chosen
  // option represents, keeping the submit payload contract unchanged.
  const handleEngineModelChange = (next: string) => {
    if (next === '__custom__') {
      setCustomModelSelected(true);
      setForm((prev) => ({
        ...prev,
        orca: { ...prev.orca, orcaModelId: '' },
      }));
      return;
    }
    setCustomModelSelected(false);
    if (next === '') {
      setForm((prev) => ({
        ...prev,
        model: '',
        orca: { ...prev.orca, orcaModelId: '' },
      }));
      return;
    }
    if (next.startsWith('orca:')) {
      const rest = next.slice('orca:'.length);
      const separator = rest.indexOf(':');
      const agentId = separator === -1 ? '' : rest.slice(0, separator);
      const modelId = separator === -1 ? rest : rest.slice(separator + 1);
      setForm((prev) => ({
        ...prev,
        model: '',
        orca: {
          ...prev.orca,
          orcaAgentId: agentId !== '' ? agentId : prev.orca.orcaAgentId,
          orcaModelId: modelId,
        },
      }));
      return;
    }
    if (next.startsWith('llm:')) {
      setForm((prev) => ({
        ...prev,
        model: next.slice('llm:'.length),
        orca: { ...prev.orca, orcaModelId: '' },
      }));
    }
  };

  const openDialog = useCallback(() => {
    const active = document.activeElement;
    addAgentOpenerRef.current =
      active instanceof HTMLElement && active !== document.body ? active : null;
    setForm(EMPTY_FORM);
    setError(null);
    setNameError(null);
    setSelectedSkills(new Set());
    setAdvancedOpen(false);
    setCustomModelSelected(false);
    modeTouchedRef.current = false;
    setDialogOpen(true);
  }, []);

  const closeDialog = useCallback(() => {
    if (createMutation.isPending) return;
    setDialogOpen(false);
    setError(null);
    setNameError(null);
  }, [createMutation.isPending]);

  // Restore the durable opener on every close path, including the success
  // path where the mutation callback closes the dialog. The effect owns the
  // dialog's mounted lifetime, so cleanup runs exactly when it disappears.
  useEffect(() => {
    if (!dialogOpen) return;
    const opener = addAgentOpenerRef.current;
    return () => {
      addAgentOpenerRef.current = null;
      if (opener?.isConnected) opener.focus();
    };
  }, [dialogOpen]);

  // Escape dismisses and Tab cycles inside the dialog. The listener lives on
  // the window because a click on static dialog chrome (title/copy) moves
  // focus to <body>; a dialog-scoped handler would then miss the next Tab and
  // let focus reach the page behind. Same containment policy as the shared
  // ConfirmDialog; no new dialog engine.
  useEffect(() => {
    if (!dialogOpen) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeDialog();
        return;
      }
      if (event.key !== 'Tab') return;
      const dialog = addAgentDialogRef.current;
      if (!dialog) return;
      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getAttribute('aria-hidden') !== 'true');
      event.preventDefault();
      if (focusables.length === 0) {
        dialog.focus();
        return;
      }
      const active = document.activeElement;
      const index = active instanceof HTMLElement ? focusables.indexOf(active) : -1;
      const step = event.shiftKey ? -1 : 1;
      const next =
        index === -1
          ? focusables[event.shiftKey ? focusables.length - 1 : 0]
          : focusables[(index + step + focusables.length) % focusables.length];
      next?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dialogOpen, closeDialog]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const name = form.name.trim();
    if (!name) {
      setNameError('Name is required');
      return;
    }
    if (name.length > 100) {
      setNameError('Name must be 100 characters or fewer');
      return;
    }
    setNameError(null);
    if (submissionBlocked) {
      // The blocking selection problem is already rendered in the dialog and the
      // submit control is disabled while it is present; the still-loading
      // inventory is likewise not submittable (no core could be named yet).
      return;
    }
    const selectedTemplate = templates?.find((t) => t.role === form.role);
    // CREW-F13: templates leave provider empty to inherit the active LLM provider
    // default. Never substitute a hardcoded alias (e.g. 'openai') for that empty
    // default -- omit provider so the backend resolves the active provider.
    const templateProvider = selectedTemplate?.provider?.trim() || undefined;
    const body: CreateAgentRequest = {
      name,
      agentType: selectedTemplate?.agentType || 'ADK',
      role: form.role,
      model: form.model.trim() || selectedTemplate?.model || undefined,
      provider: templateProvider,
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
    // Orca-native routing: omitted when left on defaults so existing payloads
    // stay byte-identical for callers that never touch these selectors.
    const orcaAgentId = form.orca.orcaAgentId.trim();
    const orcaModelId = form.orca.orcaModelId.trim();
    const worktreeSelector = form.orca.worktreeSelector.trim();
    if (orcaAgentId !== '') body.orcaAgentId = orcaAgentId;
    if (orcaModelId !== '') body.orcaModelId = orcaModelId;
    if (form.orca.orcaEffort !== '') body.orcaEffort = form.orca.orcaEffort;
    if (form.orca.worktreeMode !== 'EPHEMERAL' || worktreeSelector !== '') {
      body.worktreeMode = form.orca.worktreeMode;
      if (form.orca.worktreeMode !== 'EPHEMERAL' && worktreeSelector !== '') {
        body.worktreeSelector = worktreeSelector;
      }
    }
    createMutation.mutate(body);
  };

  // Dialog rows use the shared Field/Input/Select anatomy at the 32px control
  // height and 13/20 label scale.
  const dialogFieldOverrides =
    '[&_label]:mt-0 [&_label]:mb-0 [&_label]:text-[13px] [&_label]:leading-5'
    + ' [&_label]:normal-case [&_label]:tracking-normal [&_label]:text-foreground'
    + ' [&_p]:m-0 [&_p]:text-xs [&_p]:leading-[18px]';
  const dialogControlClass =
    'h-8';

  return (
    <PageFrame>
      <section className="view-zone" data-view="crew" style={{ display: 'block' }}>
        <PageHeader
          title="Crew"
          description="Agents on the crew, workload signals, and a hiring catalog of pre-configured roles."
          actions={
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={noLeftovers}
                title={
                  noLeftovers
                    ? 'No leftover agents (e2e-* or unhealthy) — nothing to select.'
                    : `Select ${leftoverAgents.length} leftover agent(s) for bulk retire`
                }
                onClick={selectLeftovers}
              >
                <Eraser className="size-4" aria-hidden="true" /> Select cleanup candidates ({leftoverAgents.length})
              </Button>
              <Button size="sm" onClick={openDialog}>
                <Sparkles className="size-4" aria-hidden="true" /> + Add Agent
              </Button>
            </>
          }
        />

        {/* Crew activity: two neutral counts — the roster header already names
            the crew size, so this block adds only the day's usage. */}
        <div className="mb-4">
          <SectionCard title="Crew Activity" meta="today">
            {telemetryError && (
              <div className="mb-2 flex items-start gap-2 text-xs leading-[18px] text-warning">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                <span>Telemetry temporarily unavailable — showing cached or zero values.</span>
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
            <div className="crew-empty px-3 py-7 text-center text-sm leading-[22px] text-muted-foreground">Loading crew…</div>
          )}
          {queryError && !isLoading && (
            <div className="px-3 py-4">
              <ErrorNotice
                presented={presentError(queryError, 'Failed to load agents.')}
                onRetry={() => { void refetchAgents(); }}
              />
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
            <div className="crew-grid grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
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
              real crew — the roster reads as the crew, not as test history. */}
          {!isLoading && testAgents.length > 0 && (
            <details className="mt-3 border-t border-border pt-2" data-testid="crew-test-rail">
              <summary className="cursor-pointer px-1 py-1 text-xs leading-[18px] font-medium text-muted-foreground">
                Test / stale ({testAgents.length})
              </summary>
              <div className="crew-test-grid mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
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
            <div className="mt-3 flex flex-wrap items-center gap-2.5 rounded-lg border border-dashed border-primary/40 px-3 py-2">
              <span className="text-[13px] leading-5 text-foreground">{selectedAgents.size} selected</span>
              <span className="flex-1" />
              <Button
                variant="destructive"
                size="sm"
                disabled={retireBusy}
                onClick={() => setConfirmingRetire(true)}
              >
                Retire selected…
              </Button>
            </div>
          )}
          {retireNote && (
            <div
              role="status"
              className={`mt-2 flex items-start gap-2 text-[13px] leading-5 ${
                retireNoteFailed ? 'text-warning' : 'text-muted-foreground'
              }`}
            >
              {retireNoteFailed
                ? <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                : <Eraser className="mt-0.5 size-4 shrink-0" aria-hidden="true" />}
              <span className="min-w-0 break-words wrap-anywhere">{retireNote}</span>
            </div>
          )}
        </SectionCard>

        {/* Catalog */}
        <div className="mt-4">
          <SectionCard title="Hire from Catalog">
            <p className="mb-2 text-xs leading-[18px] text-muted-foreground">
              Deploy a pre-configured role.
            </p>
            <AgentCatalog />
          </SectionCard>
        </div>
      </section>

      {/* Add Agent dialog. The `mini-scrim` / `mini-dialog open` hooks stay
          because the crew E2E flows wait for them; token utilities paint it. */}
      {dialogOpen && (
        <>
          <div
            className="mini-scrim open fixed inset-0 z-50 bg-black/50"
            onClick={closeDialog}
            aria-hidden="true"
          />
          <div
            ref={addAgentDialogRef}
            className="mini-dialog open fixed top-1/2 left-1/2 z-50 max-h-[85vh] w-[min(440px,92vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl bg-card p-5 pt-6 text-card-foreground shadow-2xl"
            role="dialog"
            aria-modal="true"
            aria-labelledby="add-agent-title"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <h3 id="add-agent-title" className="pt-1 text-[18px] leading-snug font-semibold text-foreground">
                Add Agent
              </h3>
              <button
                type="button"
                aria-label="Close"
                className="-mt-1 inline-flex size-8 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50"
                disabled={createMutation.isPending}
                onClick={closeDialog}
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>
            <p className="mt-1 mb-3 text-sm leading-[22px] text-muted-foreground">
              Provision a new agent on the crew. Its configuration and assigned skills appear in the
              drawer afterwards.
            </p>
            <form onSubmit={handleSubmit} className={`flex flex-col gap-3 ${dialogFieldOverrides}`}>
              <Field id="add-agent-name" label="Name" error={nameError ?? undefined}>
                {(control) => (
                  <Input
                    {...control}
                    autoFocus
                    value={form.name}
                    maxLength={100}
                    placeholder="e.g. Atlas-7 · Release Steward"
                    className={dialogControlClass}
                    onChange={(e) => {
                      setNameError(null);
                      setForm({ ...form, name: e.target.value });
                    }}
                  />
                )}
              </Field>

              <Field id="add-agent-role" label="What should it help with? (Role)">
                {(control) => (
                  <Select
                    {...control}
                    value={form.role}
                    className={dialogControlClass}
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
                  </Select>
                )}
              </Field>

              <Field
                id="add-agent-engine-model"
                label="AI Engine & Model"
                description="Pick a discovered model, or choose Custom model to type one."
              >
                {(control) => (
                  <Select
                    {...control}
                    value={unifiedModelValue}
                    className={dialogControlClass}
                    onChange={(e) => handleEngineModelChange(e.target.value)}
                  >
                    <option value="">
                      {selectedTemplate?.model ? `Default (${selectedTemplate.model})` : 'Default'}
                    </option>
                    {discoveredOrcaModels.length > 0 && (
                      <optgroup label="Discovered models">
                        {discoveredOrcaModels.map((option) => (
                          <option
                            key={`orca:${option.agentId}:${option.modelId}`}
                            value={`orca:${option.agentId}:${option.modelId}`}
                          >
                            {option.agentLabel} · {option.label}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {form.orca.orcaModelId !== '' && !currentOrcaModelKnown && (
                      <option value={currentOrcaModelValue}>
                        {form.orca.orcaAgentId ? `${form.orca.orcaAgentId} · ` : ''}
                        {form.orca.orcaModelId}
                      </option>
                    )}
                    {llmModelOptions.length > 0 && (
                      <optgroup label="Configured LLM models">
                        {llmModelOptions.map((option) => (
                          <option key={`llm:${option.model}`} value={`llm:${option.model}`}>
                            {option.label}
                          </option>
                        ))}
                        {form.model.trim() !== '' && !currentLlmModelKnown && (
                          <option value={currentLlmModelValue}>{form.model.trim()}</option>
                        )}
                      </optgroup>
                    )}
                    {llmModelOptions.length === 0
                      && form.model.trim() !== ''
                      && !customModelSelected
                      && !currentLlmModelKnown && (
                        <option value={currentLlmModelValue}>{form.model.trim()}</option>
                      )}
                    <option value="__custom__">Custom model…</option>
                  </Select>
                )}
              </Field>

              {customModelSelected && (
                <Field id="add-agent-model" label="Custom model">
                  {(control) => (
                    <Input
                      {...control}
                      value={form.model}
                      maxLength={120}
                      placeholder="e.g. gpt-4o-mini"
                      className={dialogControlClass}
                      onChange={(e) => setForm((prev) => ({ ...prev, model: e.target.value }))}
                    />
                  )}
                </Field>
              )}

              {templateMismatch && (
                <div
                  role="status"
                  data-testid="template-provider-warning"
                  className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-2 text-xs leading-[18px] text-warning"
                >
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words wrap-anywhere">
                    {mismatchSubject} is not among the configured LLM
                    providers{provisionedModelList ? ` (${provisionedModelList})` : ''}. Set
                    Model to the active provider's model so the agent reaches a provisioned LLM.
                  </span>
                </div>
              )}

              <div className="flex flex-col gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  aria-expanded={advancedOpen}
                  aria-controls={advancedOpen ? 'add-agent-advanced' : undefined}
                  onClick={() => setAdvancedOpen((open) => !open)}
                >
                  <span className="flex flex-1 items-center justify-between gap-2">
                    <span>Advanced settings</span>
                    <ChevronDown
                      className={`size-4 transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
                      aria-hidden="true"
                    />
                  </span>
                </Button>

                {advancedOpen && (
                  <div
                    id="add-agent-advanced"
                    className="flex flex-col gap-3 border-t border-border pt-2"
                  >
                    <Field id="add-agent-core" label="Agent core">
                      {(control) => (
                        <Select
                          {...control}
                          value={form.adkProvider}
                          className={dialogControlClass}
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
                        </Select>
                      )}
                    </Field>

                    <ExecutionModePicker
                      id="add-agent-execution-mode"
                      value={form.executionMode}
                      modes={supportedModes}
                      disabled={!selectedCoreInfo}
                      onChange={(mode) => {
                        modeTouchedRef.current = true;
                        setForm((prev) => ({
                          ...prev,
                          executionMode: mode,
                          // Leaving Host drops nothing; entering Direct clears a base ref
                          // so a stale ref can never be submitted with a Direct run.
                          workspaceBaseRef: mode === 'HOST' ? prev.workspaceBaseRef : '',
                        }));
                      }}
                    />

                    {selectedCoreInfo && (
                      <div
                        className={`text-xs leading-[18px] ${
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
                        <Field id="add-agent-workspace-mode" label="Host workspace mode">
                          {(control) => (
                            <Select
                              {...control}
                              value={form.workspaceMode}
                              className={dialogControlClass}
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
                            </Select>
                          )}
                        </Field>

                        {form.workspaceMode === 'WORKTREE' ? (
                          <>
                            <Field id="add-agent-workspace-path" label="Repository path">
                              {(control) => (
                                <Input
                                  {...control}
                                  value={form.workspacePath}
                                  placeholder="e.g. /srv/repos/atlas"
                                  className={dialogControlClass}
                                  onChange={(e) => setForm({ ...form, workspacePath: e.target.value })}
                                />
                              )}
                            </Field>
                            <Field id="add-agent-workspace-base-ref" label="Base ref (optional)">
                              {(control) => (
                                <Input
                                  {...control}
                                  value={form.workspaceBaseRef}
                                  placeholder="e.g. main"
                                  className={dialogControlClass}
                                  onChange={(e) => setForm({ ...form, workspaceBaseRef: e.target.value })}
                                />
                              )}
                            </Field>
                          </>
                        ) : (
                          <>
                            <Field id="add-agent-workspace-path" label="Direct directory">
                              {(control) => (
                                <Input
                                  {...control}
                                  value={form.workspacePath}
                                  placeholder="Trusted backend-local directory"
                                  className={dialogControlClass}
                                  onChange={(e) => setForm({ ...form, workspacePath: e.target.value })}
                                />
                              )}
                            </Field>
                            <div className="text-xs leading-[18px] text-muted-foreground">
                              Direct is never inferred from the browser's location and never falls back to
                              a worktree; it leases exactly the directory you name here.
                            </div>
                          </>
                        )}
                      </>
                    )}

                    <OrcaRoutingFields
                      idPrefix="add-agent"
                      value={form.orca}
                      onChange={(orca) => setForm((prev) => ({ ...prev, orca }))}
                      capabilities={orcaCapabilities}
                      llmProviders={provisionedProviders}
                      model={form.model}
                      onModelChange={(model) => setForm((prev) => ({ ...prev, model }))}
                    />

                    <fieldset className="flex flex-col gap-1.5">
                      <legend className="text-[13px] leading-5 font-medium text-foreground">
                        Recommended skills{' '}
                        <span className="text-xs font-normal text-muted-foreground">
                          · {selectedSkills.size} selected
                        </span>
                      </legend>
                      <div className="max-h-[140px] overflow-y-auto rounded-sm border border-border p-1">
                        {(roleDefaults?.skills ?? []).length === 0 && (
                          <div className="px-1 py-2 text-xs leading-[18px] text-muted-foreground">
                            No default skills for this role yet.
                          </div>
                        )}
                        {(roleDefaults?.skills ?? []).map((s) => (
                          <label
                            key={s.id}
                            className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-sm px-1 text-[13px] leading-5"
                          >
                            <ChoiceControl
                              type="checkbox"
                              className="cursor-pointer dark:[color-scheme:dark]"
                              aria-label={`Select skill ${s.name}`}
                              checked={selectedSkills.has(s.id)}
                              onChange={(e) => setSelectedSkills((p) => toggle(p, s.id, e.target.checked))}
                            />
                            <span className="min-w-0 break-words">{s.name}</span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  </div>
                )}
              </div>

              {selectionError && (
                <div role="alert" className="my-1 flex shrink-0 items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-2 text-xs leading-[18px] text-warning">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 break-words wrap-anywhere">{selectionError}</span>
                </div>
              )}
              {error && (
                <div className="my-1 shrink-0">
                  <ErrorNotice presented={error} />
                </div>
              )}

              <div className="sticky bottom-0 z-10 flex shrink-0 justify-end gap-2 bg-card pt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={closeDialog}
                  disabled={createMutation.isPending}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  busy={createMutation.isPending}
                  busyLabel="Hiring…"
                  disabled={submissionBlocked}
                >
                  Hire Agent
                </Button>
              </div>
            </form>
          </div>
        </>
      )}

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
