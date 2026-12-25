import { useQuery } from '@tanstack/react-query';
import { getVaultStatus, type VaultSourceStatus, type VaultState } from '../api/vault';

/**
 * QA M2: the verified vault's real state, on the memory and knowledge surfaces.
 *
 * The only states shown are the ones the server observed: the read path is off,
 * enabled but unconfigured, degraded with the retrieval path's own reason code,
 * or available because a health probe answered. A failed status read renders as
 * "unavailable" — never as healthy, because silence is not a measurement.
 */

export type VaultScope = 'memory' | 'knowledge';

const STATE_WORD: Record<VaultState, string> = {
  AVAILABLE: 'available',
  DEGRADED: 'degraded',
  DISABLED: 'off',
  UNCONFIGURED: 'not configured',
};

const STATE_CLASS: Record<VaultState, string> = {
  AVAILABLE: 'border-success/30 bg-success/10 text-success',
  DEGRADED: 'border-warning/30 bg-warning/10 text-warning',
  DISABLED: 'border-border bg-muted/50 text-muted-foreground',
  UNCONFIGURED: 'border-warning/30 bg-warning/10 text-warning',
};

const REASON_WORD: Record<string, string> = {
  'qmd-disabled': 'external vault not configured',
  'weknora-disabled': 'external service not configured',
  'weknora-unconfigured': 'external service not configured',
  'qmd-error': 'vault read degraded',
};

const CHIP_CLASS =
  'inline-flex flex-wrap items-center gap-1.5 rounded-lg border px-2 py-1 text-xs';

/** Which sources belong to a page: memory owns the memory vault, knowledge the rest. */
export function sourcesForScope(sources: VaultSourceStatus[], scope: VaultScope): VaultSourceStatus[] {
  return sources.filter((source) =>
    scope === 'memory' ? source.id.startsWith('memory') : source.id.startsWith('knowledge'));
}

export function VaultHealthNotice({ scope }: { scope: VaultScope }) {
  const { data, error } = useQuery({
    queryKey: ['vault-status'],
    queryFn: getVaultStatus,
    staleTime: 30_000,
    // A diagnostic chip must not retry-storm the health endpoint; the next page
    // load or refresh re-reads it.
    retry: false,
  });

  if (error) {
    return (
      <div
        className={`${CHIP_CLASS} border-warning/30 bg-warning/10 text-warning`}
        role="status"
        data-testid="vault-health-unavailable"
        data-vault-state="UNAVAILABLE"
      >
        Vault health unavailable — the status read failed.
      </div>
    );
  }

  const sources = sourcesForScope(data?.sources ?? [], scope);
  if (sources.length === 0) return null;
  // Every external vault off is the normal local-only setup; three "off"
  // chips on every page load are noise, not a health signal.
  if (sources.every((source) => source.enabled === false)) return null;

  return (
    <div className="vault-health flex flex-wrap items-center gap-2" role="status" aria-label="Verified vault health">
      {sources.map((source) => (
        <span
          key={source.id}
          className={`${CHIP_CLASS} ${STATE_CLASS[source.state]}`}
          data-testid={`vault-source-${source.id}`}
          data-vault-state={source.state}
          title={
            source.reason
              ? `${source.label} — ${source.reason}`
              : `${source.label} — ${source.state.toLowerCase()}`
          }
        >
          <span className="font-medium">{source.label}</span>
          <span>{STATE_WORD[source.state]}</span>
          {source.reason && (
            <span className="text-[10.5px] opacity-80">
              {REASON_WORD[source.reason] ?? 'external read path unavailable'}
            </span>
          )}
        </span>
      ))}
    </div>
  );
}

export default VaultHealthNotice;
