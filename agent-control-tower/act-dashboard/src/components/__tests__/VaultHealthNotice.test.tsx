import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { VaultHealthNotice } from '../VaultHealthNotice';
import { getVaultStatus } from '../../api/vault';

vi.mock('../../api/vault', () => ({
  getVaultStatus: vi.fn(),
}));

const mockedGetVaultStatus = vi.mocked(getVaultStatus);

function source(over: Record<string, unknown> = {}) {
  return {
    id: 'knowledge-vault',
    label: 'Knowledge vault',
    enabled: true,
    endpoint: 'http://127.0.0.1:8181',
    collections: ['knowledge-verified'],
    state: 'AVAILABLE',
    reason: null,
    checkedAt: '2026-12-03T09:00:00Z',
    ...over,
  };
}

function ui(scope: 'memory' | 'knowledge' = 'knowledge') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <VaultHealthNotice scope={scope} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('VaultHealthNotice', () => {
  it('returns nothing when every external vault is disabled', async () => {
    mockedGetVaultStatus.mockResolvedValue({
      sources: [
        source({ enabled: false, state: 'DISABLED', reason: 'qmd-disabled' }),
        source({ id: 'knowledge-weknora', label: 'Knowledge (WeKnora)', enabled: false, state: 'DISABLED', reason: 'weknora-disabled' }),
      ],
    } as never);
    ui();

    await vi.waitFor(() => expect(mockedGetVaultStatus).toHaveBeenCalled());
    expect(screen.queryByRole('status', { name: /verified vault health/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('vault-source-knowledge-vault')).not.toBeInTheDocument();
    expect(screen.queryByTestId('vault-source-knowledge-weknora')).not.toBeInTheDocument();
  });

  it('keeps chips when at least one vault is enabled', async () => {
    mockedGetVaultStatus.mockResolvedValue({
      sources: [
        source({ state: 'DEGRADED', reason: 'qmd-error' }),
        source({ id: 'knowledge-weknora', label: 'Knowledge (WeKnora)', enabled: false, state: 'DISABLED', reason: 'weknora-disabled' }),
      ],
    } as never);
    ui();

    expect(await screen.findByTestId('vault-source-knowledge-vault')).toBeInTheDocument();
    expect(screen.getByTestId('vault-source-knowledge-weknora')).toBeInTheDocument();
  });
});
