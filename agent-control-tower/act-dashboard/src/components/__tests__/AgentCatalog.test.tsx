import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AgentCatalog } from '../AgentCatalog';
import type { AgentTemplate } from '../../types';

vi.mock('../../api/agents', () => ({
  getTemplates: vi.fn(),
  createFromTemplate: vi.fn(),
  createAgent: vi.fn(),
  listAgents: vi.fn(),
}));

const TEMPLATES: AgentTemplate[] = [
  {
    id: 't-dev',
    label: 'Dev Agent',
    agentType: 'ADK',
    role: 'dev',
    model: 'gpt-4o-mini',
    provider: 'openai',
    description: 'Implements changes.',
  },
];

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AgentCatalog />
    </QueryClientProvider>,
  );
}

describe('AgentCatalog (Wave 2 B1)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { getTemplates, createFromTemplate, createAgent, listAgents } = await import('../../api/agents');
    (getTemplates as ReturnType<typeof vi.fn>).mockResolvedValue(TEMPLATES);
    (createFromTemplate as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'a-new' });
    (createAgent as ReturnType<typeof vi.fn>).mockResolvedValue({ id: 'a-new' });
    (listAgents as ReturnType<typeof vi.fn>).mockResolvedValue([]);
  });

  it('renders each template tile on a token card surface and keeps the catalog hook', async () => {
    const { container } = ui();

    expect(await screen.findByText('Dev Agent')).toBeInTheDocument();
    expect(container.querySelector('[data-testid="agent-catalog"]')).not.toBeNull();
    const tile = container.querySelector('[data-template="t-dev"]') as HTMLElement;
    expect(tile).not.toBeNull();
    expect(tile.className).toContain('tmpl');
    expect(tile.className).toContain('bg-card');
    // Same initials convention as the crew cards: first two words, not one letter.
    expect(tile.querySelector('.ic')?.textContent).toBe('DA');
  });

  it('deploys the pressed template through createFromTemplate', async () => {
    const { createFromTemplate } = await import('../../api/agents');
    ui();
    await screen.findByText('Dev Agent');

    await userEvent.click(screen.getByRole('button', { name: '+ Deploy' }));

    await waitFor(() => expect(createFromTemplate).toHaveBeenCalledWith('t-dev'));
  });

  it('renders the deploy action as the shared control on the C card radius', async () => {
    const { container } = ui();
    await screen.findByText('Dev Agent');

    const deploy = screen.getByRole('button', { name: '+ Deploy' });
    expect(deploy).toHaveAttribute('data-slot', 'button');
    // The frozen E2E selector (journey-crew-deploy-run / template-api) still
    // resolves to this shared control.
    expect(deploy.className).toContain('add-btn');
    expect(deploy.querySelector('svg')).not.toBeNull();

    const tile = container.querySelector('[data-template="t-dev"]') as HTMLElement;
    expect(tile.className).toContain('bg-card');
    expect(tile.className).toContain('rounded-lg');
    expect(tile.className).not.toContain('rounded-xl');
  });

  it('wraps a long template description instead of clipping it', async () => {
    const { getTemplates } = await import('../../api/agents');
    const longDescription =
      'Prepares the release notes, checks the changelog against the merged pull requests, and reports every unreleased change before the steward signs off.';
    (getTemplates as ReturnType<typeof vi.fn>).mockResolvedValue([
      { ...TEMPLATES[0], description: longDescription },
    ]);
    ui();

    const description = await screen.findByText(longDescription);
    expect(description.className).toContain('break-words');
    expect(description.textContent).toBe(longDescription);
  });
});
