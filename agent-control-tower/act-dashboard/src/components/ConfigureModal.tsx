import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { SettingsPage } from '../pages/SettingsPage';
import { SystemConfigPanel } from './SystemConfigPanel';
import { RuntimeCredentialsCard } from './RuntimeCredentialsCard';
import { LiveCredentialsCard } from './LiveCredentialsCard';
import { GitCredentialCard } from './GitCredentialCard';
import { ConfirmDialog } from './ConfirmDialog';
import { listSkills } from '../api/skills';
import { applyFleetRuntime, listAgents } from '../api/agents';
import { listAdkProviders } from '../api/adk';
import { presentError } from '../api/errorPresentation';
import { ErrorNotice } from './ErrorNotice';
import { composeRuntimes } from '../utils/runtimeComposition';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Field } from './ui/field';
import { Select } from './ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import type { ExecutionMode } from '../types';

interface SkillRow {
  name: string;
  category: string;
  description: string;
}

// B2: Skills are loaded from the backend skill registry (GET /api/v1/skills), not hardcoded.
// The registry has no permission field — the UI must not invent one (Task 12).

export function ConfigureModal({ initialTab = 'skills' }: { initialTab?: string } = {}) {
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<string>(initialTab);
  const modalRef = useRef<HTMLDivElement>(null);
  // The durable opener a close returns focus to. Captured before focus moves
  // into the modal, never overwritten by a control inside the modal.
  const openerRef = useRef<HTMLElement | null>(null);

  // B2: Skills tab is backed by the real skill registry (GET /api/v1/skills), not hardcoded data.
  const { data: realSkills } = useQuery({ queryKey: ['skills'], queryFn: () => listSkills(), enabled: open });
  const skills: SkillRow[] = (realSkills ?? []).map((s) => ({
    name: s.name,
    category: s.category ?? 'General',
    description: s.description ?? '',
  }));

  const close = useCallback(() => setOpen(false), []);

  // Listen for the rail-nav custom event that opens the modal. The event may
  // carry { detail: { tab } } to open directly on a specific tab (the Overview
  // runtime card uses it).
  useEffect(() => {
    const handler = (e: Event) => {
      const active = document.activeElement;
      if (
        active instanceof HTMLElement
        && active !== document.body
        && !modalRef.current?.contains(active)
      ) {
        openerRef.current = active;
      }
      setOpen(true);
      const tab = (e as CustomEvent<{ tab?: string }>).detail?.tab;
      if (tab) setActiveTab(tab);
    };
    window.addEventListener('act:open-configure', handler);
    return () => window.removeEventListener('act:open-configure', handler);
  }, []);

  // Escape closes the modal when it is open. A nested confirmation owns the
  // first Escape: while one is up, this layer stays open (the topmost dialog
  // dismisses, not both). The overlay check is the same one TaskDrawer uses.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('.modal-overlay')) return;
      close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  // Opening moves focus into the dialog (its selected tab) and closing returns
  // it to the durable opener. Without both, an aria-modal surface leaves the
  // keyboard behind it and drops focus on the hidden layer when it closes.
  useLayoutEffect(() => {
    if (!open) return;
    const dialog = modalRef.current;
    if (!dialog) return;
    const active = document.activeElement;
    if (active instanceof Node && dialog.contains(active)) return;
    const selected = dialog.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    selected?.focus();
  }, [open]);

  useEffect(() => {
    if (open) return;
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener?.isConnected) opener.focus();
  }, [open]);

  // Sync the body class so global CSS can react if needed (rail-nav already sets it).
  useEffect(() => {
    if (open) document.body.classList.add('configure-open');
    else document.body.classList.remove('configure-open');
    return () => document.body.classList.remove('configure-open');
  }, [open]);

  return (
    <>
      <div
        className={`modal-scrim${open ? ' open' : ''} fixed inset-0 z-[150] bg-black/50 backdrop-blur-sm transition-opacity`}
        onClick={close}
        aria-hidden={!open}
      />
      {/* Wave 2 D5 / Task 22: the modal keeps its controlled inline shell
          (panes stay mounted while closed, and the Escape/focus/visibility
          contract is pinned by the Configure suite), so it wears the dialog
          token surfaces instead of mounting a Base UI popup. The section strip
          is the shared Base UI Tabs: explicit values, roving tabindex and
          arrow keys replace the raw `div role="tab"` controls. */}
      <div
        ref={modalRef}
        className={`modal${open ? ' open' : ''} z-[160] flex flex-col overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-2xl`}
        data-slot="dialog-content"
        role="dialog"
        aria-modal="true"
        aria-labelledby="configure-title"
        aria-hidden={!open}
        // A closed layer must not be reachable by Tab even where the legacy
        // `.modal` CSS is not loaded (unit/jsdom); the paint rule stays too.
        inert={!open}
        style={{ width: 'min(720px, 94vw)' }}
      >
        <header
          className="flex items-center gap-3 border-b border-border bg-muted/20 px-4.5 py-3.5"
          data-slot="dialog-header"
        >
          <h2
            id="configure-title"
            className="flex flex-wrap items-baseline gap-2 text-[18px] leading-[26px] font-semibold text-foreground"
          >
            Configure
            <span className="text-sm leading-[22px] font-normal text-muted-foreground">
              Governance &amp; capabilities
            </span>
          </h2>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="ml-auto"
            aria-label="Close configuration"
            onClick={close}
          >
            <X aria-hidden="true" />
          </Button>
        </header>

        <Tabs
          value={activeTab}
          onValueChange={(next) => setActiveTab(String(next))}
          className="flex min-h-0 flex-1 flex-col gap-0"
        >
          <TabsList
            variant="line"
            aria-label="Configure sections"
            className="tabs group-data-horizontal/tabs:h-auto min-h-8 w-full shrink-0 flex-wrap justify-start gap-1 rounded-none bg-transparent px-3.5 pt-2.5"
          >
            <TabsTrigger value="skills" className={CONFIGURE_TAB_CLASS}>
              Skills
            </TabsTrigger>
            <TabsTrigger value="llm" className={CONFIGURE_TAB_CLASS}>
              LLM Providers
            </TabsTrigger>
            <TabsTrigger value="config" className={CONFIGURE_TAB_CLASS}>
              System Config
            </TabsTrigger>
            <TabsTrigger value="runtime" className={CONFIGURE_TAB_CLASS}>
              Runtime
            </TabsTrigger>
          </TabsList>

          <TabsContent
            value="skills"
            className="tab-body m-0 min-h-0 flex-1 overflow-y-auto px-5 py-4.5"
          >
            <SkillsPane skills={skills} />
          </TabsContent>
          <TabsContent
            value="llm"
            className="tab-body m-0 min-h-0 flex-1 overflow-y-auto px-5 py-4.5"
          >
            <div className="m-0 p-0">
              <SettingsPage />
              {/* One-time Qoder runtime credential setup lives next to the LLM
                  provider config; the card carries its own top-margin
                  separation (matching the modal's margin-based block spacing). */}
              <RuntimeCredentialsCard />
              {/* Phase 3.2: the DashScope pair the Aria live session runs with;
                  it sits with the provider config for the same reason. */}
              <LiveCredentialsCard />
            </div>
          </TabsContent>
          <TabsContent
            value="config"
            className="tab-body m-0 min-h-0 flex-1 overflow-y-auto px-5 py-4.5"
          >
            <SystemConfigPanel />
          </TabsContent>
          <TabsContent
            value="runtime"
            className="tab-body m-0 min-h-0 flex-1 overflow-y-auto px-5 py-4.5"
          >
            <div className="m-0 p-0">
              <RuntimePane open={open} />
              {/* F8: the workflow git handoff credential (pack-git-0001) had no
                  editor; it lives with the other runtime credentials. */}
              <GitCredentialCard />
            </div>
          </TabsContent>
        </Tabs>

        <footer
          className="flex items-center justify-between border-t border-border bg-muted/20 px-4.5 py-3"
          data-slot="dialog-footer"
        >
          <div className="info text-xs leading-[18px] text-muted-foreground">
            {activeTab === 'skills'
              ? `${skills.length} skills in the read-only catalog`
              : activeTab === 'llm'
              ? 'Configure model providers for platform LLM calls, and the one-time Qoder runtime credential'
              : activeTab === 'runtime'
              ? 'One runtime for the whole fleet - applying updates every agent'
              : 'Runtime settings stored in the database — changes take effect immediately'}
          </div>
          <div className="actions flex gap-2">
            <Button type="button" onClick={close}>
              Done
            </Button>
          </div>
        </footer>
      </div>
    </>
  );
}

// C tabs keep the 44px touch target on a narrow/coarse pointer and the 32px
// desktop control height; the label is the accessible name (no glyph prefix).
const CONFIGURE_TAB_CLASS =
  'h-auto min-h-11 flex-none rounded-t-md px-3.5 py-2 text-[13px] leading-5 font-medium whitespace-nowrap sm:min-h-8';

interface SkillsPaneProps {
  skills: SkillRow[];
}

function SkillsPane({ skills }: SkillsPaneProps) {
  return (
    <>
      <div className="configure-reference-note mb-3 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs leading-[18px] text-warning">
        Read-only catalog. No skill permission is editable or enforced in this build.
      </div>

      {/* `.skill-table` stays the E2E hook; the grid paint it used to carry is
          superseded by the real table so headers and rows are announced. */}
      <div className="skill-table block! overflow-x-auto rounded-md border border-border">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="bg-muted/40">
              <th className={SKILL_TH_CLASS}>Skill</th>
              <th className={SKILL_TH_CLASS}>Category</th>
            </tr>
          </thead>
          <tbody>
            {skills.map((sk) => (
              <tr key={sk.name} className="border-t border-border">
                <td className={`${SKILL_TD_CLASS} align-top`}>
                  <div className="font-semibold text-foreground">
                    <code className="font-mono text-[13px]">{sk.name}</code>
                  </div>
                  <div className="mt-0.5 text-xs leading-[18px] font-normal text-muted-foreground">
                    {sk.description}
                  </div>
                </td>
                <td className={`${SKILL_TD_CLASS} align-top`}>
                  <Badge
                    variant="outline"
                    className="skill-tag rounded-sm! border-border! bg-muted! text-muted-foreground!"
                  >
                    {sk.category}
                  </Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const SKILL_TH_CLASS =
  'px-3 py-2 text-left text-xs leading-[18px] font-medium text-muted-foreground';
const SKILL_TD_CLASS = 'px-3 py-2.5 text-xs leading-[18px] text-foreground';

export default ConfigureModal;

/** The documented placement pair; a core's declared list wins over it. */
const RUNTIME_DOCUMENTED_MODES: ExecutionMode[] = ['SANDBOX', 'HOST'];

const RUNTIME_MODE_LABELS: Record<ExecutionMode, string> = {
  SANDBOX: 'Sandbox',
  HOST: 'Host',
};

/**
 * Fleet runtime governance (2026-10-11): ONE core/mode pair for every agent.
 * There is deliberately no per-agent editing here — the operator picks a pair
 * and applies it to the whole fleet; the backend hard-rejects any per-agent
 * write that would mix the fleet (409), so this pane is the only converging
 * action.
 */
function RuntimePane({ open }: { open: boolean }) {
  const queryClient = useQueryClient();
  const agentsQuery = useQuery({
    queryKey: ['agents'],
    queryFn: listAgents,
    // F2 (T54): the modal's panes stay mounted while the modal is closed, so a
    // fleet read once at mount could be presented as the current composition
    // long after the fleet changed (live bar: the banner said qoder/HOST while
    // the API said opencode/SANDBOX). Every open is a fresh read of the
    // persisted configuration, and nothing is drawn from a cache alone.
    enabled: open,
    staleTime: 0,
    refetchOnMount: 'always',
  });
  const { data: providers } = useQuery({
    queryKey: ['adk-providers'],
    queryFn: listAdkProviders,
  });
  const [coreId, setCoreId] = useState('');
  const [mode, setMode] = useState<ExecutionMode | ''>('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  // PUT /api/v1/agents/runtime is operator-only server-side, so the failure is
  // kept as the API error and rendered as a notice that names the fix.
  const [applyError, setApplyError] = useState<unknown | null>(null);

  const agents = agentsQuery.data;
  // An unread fleet is not an empty one, and an unread one is not the previous
  // read either: both are "unknown", and the pane says so instead of guessing.
  const fleetKnown = agents !== undefined;
  // T56 F1: the query keeps its last successful data when a refetch rejects, so
  // `fleetKnown` alone cannot say whether the fleet was read NOW. `isError` is
  // the failure of the latest attempt, with or without cached data: a cached
  // read behind it is the last known one, not the current one.
  const fleetReadFailed = agentsQuery.isError;
  const liveAgents = agents ?? [];
  const composition = composeRuntimes(liveAgents);
  /** The last read, for the two states that must not call it current. */
  const lastKnownSummary =
    composition.length === 0
      ? 'no agents were read'
      : composition.length === 1
        ? `${composition[0].runtime} x${composition[0].count}`
        : composition.map((c) => `${c.runtime} x${c.count}`).join(', ');
  const selectedProvider = (providers ?? []).find((p) => p.id === coreId);
  const modes: ExecutionMode[] =
    selectedProvider?.executionModes && selectedProvider.executionModes.length > 0
      ? selectedProvider.executionModes
      : RUNTIME_DOCUMENTED_MODES;

  const apply = useMutation({
    mutationFn: () => applyFleetRuntime(coreId, mode as ExecutionMode),
    onSuccess: () => {
      setConfirmOpen(false);
      setApplyError(null);
      void queryClient.invalidateQueries({ queryKey: ['agents'] });
      void queryClient.invalidateQueries({ queryKey: ['runs'] });
      void queryClient.invalidateQueries({ queryKey: ['kanban-items'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard-summary'] });
    },
    onError: (err: unknown) => {
      setApplyError(err);
      // The confirmation is a modal with its own full-screen overlay, so a
      // notice rendered in this pane sits behind it: the operator's only
      // visible outcome was an unchanged dialog. Closing it puts the failure
      // (refusal or fault) in front of the operator, in the pane it concerns.
      setConfirmOpen(false);
    },
  });

  const canApply = coreId !== '' && mode !== '';
  const targetLabel = `${coreId}/${RUNTIME_MODE_LABELS[mode as ExecutionMode] ?? mode}`;
  const compositionText =
    fleetKnown && fleetReadFailed
      ? `The fleet could not be re-read — the last known composition (${lastKnownSummary}) `
        + 'may be out of date, and this banner does not claim it is current. Reopen Configure to retry.'
      : fleetReadFailed
        ? 'The fleet configuration could not be read — the current composition is unknown, '
          + 'so this banner claims nothing about what the agents run. Reopen Configure to retry.'
        : !fleetKnown
          ? 'Reading the fleet configuration…'
          : liveAgents.length === 0
            ? 'No agents yet - the first agent defines the fleet runtime.'
            : composition.length <= 1
              ? `Fleet runtime: ${composition[0].runtime} - ${composition[0].count} agent${composition[0].count === 1 ? '' : 's'} (uniform)`
              : `Mixed runtime - ${composition.map((c) => `${c.runtime} x${c.count}`).join(' - ')}; applying a pair below converges every agent.`;
  /**
   * The composition the confirmation quotes. It is the same read as the banner,
   * so the dialog can never claim a fleet the pane did not see — the previous
   * copy defaulted to `none x0`, which an unread fleet turned into a statement.
   * T56 F1: a failed re-read is quoted as the last known read, never as the
   * current composition.
   */
  const currentComposition =
    fleetKnown && fleetReadFailed
      ? `the last known composition (${lastKnownSummary}), which could not be re-read and may be out of date`
      : fleetReadFailed
        ? 'the current composition could not be read'
        : !fleetKnown
          ? 'the current composition is still being read'
          : composition.length <= 1
            ? `${composition[0]?.runtime ?? 'none'} x${composition[0]?.count ?? 0}`
            : composition.map((c) => `${c.runtime} x${c.count}`).join(', ');
  const fleetSettled = fleetKnown && !fleetReadFailed && !agentsQuery.isFetching;
  const bannerOk = fleetSettled && composition.length <= 1;

  return (
    <div className="m-0 p-0">
      <div
        className={`mb-3 rounded-md border px-2.5 py-2 text-xs ${
          bannerOk
            ? 'border-success/50 bg-success/10 text-foreground'
            : 'border-warning/50 bg-warning/10 text-foreground'
        }`}
      >
        {compositionText}
      </div>
      <div className="grid gap-3.5 sm:grid-cols-2">
        <Field id="runtime-core" label="Core">
          {(control) => (
            <Select
              {...control}
              value={coreId}
              onChange={(e) => {
                setCoreId(e.target.value);
                setMode('');
              }}
            >
              <option value="">Select a core...</option>
              {(providers ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName} ({p.id})
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field id="runtime-mode" label="Execution mode">
          {(control) => (
            <Select
              {...control}
              value={mode}
              disabled={coreId === ''}
              onChange={(e) => setMode(e.target.value as ExecutionMode)}
            >
              <option value="">Select a mode...</option>
              {modes.map((m) => (
                <option key={m} value={m}>
                  {RUNTIME_MODE_LABELS[m]}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <p className="mt-2 text-xs leading-[18px] text-muted-foreground">
        Changes apply to every agent and take effect on new runs. A running or waiting run
        keeps the runtime it was frozen with; answering a waiting run continues it on the
        agent&apos;s current core.
      </p>
      {applyError != null && (
        <div className="mb-2">
          <ErrorNotice
            presented={presentError(applyError, 'The fleet runtime was not applied.')}
          />
        </div>
      )}
      <Button
        type="button"
        disabled={!canApply || apply.isPending || agentsQuery.isFetching}
        onClick={() => setConfirmOpen(true)}
      >
        Apply to all agents
      </Button>

      <ConfirmDialog
        open={confirmOpen}
        title="Apply runtime - confirmation required"
        message={
          <>
            Every agent will run <strong>{targetLabel}</strong>. Current composition:{' '}
            {currentComposition}
            . New runs start on the new runtime immediately; running runs finish on the one
            they were frozen with.
          </>
        }
        danger={fleetKnown && composition.length > 1}
        onConfirm={() => {
          if (!canApply) return;
          apply.mutate();
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}

