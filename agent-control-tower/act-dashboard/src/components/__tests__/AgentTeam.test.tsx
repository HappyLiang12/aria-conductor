import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import AgentTeam from '../AgentTeam';
import { listAgents } from '../../api/agents';
import type { Agent } from '../../types';

vi.mock('../../api/agents', () => ({ listAgents: vi.fn() }));

const agent = (over: Partial<Agent> = {}): Agent => ({
  id: 'a-1',
  name: 'Dev Agent',
  description: '',
  agentType: 'ADK',
  role: 'dev',
  model: 'gpt-4o-mini',
  provider: 'opencode',
  healthStatus: 'HEALTHY',
  createdAt: '2026-01-01T00:00:00Z',
  ...over,
});

const real = [
  agent({ id: 'a-1', name: 'Dev Agent' }),
  agent({ id: 'a-2', name: 'QA Agent' }),
  agent({ id: 'a-3', name: 'Review Agent' }),
  agent({ id: 'a-4', name: 'Ops Agent' }),
];
const testAgents = Array.from({ length: 30 }, (_, i) =>
  agent({ id: `t-${i}`, name: `e2e-agent-${i}` }));

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AgentTeam />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const visibleRows = (container: HTMLElement) => container.querySelectorAll('.agent');

describe('AgentTeam real crew vs test/stale agents', () => {
  beforeEach(() => {
    vi.mocked(listAgents).mockReset();
  });

  it('shows 4 real crew rows and folds 30 test agents behind one collapsed section', async () => {
    vi.mocked(listAgents).mockResolvedValue([...real, ...testAgents]);
    const { container } = ui();

    await screen.findByText('Dev Agent');
    expect(visibleRows(container)).toHaveLength(4);
    expect(screen.getByText(/4 registered/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /show test \/ stale \(30\)/i })).toBeInTheDocument();
    expect(screen.queryByText('e2e-agent-0')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /show test \/ stale \(30\)/i }));
    expect(visibleRows(container)).toHaveLength(34);
  });

  it('lets an explicit origin win over the naming convention', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      agent({ id: 'a-real', name: 'e2e-canary', origin: 'USER' }),
      agent({ id: 'a-test', name: 'Nightly Fixture', origin: 'E2E' }),
    ]);
    const { container } = ui();

    await screen.findByText('e2e-canary');
    expect(visibleRows(container)).toHaveLength(1);
    expect(screen.getByRole('button', { name: /show test \/ stale \(1\)/i })).toBeInTheDocument();
    expect(screen.queryByText('Nightly Fixture')).not.toBeInTheDocument();
  });

  it('never puts a destructive action in the test/stale rail and keeps retired agents out', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      ...real,
      agent({ id: 't-gone', name: 'e2e-retired', healthStatus: 'RETIRED' }),
      agent({ id: 't-live', name: 'e2e-live' }),
    ]);
    ui();

    await screen.findByText('Dev Agent');
    expect(screen.getByRole('button', { name: /show test \/ stale \(1\)/i })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /show test \/ stale \(1\)/i }));

    expect(screen.getByText('e2e-live')).toBeInTheDocument();
    expect(screen.queryByText('e2e-retired')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retire/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /open crew/i })).toBeInTheDocument();
  });
});
