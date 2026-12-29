import { useContext, useEffect, useState } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { getAgent, updateAgent } from '../../api/agents';
import {
  getOrcaCapabilities,
  orcaAgentIdOf,
  orcaAgentLabelOf,
  orcaModelsFor,
  type OrcaCapabilities,
} from '../../api/orcaRuntime';
import { listProviders } from '../../api/llmProviders';
import type { LlmProvider } from '../../types';
import {
  ORCA_CAPABILITIES_UPDATED_EVENT,
  isOrcaAgentHidden,
  useHiddenOrcaAgents,
} from '../../utils/hiddenOrcaAgents';

export const ARIA_AGENT_ID = '00000000-0000-0000-0000-000000000001';

interface AriaRouting {
  orcaAgentId: string;
  orcaModelId: string;
  model: string;
}

const EMPTY_ROUTING: AriaRouting = { orcaAgentId: '', orcaModelId: '', model: '' };

function providerModel(provider: LlmProvider): string {
  const raw = typeof provider.defaultModel === 'string' && provider.defaultModel.trim()
    ? provider.defaultModel
    : (provider as LlmProvider & { model?: unknown }).model;
  return typeof raw === 'string' ? raw.trim() : '';
}

function routingFromAgent(agent: { orcaAgentId?: string | null; orcaModelId?: string | null; model?: string | null }): AriaRouting {
  return {
    orcaAgentId: agent.orcaAgentId ?? '',
    orcaModelId: agent.orcaModelId ?? '',
    model: agent.model ?? '',
  };
}

function parseSelection(value: string): AriaRouting | null {
  if (value === '') return { ...EMPTY_ROUTING };
  if (value.startsWith('orca:')) {
    const rest = value.slice('orca:'.length);
    const separator = rest.indexOf(':');
    return {
      orcaAgentId: separator >= 0 ? rest.slice(0, separator) : rest,
      orcaModelId: separator >= 0 ? rest.slice(separator + 1) : '',
      model: '',
    };
  }
  if (value.startsWith('llm:')) {
    return { orcaAgentId: '', orcaModelId: '', model: value.slice('llm:'.length) };
  }
  return null;
}

/**
 * Model routing selector for the built-in Aria agent. Loads the agent, the
 * discovered Orca catalog and Aria LLM providers without React Query so the
 * panel works in bare test renders, and stays in sync across mounted surfaces
 * through the `aria:model-updated` window event.
 */
export function AriaModelPicker({
  disabled = false,
  compact = false,
  className,
}: {
  disabled?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const queryClient = useContext(QueryClientContext);
  const [hiddenAgents] = useHiddenOrcaAgents();
  const [routing, setRouting] = useState<AriaRouting>(EMPTY_ROUTING);
  const [capabilities, setCapabilities] = useState<OrcaCapabilities | null>(null);
  const [providers, setProviders] = useState<LlmProvider[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const agent = await getAgent(ARIA_AGENT_ID);
        if (!cancelled && agent) setRouting(routingFromAgent(agent));
      } catch {
        // Silent fallback: the picker keeps its Default selection.
      }
    })();
    (async () => {
      try {
        const next = await getOrcaCapabilities();
        if (!cancelled) setCapabilities(next);
      } catch {
        // Silent fallback: no Orca options are offered.
      }
    })();
    (async () => {
      try {
        const rows = await listProviders();
        if (!cancelled && Array.isArray(rows)) setProviders(rows);
      } catch {
        // Silent fallback: no LLM provider options are offered.
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const onModelUpdated = (event: Event) => {
      const detail = (event as CustomEvent<Partial<AriaRouting> | null | undefined>).detail;
      if (!detail || typeof detail !== 'object') return;
      const pick = (value: unknown, fallback: string): string => {
        if (typeof value === 'string') return value;
        if (value === null) return '';
        return fallback;
      };
      setRouting((prev) => ({
        orcaAgentId: pick(detail.orcaAgentId, prev.orcaAgentId),
        orcaModelId: pick(detail.orcaModelId, prev.orcaModelId),
        model: pick(detail.model, prev.model),
      }));
    };
    window.addEventListener('aria:model-updated', onModelUpdated);
    return () => window.removeEventListener('aria:model-updated', onModelUpdated);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const onCapabilitiesUpdated = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
        setCapabilities(detail as OrcaCapabilities);
        return;
      }
      void (async () => {
        try {
          const next = await getOrcaCapabilities(true);
          if (!cancelled) setCapabilities(next);
        } catch {
          // Silent fallback: keep the last known capabilities.
        }
      })();
    };
    window.addEventListener(ORCA_CAPABILITIES_UPDATED_EVENT, onCapabilitiesUpdated);
    return () => {
      cancelled = true;
      window.removeEventListener(ORCA_CAPABILITIES_UPDATED_EVENT, onCapabilitiesUpdated);
    };
  }, []);

  const discoveredAgents: Array<{ id: string; label: string }> = [];
  const labelById = new Map<string, string>();
  for (const entry of capabilities?.agents ?? []) {
    const id = orcaAgentIdOf(entry);
    if (!id) continue;
    const label = orcaAgentLabelOf(entry).replace(/\s*\([^)]*\)\s*$/, '').trim() || id;
    if (!discoveredAgents.some((agent) => agent.id === id)) {
      discoveredAgents.push({ id, label });
      labelById.set(id, label);
    }
  }
  const modelsByAgent = capabilities?.modelsByAgent;
  if (modelsByAgent && typeof modelsByAgent === 'object' && !Array.isArray(modelsByAgent)) {
    for (const key of Object.keys(modelsByAgent as Record<string, unknown>)) {
      if (!discoveredAgents.some((agent) => agent.id === key)) {
        discoveredAgents.push({ id: key, label: labelById.get(key) ?? key });
      }
    }
  }

  const orcaOptions: Array<{ value: string; label: string }> = [];
  for (const discovered of discoveredAgents) {
    const isActiveSelection = routing.orcaAgentId.trim().toLowerCase()
      === discovered.id.trim().toLowerCase();
    if (!isActiveSelection && isOrcaAgentHidden(discovered.id, hiddenAgents)) continue;
    const models = orcaModelsFor(capabilities, discovered.id);
    if (models.length === 0) {
      orcaOptions.push({
        value: `orca:${discovered.id}:`,
        label: `${discovered.label} · Default`,
      });
      continue;
    }
    for (const model of models) {
      const value = `orca:${discovered.id}:${model.id}`;
      if (orcaOptions.some((option) => option.value === value)) continue;
      orcaOptions.push({
        value,
        label: `${discovered.label} · ${model.label}`,
      });
    }
  }

  const llmOptions: Array<{ value: string; label: string }> = [];
  for (const provider of providers) {
    const model = providerModel(provider);
    if (!model) continue;
    const value = `llm:${model}`;
    if (llmOptions.some((option) => option.value === value)) continue;
    llmOptions.push({
      value,
      label: `${provider.name} · ${model}${provider.active ? ' (active)' : ''}`,
    });
  }

  const activeProvider = providers.find((provider) => provider.active && providerModel(provider) !== '');
  const activeModel = activeProvider ? providerModel(activeProvider) : '';
  const defaultLabel = activeProvider
    ? `Default (${activeProvider.name} · ${activeModel})`
    : 'Default';

  const savedValue = routing.orcaAgentId
    ? `orca:${routing.orcaAgentId}:${routing.orcaModelId}`
    : routing.model
      ? `llm:${routing.model}`
      : '';
  const knownValues = new Set([
    ...orcaOptions.map((option) => option.value),
    ...llmOptions.map((option) => option.value),
  ]);
  const fallbackOption = savedValue !== '' && !knownValues.has(savedValue)
    ? {
      value: savedValue,
      label: routing.orcaAgentId
        ? `${labelById.get(routing.orcaAgentId) ?? routing.orcaAgentId} · ${routing.orcaModelId || 'Default'}`
        : routing.model,
    }
    : null;

  const isQoder = routing.orcaAgentId === 'qoder';

  const handleChange = async (value: string) => {
    const payload = parseSelection(value);
    if (!payload) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await updateAgent(ARIA_AGENT_ID, payload);
      const next = updated && typeof updated === 'object'
        ? {
          orcaAgentId: updated.orcaAgentId ?? payload.orcaAgentId,
          orcaModelId: updated.orcaModelId ?? payload.orcaModelId,
          model: updated.model ?? payload.model,
        }
        : payload;
      setRouting(next);
      if (queryClient) {
        void queryClient.invalidateQueries({ queryKey: ['agents'] });
        void queryClient.invalidateQueries({ queryKey: ['agent', ARIA_AGENT_ID] });
      }
      window.dispatchEvent(new CustomEvent('aria:model-updated', { detail: updated ?? next }));
    } catch {
      setError('Could not save the Aria model.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 ${className ?? ''}`}>
      <select
        aria-label="Aria model"
        data-testid="aria-model-picker"
        className="h-7 max-w-full min-w-0 flex-1 text-xs rounded-md border border-border bg-background px-2 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        value={savedValue}
        onChange={(event) => { void handleChange(event.target.value); }}
        disabled={disabled || saving}
        aria-busy={saving || undefined}
        title={isQoder ? 'Qoder runs in terminal-only mode' : undefined}
      >
        <option value="">{defaultLabel}</option>
        {fallbackOption && (
          <option value={fallbackOption.value}>{fallbackOption.label}</option>
        )}
        {orcaOptions.length > 0 && (
          <optgroup label="Orca CLI Models">
            {orcaOptions.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </optgroup>
        )}
        {llmOptions.length > 0 && (
          <optgroup label="LLM Providers">
            {llmOptions.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </optgroup>
        )}
      </select>
      {isQoder && !compact && (
        <span
          className="shrink-0 rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] leading-4 text-muted-foreground"
          title="Qoder runs in terminal-only mode"
        >
          terminal
        </span>
      )}
      {error && (
        <span role="alert" className="min-w-0 truncate text-[11px] leading-4 text-destructive">
          {error}
        </span>
      )}
    </span>
  );
}

export default AriaModelPicker;
