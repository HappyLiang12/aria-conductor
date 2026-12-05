import client from './client';

/**
 * The verified vault read paths behind memory and knowledge
 * (`GET /api/v1/memory/vault-status`).
 *
 * The operator pages show degradation; before this read it only existed inside
 * raw tool JSON. Every field mirrors the shipped Java view exactly: the server
 * reports the real configured mode and, for an enabled path, the outcome of a
 * live health probe, so the UI has no state to invent.
 */

/** `VaultSourceStatusView.state` — the only four states the server reports. */
export type VaultState = 'DISABLED' | 'UNCONFIGURED' | 'AVAILABLE' | 'DEGRADED';

/** `io.aria.conductor.dashboard.memory.dto.VaultSourceStatusView`. */
export interface VaultSourceStatus {
  id: string;
  label: string;
  enabled: boolean;
  endpoint: string;
  collections: string[];
  state: VaultState;
  reason: string | null;
  checkedAt: string | null;
}

/** `io.aria.conductor.dashboard.memory.dto.VaultStatusView`. */
export interface VaultStatus {
  sources: VaultSourceStatus[];
}

/** `GET /vault-status` — the real state of each verified read path. */
export async function getVaultStatus(): Promise<VaultStatus> {
  const { data } = await client.get<VaultStatus>('/api/v1/memory/vault-status');
  return data;
}
