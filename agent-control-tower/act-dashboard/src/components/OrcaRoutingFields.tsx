import { useState } from 'react';
import {
  orcaAgentIdOf,
  orcaAgentLabelOf,
  orcaModelsFor,
  orcaWorktreeOptions,
  type OrcaCapabilities,
} from '../api/orcaRuntime';
import type { LlmProvider, OrcaEffort, WorktreeMode } from '../types';
import { isOrcaAgentHidden, useHiddenOrcaAgents } from '../utils/hiddenOrcaAgents';
import { Field } from './ui/field';
import { Input } from './ui/input';
import { Select } from './ui/select';

export const ORCA_EFFORTS: OrcaEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export const WORKTREE_MODES: WorktreeMode[] = ['EPHEMERAL', 'PERSISTENT', 'EXISTING'];

export const WORKTREE_MODE_LABELS: Record<WorktreeMode, string> = {
  EPHEMERAL: 'Ephemeral (new worktree per run)',
  PERSISTENT: 'Persistent (reuse a named worktree folder)',
  EXISTING: 'Existing (attach to an existing worktree)',
};

export interface OrcaRoutingValue {
  orcaAgentId: string;
  orcaModelId: string;
  orcaEffort: OrcaEffort | '';
  worktreeMode: WorktreeMode;
  worktreeSelector: string;
}

export const EMPTY_ORCA_ROUTING: OrcaRoutingValue = {
  orcaAgentId: '',
  orcaModelId: '',
  orcaEffort: '',
  worktreeMode: 'EPHEMERAL',
  worktreeSelector: '',
};

export function normalizeOrcaEffort(raw: string | null | undefined): OrcaEffort | '' {
  const value = (raw ?? '').trim().toLowerCase();
  return (ORCA_EFFORTS as string[]).includes(value) ? (value as OrcaEffort) : '';
}

export function normalizeWorktreeMode(raw: string | null | undefined): WorktreeMode {
  const value = (raw ?? '').trim().toUpperCase();
  return (WORKTREE_MODES as string[]).includes(value) ? (value as WorktreeMode) : 'EPHEMERAL';
}

interface OrcaRoutingFieldsProps {
  idPrefix: string;
  value: OrcaRoutingValue;
  onChange: (next: OrcaRoutingValue) => void;
  capabilities?: OrcaCapabilities;
  llmProviders?: LlmProvider[];
  /** The Aria LLM model recorded on the agent (the existing `model` field). */
  model: string;
  onModelChange: (next: string) => void;
}

/**
 * Shared Orca routing controls for Create Agent and Edit routing: CLI selector,
 * cascading model catalog (Orca native models + Aria LLM providers), effort and
 * worktree policy. Every control degrades to a plain default/custom input when
 * the runtime discovery payload is temporarily unavailable.
 */
export function OrcaRoutingFields({
  idPrefix,
  value,
  onChange,
  capabilities,
  llmProviders = [],
  model,
  onModelChange,
}: OrcaRoutingFieldsProps) {
  const [customRequested, setCustomRequested] = useState(false);
  const [hiddenAgents] = useHiddenOrcaAgents();

  const agents = (capabilities?.agents ?? []).map((agent) => ({
    id: orcaAgentIdOf(agent),
    label: orcaAgentLabelOf(agent),
  }))
    .filter((agent): agent is { id: string; label: string } => Boolean(agent.id))
    .filter((agent) => {
      const isActiveSelection = value.orcaAgentId.trim().toLowerCase()
        === agent.id.trim().toLowerCase();
      return isActiveSelection || !isOrcaAgentHidden(agent.id, hiddenAgents);
    });
  const knownAgentIds = new Set(agents.map((agent) => agent.id));

  const nativeModels = orcaModelsFor(capabilities, value.orcaAgentId);
  const nativeModelIds = new Set(nativeModels.map((m) => m.id));

  const llmModels: Array<{ model: string; label: string }> = [];
  for (const provider of llmProviders) {
    const providerModel = provider.defaultModel?.trim();
    if (!providerModel) continue;
    if (llmModels.some((existing) => existing.model === providerModel)) continue;
    llmModels.push({ model: providerModel, label: `${provider.name} · ${providerModel}` });
  }
  const llmModelIds = new Set(llmModels.map((m) => m.model));

  const hasCatalog = nativeModels.length > 0 || llmModels.length > 0;
  const isCustomOrcaModel = value.orcaModelId !== '' && !nativeModelIds.has(value.orcaModelId);
  const showCustomOrca = !hasCatalog || isCustomOrcaModel || customRequested;

  // A stored LLM model that no provisioned provider advertises stays selectable
  // as the current value instead of blanking the control.
  const currentCustomLlm = model !== '' && !llmModelIds.has(model);

  const selectValue = isCustomOrcaModel || customRequested
    ? '__custom__'
    : value.orcaModelId
      ? `orca:${value.orcaModelId}`
      : model
        ? `llm:${model}`
        : '';

  const handleModelSelect = (next: string) => {
    if (next === '__custom__') {
      setCustomRequested(true);
      onChange({ ...value, orcaModelId: '' });
      return;
    }
    setCustomRequested(false);
    if (next === '') {
      onChange({ ...value, orcaModelId: '' });
      return;
    }
    if (next.startsWith('orca:')) {
      onChange({ ...value, orcaModelId: next.slice('orca:'.length) });
      return;
    }
    if (next.startsWith('llm:')) {
      onChange({ ...value, orcaModelId: '' });
      onModelChange(next.slice('llm:'.length));
    }
  };

  const worktrees = orcaWorktreeOptions(capabilities);
  const hasWorktrees = worktrees.length > 0;
  const currentWorktreeUnknown = value.worktreeSelector !== ''
    && !worktrees.some((option) => option.value === value.worktreeSelector);

  return (
    <>
      <Field id={`${idPrefix}-orca-cli`} label="Orca CLI">
        {(control) => (
          <Select
            {...control}
            value={value.orcaAgentId}
            onChange={(event) => {
              setCustomRequested(false);
              onChange({
                ...value,
                orcaAgentId: event.target.value,
                // The native model catalog is per CLI; drop a model from another CLI.
                orcaModelId: '',
              });
            }}
          >
            <option value="">Default</option>
            {value.orcaAgentId !== '' && !knownAgentIds.has(value.orcaAgentId) && (
              <option value={value.orcaAgentId}>{value.orcaAgentId}</option>
            )}
            {agents.map((agent) => (
              <option key={agent.id} value={agent.id}>{agent.label}</option>
            ))}
          </Select>
        )}
      </Field>

      {value.orcaAgentId === 'qoder' && (
        <p
          className="m-0 text-xs leading-[18px] text-muted-foreground"
          data-testid={`${idPrefix}-orca-qoder-hint`}
          role="note"
        >
          Qoder runs in terminal-only mode in Orca: output streams from a terminal session
          instead of structured chat. Sign in to the Qoder CLI (qodercli) inside the runtime
          before launching; authentication is required for every workspace.
        </p>
      )}

      {hasCatalog && !showCustomOrca ? (
        <Field id={`${idPrefix}-orca-model`} label="Orca model">
          {(control) => (
            <Select
              {...control}
              value={selectValue}
              onChange={(event) => handleModelSelect(event.target.value)}
            >
              <option value="">Default</option>
              {nativeModels.length > 0 && (
                <optgroup label="Orca Native Models">
                  {nativeModels.map((option) => (
                    <option key={option.id} value={`orca:${option.id}`}>
                      {option.label}
                    </option>
                  ))}
                </optgroup>
              )}
              {(llmModels.length > 0 || currentCustomLlm) && (
                <optgroup label="Aria LLM Providers">
                  {llmModels.map((option) => (
                    <option key={option.model} value={`llm:${option.model}`}>
                      {option.label}
                    </option>
                  ))}
                  {currentCustomLlm && (
                    <option value={`llm:${model}`}>{model}</option>
                  )}
                </optgroup>
              )}
              <option value="__custom__">Custom model id…</option>
            </Select>
          )}
        </Field>
      ) : (
        <Field id={`${idPrefix}-orca-model-id`} label="Orca model id">
          {(control) => (
            <Input
              {...control}
              value={value.orcaModelId}
              maxLength={255}
              placeholder={hasCatalog ? 'Custom Orca model id' : 'e.g. oc-model-1'}
              onChange={(event) => onChange({ ...value, orcaModelId: event.target.value })}
            />
          )}
        </Field>
      )}

      <Field id={`${idPrefix}-orca-effort`} label="Effort">
        {(control) => (
          <Select
            {...control}
            value={value.orcaEffort}
            onChange={(event) => onChange({
              ...value,
              orcaEffort: event.target.value as OrcaEffort | '',
            })}
          >
            <option value="">Default</option>
            {ORCA_EFFORTS.map((effort) => (
              <option key={effort} value={effort}>{effort}</option>
            ))}
          </Select>
        )}
      </Field>

      <Field id={`${idPrefix}-worktree-mode`} label="Worktree policy">
        {(control) => (
          <Select
            {...control}
            value={value.worktreeMode}
            onChange={(event) => onChange({
              ...value,
              worktreeMode: event.target.value as WorktreeMode,
              worktreeSelector: '',
            })}
          >
            {WORKTREE_MODES.map((mode) => (
              <option key={mode} value={mode}>{WORKTREE_MODE_LABELS[mode]}</option>
            ))}
          </Select>
        )}
      </Field>

      {value.worktreeMode === 'PERSISTENT' && (
        <Field id={`${idPrefix}-worktree-selector`} label="Persistent worktree folder">
          {(control) => (
            <Input
              {...control}
              value={value.worktreeSelector}
              maxLength={512}
              placeholder="e.g. aria-main"
              onChange={(event) => onChange({ ...value, worktreeSelector: event.target.value })}
            />
          )}
        </Field>
      )}

      {value.worktreeMode === 'EXISTING' && (
        hasWorktrees ? (
          <Field id={`${idPrefix}-worktree-selector`} label="Existing worktree">
            {(control) => (
              <Select
                {...control}
                value={value.worktreeSelector}
                onChange={(event) => onChange({ ...value, worktreeSelector: event.target.value })}
              >
                <option value="">Select an existing worktree…</option>
                {currentWorktreeUnknown && (
                  <option value={value.worktreeSelector}>{value.worktreeSelector}</option>
                )}
                {worktrees.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </Select>
            )}
          </Field>
        ) : (
          <Field id={`${idPrefix}-worktree-selector`} label="Existing worktree">
            {(control) => (
              <Input
                {...control}
                value={value.worktreeSelector}
                maxLength={512}
                placeholder="Worktree id or path"
                onChange={(event) => onChange({ ...value, worktreeSelector: event.target.value })}
              />
            )}
          </Field>
        )
      )}
    </>
  );
}

export default OrcaRoutingFields;
