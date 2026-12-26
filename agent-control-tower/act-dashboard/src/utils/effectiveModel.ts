import type { LlmProvider } from '../types';

/**
 * The active provider's default model from the providers a caller read via the
 * shared `["llm-providers"]` query. Callers that share that query key let
 * TanStack dedupe the single GET, and pass `undefined` until it resolves so the
 * surface stays on its honest fallback.
 */
export function activeProviderModel(
  providers: LlmProvider[] | undefined,
): string | null {
  const active = providers?.find(
    (provider) => provider.active && typeof provider.defaultModel === 'string'
      && provider.defaultModel.trim() !== '',
  );
  return active ? active.defaultModel.trim() : null;
}

/**
 * What a crew surface should print for an agent's model: the model recorded on
 * the agent, otherwise the active provider's effective default (marked
 * `(active)` so it is never mistaken for a per-agent choice), otherwise the
 * caller's fallback copy.
 */
export function effectiveModelLabel(
  agentModel: string | null | undefined,
  providers: LlmProvider[] | undefined,
  fallback: string,
): string {
  const recorded = agentModel?.trim();
  if (recorded) return recorded;
  const active = activeProviderModel(providers);
  return active ? `${active} (active)` : fallback;
}

export function isOrcaBackedAgent(agent: {
  provider?: string | null;
  adkProvider?: string | null;
  orcaAgentId?: string | null;
}): boolean {
  return agent.provider?.trim().toLowerCase() === 'orca'
    || agent.adkProvider?.trim().toLowerCase() === 'orca'
    || Boolean(agent.orcaAgentId);
}

/**
 * An Orca-backed agent routes to the Orca runtime, so its label names the Orca
 * agent and model instead of a platform host LLM. Platform agents keep the
 * effective host LLM label.
 */
export function agentModelLabel(
  agent: {
    provider?: string | null;
    adkProvider?: string | null;
    orcaAgentId?: string | null;
    orcaModelId?: string | null;
    model?: string | null;
  },
  providers: LlmProvider[] | undefined,
  fallback: string,
): string {
  if (isOrcaBackedAgent(agent)) {
    return `${agent.orcaAgentId?.trim() || 'orca'} · ${agent.orcaModelId?.trim() || 'default'}`;
  }
  return effectiveModelLabel(agent.model, providers, fallback);
}
