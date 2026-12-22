import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, X } from 'lucide-react';
import { SettingsPage } from '../pages/SettingsPage';
import { SystemConfigPanel } from './SystemConfigPanel';
import { RuntimeCredentialsCard } from './RuntimeCredentialsCard';
import { LiveCredentialsCard } from './LiveCredentialsCard';
import { GitCredentialCard } from './GitCredentialCard';
import { ConfirmDialog } from './ConfirmDialog';
import { listSkills } from '../api/skills';
import { applyFleetRuntime, listAgents } from '../api/agents';
import { listAdkProviders } from '../api/adk';
import {
  createOrcaPairing,
  getOrcaCapabilities,
  orcaAgentIdOf,
  orcaAgentLabelOf,
  orcaModelsFor,
  type OrcaPairingResponse,
} from '../api/orcaRuntime';
import { useCopyToClipboard } from '../hooks/use-copy-to-clipboard';
import {
  createMcpServer,
  deleteMcpServer,
  healthCheckMcpServer,
  listMcpServers,
  type RemoteMcpHealthCheckResult,
  type RemoteMcpServer,
  type RemoteMcpTransport,
} from '../api/mcpServers';
import { presentError } from '../api/errorPresentation';
import { ErrorNotice } from './ErrorNotice';
import { composeRuntimes } from '../utils/runtimeComposition';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Field } from './ui/field';
import { Input } from './ui/input';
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

  // Post-paint focus guard: another layer closing around the same event (the
  // mobile Sheet) can restore focus to its trigger after the layout effect
  // above ran. Re-assert focus inside the dialog once the frame settles.
  useEffect(() => {
    if (!open) return;
    const dialog = modalRef.current;
    if (!dialog) return;
    const raf = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active instanceof Node && dialog.contains(active)) return;
      dialog.focus();
    });
    return () => cancelAnimationFrame(raf);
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

  const trapFocus = useCallback((e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return;
    // A nested confirmation owns its own Tab trap while it is up.
    if (document.querySelector('.modal-overlay')) return;
    const dialog = modalRef.current;
    if (!dialog) return;
    const focusables = getFocusableElements(dialog);
    if (focusables.length === 0) {
      e.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (e.shiftKey) {
      if (active === first || !dialog.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last || !dialog.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  }, []);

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
        tabIndex={-1}
        onKeyDown={trapFocus}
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
            <TabsTrigger value="mcp" className={CONFIGURE_TAB_CLASS}>
              MCP Servers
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
              <OrcaRuntimeSection open={open} />
              {/* F8: the workflow git handoff credential (pack-git-0001) had no
                  editor; it lives with the other runtime credentials. */}
              <GitCredentialCard />
            </div>
          </TabsContent>
          <TabsContent
            value="mcp"
            className="tab-body m-0 min-h-0 flex-1 overflow-y-auto px-5 py-4.5"
          >
            <McpServersPane />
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
              : activeTab === 'mcp'
              ? 'Register remote MCP servers - tools are discovered on health check'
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

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.tabIndex >= 0
      && !el.hasAttribute('hidden')
      && !el.closest('[hidden], [inert], [aria-hidden="true"]'),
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
const RUNTIME_DOCUMENTED_MODES: ExecutionMode[] = ['SANDBOX', 'HOST', 'REMOTE'];

const RUNTIME_MODE_LABELS: Record<ExecutionMode, string> = {
  SANDBOX: 'Sandbox',
  HOST: 'Host',
  REMOTE: 'Remote',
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


function qrImageSrc(qr: unknown): string | null {
  if (typeof qr === 'string') {
    return /^data:image\//i.test(qr) ? qr : null;
  }
  if (qr && typeof qr === 'object') {
    const obj = qr as Record<string, unknown>;
    for (const key of ['dataUrl', 'dataURL', 'image', 'src', 'url']) {
      const value = obj[key];
      if (typeof value === 'string' && value.trim() !== '') return value;
    }
  }
  return null;
}

function qrText(qr: unknown): string | null {
  if (typeof qr === 'string') {
    return /^data:image\//i.test(qr) ? null : qr;
  }
  if (qr && typeof qr === 'object') {
    const obj = qr as Record<string, unknown>;
    for (const key of ['text', 'code', 'value', 'payload', 'qr']) {
      const value = obj[key];
      if (typeof value === 'string' && value.trim() !== '') return value;
    }
  }
  return null;
}

/**
 * Ephemeral pairing view: the link/code/QR lives only in component state while
 * this modal is open. Nothing is written to localStorage, console or logs.
 */
function PairingPayloadView({
  pairing,
  onClear,
}: {
  pairing: OrcaPairingResponse;
  onClear: () => void;
}) {
  const { isCopied, copyToClipboard } = useCopyToClipboard();
  const imageSrc = qrImageSrc(pairing.qr);
  const text = qrText(pairing.qr);
  const scope = pairing.scope ?? 'desktop';
  return (
    <div
      role="status"
      data-testid="orca-pairing-view"
      className="mt-3 rounded-md border border-primary/30 bg-primary/5 p-3 text-xs leading-[18px]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-foreground">Pairing payload · {scope}</span>
        {pairing.endpoint && (
          <span className="font-mono text-muted-foreground">{pairing.endpoint}</span>
        )}
        <Button type="button" variant="outline" size="xs" className="ml-auto" onClick={onClear}>
          Clear pairing
        </Button>
      </div>
      {pairing.url && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <code
            data-testid="orca-pairing-url"
            className="min-w-0 flex-1 rounded-sm border border-border bg-background px-2 py-1 font-mono break-all text-foreground"
          >
            {pairing.url}
          </code>
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label={isCopied ? 'Pairing link copied' : 'Copy pairing link'}
            onClick={() => copyToClipboard(pairing.url ?? '')}
          >
            {isCopied ? 'Copied' : 'Copy link'}
          </Button>
        </div>
      )}
      {imageSrc && (
        <img
          src={imageSrc}
          alt="Pairing QR code"
          data-testid="orca-pairing-qr-image"
          className="mt-2 size-40 rounded-sm border border-border bg-background object-contain"
        />
      )}
      {!imageSrc && text && (
        <div className="mt-2">
          <div className="text-muted-foreground">Pairing code</div>
          <code
            data-testid="orca-pairing-qr"
            className="mt-1 block rounded-sm border border-border bg-background px-2 py-1 font-mono break-all text-foreground"
          >
            {text}
          </code>
        </div>
      )}
    </div>
  );
}

/**
 * Orca Runtime & Pairing card plus the read-only Discovered Agents & Models
 * catalog. Pairing payloads are generated on demand and stay ephemeral.
 */
function OrcaRuntimeSection({ open }: { open: boolean }) {
  const queryClient = useQueryClient();
  const [pairing, setPairing] = useState<OrcaPairingResponse | null>(null);

  const capabilitiesQuery = useQuery({
    queryKey: ['orca-capabilities'],
    queryFn: () => getOrcaCapabilities(false),
    enabled: open,
    retry: false,
  });
  const capabilities = capabilitiesQuery.data;
  const ready = capabilities?.ok === true;

  const pairMutation = useMutation({
    mutationFn: (mobile: boolean) => createOrcaPairing({ mobile }),
    onSuccess: (data) => setPairing(data),
  });
  const refreshMutation = useMutation({
    mutationFn: () => getOrcaCapabilities(true),
    onSuccess: (data) => queryClient.setQueryData(['orca-capabilities'], data),
  });

  // Leaving the modal discards any pairing payload still on screen.
  useEffect(() => {
    if (!open) setPairing(null);
  }, [open]);

  const discoveredAgents = (capabilities?.agents ?? []).map((agent) => {
    const id = orcaAgentIdOf(agent) ?? 'unknown';
    return { id, label: orcaAgentLabelOf(agent), models: orcaModelsFor(capabilities, id) };
  });

  return (
    <>
      <div
        className="mt-4 rounded-md border border-border bg-card p-3"
        data-testid="orca-runtime-card"
      >
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="m-0 text-sm leading-[22px] font-semibold text-card-foreground">
            Orca Runtime &amp; Pairing
          </h3>
          <Badge
            variant={ready ? 'secondary' : 'destructive'}
            data-testid="orca-readiness-badge"
          >
            {ready ? 'ready' : 'unavailable'}
          </Badge>
        </div>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <div className="rounded-sm border border-border bg-muted/20 px-2.5 py-2">
            <div className="text-[12px] leading-[18px] text-muted-foreground">Orca version</div>
            <div
              className="font-mono text-sm leading-[22px] text-foreground"
              data-testid="orca-version"
            >
              {capabilities?.orcaVersion ?? '—'}
            </div>
          </div>
          <div className="rounded-sm border border-border bg-muted/20 px-2.5 py-2">
            <div className="text-[12px] leading-[18px] text-muted-foreground">Paired devices</div>
            <div
              className="text-sm leading-[22px] font-semibold tabular-nums text-foreground"
              data-testid="orca-paired-devices"
            >
              {capabilities?.pairedDeviceCount ?? '—'}
            </div>
          </div>
        </div>
        {capabilitiesQuery.isError && (
          <div className="mt-2">
            <ErrorNotice
              presented={presentError(
                capabilitiesQuery.error,
                'The Orca runtime capabilities could not be read.',
              )}
            />
          </div>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            busy={pairMutation.isPending && pairMutation.variables === false}
            onClick={() => pairMutation.mutate(false)}
          >
            Generate Desktop Pairing Link
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            busy={pairMutation.isPending && pairMutation.variables === true}
            onClick={() => pairMutation.mutate(true)}
          >
            Generate Mobile Pairing
          </Button>
        </div>
        {pairMutation.isError && (
          <div className="mt-2">
            <ErrorNotice
              presented={presentError(
                pairMutation.error,
                'The pairing payload could not be generated.',
              )}
            />
          </div>
        )}
        {pairing && (
          <PairingPayloadView
            pairing={pairing}
            onClear={() => {
              setPairing(null);
              pairMutation.reset();
            }}
          />
        )}
      </div>

      <div
        className="mt-3 rounded-md border border-border bg-card p-3"
        data-testid="orca-discovery-card"
      >
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="m-0 text-sm leading-[22px] font-semibold text-card-foreground">
            Discovered Agents &amp; Models
          </h3>
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="ml-auto"
            busy={refreshMutation.isPending}
            aria-label="Refresh discovered agents and models"
            onClick={() => refreshMutation.mutate()}
          >
            <RefreshCw aria-hidden="true" />
            Refresh
          </Button>
        </div>
        {refreshMutation.isError && (
          <div className="mt-2">
            <ErrorNotice
              presented={presentError(
                refreshMutation.error,
                'The Orca discovery catalog could not be refreshed.',
              )}
            />
          </div>
        )}
        {capabilities && !ready && (
          <p className="mt-2 text-xs leading-[18px] text-warning">
            The Orca runtime reported unavailable — discovery may be incomplete.
          </p>
        )}
        {capabilitiesQuery.isLoading && (
          <p className="mt-2 text-xs leading-[18px] text-muted-foreground">
            Loading discovered agents…
          </p>
        )}
        {!capabilitiesQuery.isLoading && discoveredAgents.length === 0 && (
          <p className="mt-2 text-xs leading-[18px] text-muted-foreground">
            {capabilitiesQuery.isError ? 'Discovery unavailable.' : 'No agents discovered.'}
          </p>
        )}
        {discoveredAgents.length > 0 && (
          <ul
            className="m-0 mt-2 flex list-none flex-col gap-2 p-0"
            data-testid="orca-agent-list"
          >
            {discoveredAgents.map((agent) => (
              <li
                key={agent.id}
                className="rounded-sm border border-border bg-muted/20 px-2.5 py-2"
                data-testid={`orca-agent-${agent.id}`}
              >
                <div className="flex flex-wrap items-center gap-2 text-xs leading-[18px]">
                  <span className="font-semibold text-foreground">{agent.label}</span>
                  <Badge variant="outline" className="ml-auto">
                    {agent.models.length} model{agent.models.length === 1 ? '' : 's'}
                  </Badge>
                </div>
                {agent.models.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {agent.models.map((option) => (
                      <Badge key={option.id} variant="ghost" className="font-mono">
                        {option.label}
                      </Badge>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}


const MCP_TRANSPORT_LABELS: Record<RemoteMcpTransport, string> = {
  STREAMABLE_HTTP: 'Streamable HTTP',
  SSE: 'SSE',
};

function mcpHealthBadge(health: RemoteMcpServer['healthStatus']) {
  if (health === 'UP') return { label: 'Healthy', variant: 'secondary' as const };
  if (health === 'DOWN') return { label: 'Down', variant: 'destructive' as const };
  return { label: 'Unchecked', variant: 'outline' as const };
}

/** The cached `tools/list` names behind a registry row, or [] when unreadable. */
function discoveredToolNames(json: string | null): string[] {
  if (!json) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((tool) => (typeof tool === 'string' ? tool : (tool as { name?: unknown })?.name))
      .filter((name): name is string => typeof name === 'string' && name.length > 0);
  } catch {
    return [];
  }
}

/**
 * Remote MCP registry (W2): the servers the agent can route `<server>.<tool>`
 * calls to. A health check is the one click that proves reachability and
 * refreshes the discovered tool list; add and delete keep the registry itself
 * editable without leaving Configure.
 */
function McpServersPane() {
  const queryClient = useQueryClient();
  const serversQuery = useQuery({ queryKey: ['mcp-servers'], queryFn: listMcpServers });
  const servers = serversQuery.data ?? [];

  const [name, setName] = useState('');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [transport, setTransport] = useState<RemoteMcpTransport>('STREAMABLE_HTTP');
  const [authHeaderName, setAuthHeaderName] = useState('');
  const [authSecret, setAuthSecret] = useState('');
  const [error, setError] = useState<unknown | null>(null);
  const [pendingDelete, setPendingDelete] = useState<RemoteMcpServer | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [checkResults, setCheckResults] = useState<Record<string, RemoteMcpHealthCheckResult>>({});

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['mcp-servers'] });

  const create = useMutation({
    mutationFn: createMcpServer,
    onSuccess: () => {
      setName('');
      setEndpointUrl('');
      setAuthHeaderName('');
      setAuthSecret('');
      setTransport('STREAMABLE_HTTP');
      setError(null);
      void invalidate();
    },
    onError: (err: unknown) => setError(err),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteMcpServer(id),
    onSuccess: () => void invalidate(),
    onError: (err: unknown) => setError(err),
    onSettled: () => setPendingDelete(null),
  });

  const canSubmit = name.trim().length > 0 && endpointUrl.trim().length > 0 && !create.isPending;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setError(null);
    create.mutate({
      name: name.trim(),
      endpointUrl: endpointUrl.trim(),
      transport,
      ...(authHeaderName.trim() ? { authHeaderName: authHeaderName.trim() } : {}),
      ...(authSecret.trim() ? { authSecret: authSecret.trim() } : {}),
    });
  };

  const runHealthCheck = async (server: RemoteMcpServer) => {
    setError(null);
    setCheckingId(server.id);
    try {
      const result = await healthCheckMcpServer(server.id);
      setCheckResults((previous) => ({ ...previous, [server.id]: result }));
      await invalidate();
    } catch (err) {
      setError(err);
    } finally {
      setCheckingId(null);
    }
  };

  return (
    <div className="m-0 flex flex-col gap-4 p-0">
      <p className="m-0 text-xs leading-[18px] text-muted-foreground">
        Remote MCP servers reachable over Streamable HTTP or SSE. A health check proves
        reachability and refreshes the discovered tool list.
      </p>

      {serversQuery.isError && (
        <ErrorNotice presented={presentError(serversQuery.error, 'The MCP registry could not be read.')} />
      )}
      {error != null && (
        <ErrorNotice presented={presentError(error, 'The MCP server action failed.')} />
      )}

      <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="mcp-server-list">
        {servers.length === 0 && !serversQuery.isLoading && (
          <li className="text-xs leading-[18px] text-muted-foreground">
            No remote MCP servers registered.
          </li>
        )}
        {servers.map((server) => {
          const result = checkResults[server.id];
          // A fresh check is the most current health fact; the stored status is
          // the fallback until one runs.
          const health = result
            ? result.healthy
              ? { label: 'Healthy', variant: 'secondary' as const }
              : { label: 'Down', variant: 'destructive' as const }
            : mcpHealthBadge(server.healthStatus);
          const tools = result
            ? result.tools.map((tool) => tool.name)
            : discoveredToolNames(server.discoveredToolsJson);
          return (
            <li
              key={server.id}
              className="rounded-md border border-border bg-card p-3"
              data-testid={`mcp-server-${server.id}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-card-foreground">
                  {server.name}
                </span>
                <Badge variant="outline">{MCP_TRANSPORT_LABELS[server.transport] ?? server.transport}</Badge>
                <Badge variant={health.variant} data-testid={`mcp-health-${server.id}`}>
                  {health.label}
                </Badge>
              </div>
              <div className="mt-1 truncate font-mono text-xs text-muted-foreground" title={server.endpointUrl}>
                {server.endpointUrl}
              </div>
              {server.authHeaderName && (
                <div className="mt-0.5 text-xs text-muted-foreground">
                  Auth header: <span className="font-mono">{server.authHeaderName}</span>
                </div>
              )}
              {tools.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1" data-testid={`mcp-tools-${server.id}`}>
                  {tools.map((tool) => (
                    <Badge key={tool} variant="ghost" className="font-mono">
                      {tool}
                    </Badge>
                  ))}
                </div>
              )}
              {result && !result.healthy && result.error && (
                <div className="mt-1 text-xs text-destructive" role="alert">
                  {result.error}
                </div>
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  busy={checkingId === server.id}
                  aria-label={`Health check ${server.name}`}
                  onClick={() => { void runHealthCheck(server); }}
                >
                  Health check
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  aria-label={`Delete ${server.name}`}
                  onClick={() => setPendingDelete(server)}
                >
                  Delete
                </Button>
              </div>
            </li>
          );
        })}
      </ul>

      <form
        className="flex flex-col gap-3 rounded-md border border-border bg-muted/20 p-3"
        aria-label="Add MCP server"
        onSubmit={submit}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field id="mcp-name" label="Name">
            {(control) => (
              <Input
                {...control}
                value={name}
                placeholder="github"
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <Field id="mcp-transport" label="Transport">
            {(control) => (
              <Select
                {...control}
                value={transport}
                onChange={(event) => setTransport(event.target.value as RemoteMcpTransport)}
              >
                <option value="STREAMABLE_HTTP">Streamable HTTP</option>
                <option value="SSE">SSE</option>
              </Select>
            )}
          </Field>
          <div className="sm:col-span-2">
            <Field id="mcp-endpoint" label="Endpoint URL">
              {(control) => (
                <Input
                  {...control}
                  value={endpointUrl}
                  placeholder="https://mcp.example.com/mcp"
                  onChange={(event) => setEndpointUrl(event.target.value)}
                />
              )}
            </Field>
          </div>
          <Field id="mcp-auth-header" label="Auth header (optional)">
            {(control) => (
              <Input
                {...control}
                value={authHeaderName}
                placeholder="Authorization"
                onChange={(event) => setAuthHeaderName(event.target.value)}
              />
            )}
          </Field>
          <Field id="mcp-auth-secret" label="Auth secret (optional)">
            {(control) => (
              <Input
                {...control}
                type="password"
                value={authSecret}
                placeholder="Bearer …"
                autoComplete="off"
                onChange={(event) => setAuthSecret(event.target.value)}
              />
            )}
          </Field>
        </div>
        <Button type="submit" size="sm" className="self-start" busy={create.isPending} disabled={!canSubmit}>
          Add server
        </Button>
      </form>

      <ConfirmDialog
        open={pendingDelete !== null}
        danger
        title="Delete MCP server"
        message={
          pendingDelete
            ? `Remove ${pendingDelete.name} from the registry? Agents will no longer route calls to it.`
            : ''
        }
        onConfirm={() => {
          if (pendingDelete) remove.mutate(pendingDelete.id);
        }}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
