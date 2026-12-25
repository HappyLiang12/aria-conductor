import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { RunsPage } from '../RunsPage';
import { runContextManifest } from '../../api/memory';
import type { MemoryManifestView } from '../../api/memory';

/**
 * QA H2: a run had no visible reference/deep link and its context manifest was
 * never rendered. The surface must keep ids out of visible copy while still
 * letting an operator reopen one run (`?run=` permalink) and read how a turn's
 * context was assembled, section by section, in human labels.
 */

const manifestId = '6f1d3f2a-1111-4c2b-9d9e-0123456789ab';

let runsData: unknown[] = [];

vi.mock('../../api/runs', () => ({
  listRuns: vi.fn().mockImplementation(() => Promise.resolve(runsData)),
  createRun: vi.fn().mockResolvedValue({ id: 'r-1' }),
  cancelRun: vi.fn().mockResolvedValue({}),
  pauseRun: vi.fn().mockResolvedValue({}),
  resumeRun: vi.fn().mockResolvedValue({}),
  getRunTrajectory: vi.fn().mockResolvedValue([]),
  getRunToolCalls: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../api/agents', () => ({
  listAgents: vi.fn().mockResolvedValue([{ id: 'a-1', name: 'Aria', healthStatus: 'HEALTHY' }]),
}));
vi.mock('../../api/memory', () => ({
  runContextManifest: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../components/Layout', () => ({
  useWebSocketContext: () => ({ lastMessage: null, isConnected: false }),
}));

const manifestMock = vi.mocked(runContextManifest);

function run(id: string) {
  return {
    id,
    agentId: 'a-1',
    status: 'COMPLETED',
    promptSeed: 'do the thing',
    maxIterations: 10,
    iterationCount: 1,
    totalTokensUsed: 0,
    usageState: 'NOT_REPORTED',
    errorMessage: null,
    finalOutput: null,
    createdAt: '2026-12-03T06:00:00Z',
    completedAt: '2026-12-03T06:01:00Z',
    conversationId: null,
  };
}

function ui(initialEntries: string[] = ['/runs']) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={initialEntries}>
        <RunsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function manifest(over: Partial<MemoryManifestView> = {}): MemoryManifestView {
  return {
    id: manifestId,
    runId: 'r-2',
    turnNumber: 1,
    conversationId: null,
    agentId: null,
    providerId: null,
    adapter: 'qoder',
    maxChars: 4000,
    estimatedTokens: 240,
    createdAt: '2026-12-03T06:00:30Z',
    sections: [
      { id: 'memory:qmd', sources: ['qmd://memory-verified/qa.md'], chars: 900, tokens: 240, truncated: false },
      { id: 'tools', sources: ['tool-catalog'], chars: 1200, tokens: 320, truncated: false },
    ],
    dropped: [],
    degraded: [],
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  runsData = [run('r-1'), run('r-2')];
  manifestMock.mockResolvedValue([]);
});

describe('RunsPage run traceability (H2)', () => {
  it('opens the run named by ?run= so a run detail is deep-linkable', async () => {
    ui(['/runs?run=r-2']);

    expect(await screen.findByText('Tokens Used')).toBeInTheDocument();
    expect(await screen.findByText('Context Manifest')).toBeInTheDocument();
  });

  it('scrolls a permalinked run into view and flashes its row (CREW-F9)', async () => {
    const scrollSpy = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      value: scrollSpy,
      configurable: true,
    });
    try {
      ui(['/runs?run=r-2']);

      await screen.findByText('Tokens Used');
      await waitFor(() => expect(scrollSpy).toHaveBeenCalled());
      expect(scrollSpy.mock.calls[0][0]).toMatchObject({ block: 'center' });
      const row = document.querySelector('[data-run-id="r-2"]') as HTMLElement;
      expect(row).not.toBeNull();
      expect(row.className).toContain('ring-2');
    } finally {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView;
    }
  });

  it('opens a row from its own Details button without scrolling or flashing it', async () => {
    const scrollSpy = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      value: scrollSpy,
      configurable: true,
    });
    try {
      ui();
      const row = (await screen.findByTestId('run-row-r-2')) as HTMLElement;
      fireEvent.click(within(row).getByRole('button', { name: 'Details' }));
      expect(await screen.findByText('Tokens Used')).toBeInTheDocument();
      // The row was already in view when clicked: no scroll and no flash ring.
      expect(scrollSpy).not.toHaveBeenCalled();
      expect(screen.getByTestId('run-row-r-2').className).not.toContain('ring-2');
    } finally {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollIntoView;
    }
  });

  it('reports an unknown ?run= id inline and offers a reset (CREW-F9)', async () => {
    ui(['/runs?run=missing-run']);

    const notice = await screen.findByTestId('run-not-found');
    expect(notice).toHaveTextContent(/run not found/i);
    expect(notice).not.toHaveTextContent('missing-run');

    // Narrow the list first: "Show all runs" must also clear the filters, not
    // just the dead permalink, or the reset would leave a filtered view.
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'FAILED' } });
    fireEvent.change(screen.getByLabelText('Agent'), { target: { value: 'a-1' } });

    fireEvent.click(within(notice).getByRole('button', { name: /show all runs/i }));
    await waitFor(() => expect(screen.queryByTestId('run-not-found')).not.toBeInTheDocument());
    expect((screen.getByLabelText('Status') as HTMLSelectElement).value).toBe('');
    expect((screen.getByLabelText('Agent') as HTMLSelectElement).value).toBe('');
    expect(await screen.findByTestId('run-row-r-2')).toBeInTheDocument();
  });

  it('offers an "Open run" permalink that opens that run and keeps Copy reference', async () => {
    ui();

    const row = (await screen.findByTestId('run-row-r-2')) as HTMLElement;
    const openRun = within(row).getByRole('link', { name: /open run/i });
    expect(openRun).toHaveAttribute('href', '/runs?run=r-2');
    // The reference action stays beside it, never replaced by the link.
    expect(within(row).getByRole('button', { name: /copy reference/i })).toBeInTheDocument();

    fireEvent.click(openRun);
    await waitFor(() => expect(screen.getByText('Tokens Used')).toBeInTheDocument());
    // The id survives only in the URL/attribute surface, never as visible text.
    expect(screen.queryByText('r-2')).not.toBeInTheDocument();
  });

  it('links a run detail to that run transcript', async () => {
    ui(['/runs?run=r-2']);
    await screen.findByText('Tokens Used');

    const link = screen.getByRole('link', { name: /view transcript/i });
    expect(link).toHaveAttribute('href', '/chat?runId=r-2');
  });

  it('renders the run context manifest with human section labels', async () => {
    manifestMock.mockResolvedValue([manifest({
      degraded: ['memory-recall-degraded'],
      dropped: ['knowledge'],
    })]);
    ui(['/runs?run=r-2']);

    const panel = (await screen.findByText('Context Manifest')).closest('.detail-manifest') as HTMLElement;
    await waitFor(() => expect(within(panel).getByText(/turn #1/i)).toBeInTheDocument());

    expect(within(panel).getByText(/verified memory \(vault\)/i)).toBeInTheDocument();
    expect(within(panel).getByText(/tool catalog/i)).toBeInTheDocument();
    // The raw codes stay visible as the reason trail; the manifest id never does.
    expect(within(panel).getByText(/memory-recall-degraded/)).toBeInTheDocument();
    expect(within(panel).getByText(/dropped/i)).toBeInTheDocument();
    expect(within(panel).queryByText(manifestId)).not.toBeInTheDocument();
    expect(within(panel).queryByText(/memory:qmd/)).not.toBeInTheDocument();
  });

  it('keeps id-only context sources out of visible copy and shows a count', async () => {
    // Policy sources are the agent UUID and memory recall sources are entity
    // ids; a real manifest must not paint either one into the section row.
    const agentUuid = '0b7c4a2e-3333-4d5f-8a9b-0123456789cd';
    manifestMock.mockResolvedValue([manifest({
      sections: [
        { id: 'policy.agent', sources: [agentUuid], chars: 400, tokens: 100, truncated: false },
        {
          id: 'memory:qmd',
          sources: [agentUuid, 'qmd://memory-verified/notes.md'],
          chars: 900,
          tokens: 240,
          truncated: false,
        },
      ],
    })]);
    ui(['/runs?run=r-2']);

    const panel = (await screen.findByText('Context Manifest')).closest('.detail-manifest') as HTMLElement;
    await waitFor(() => expect(within(panel).getByText(/turn #1/i)).toBeInTheDocument());

    expect(within(panel).getByText('qmd://memory-verified/notes.md')).toBeInTheDocument();
    expect(within(panel).getByText('1 source')).toBeInTheDocument();
    expect(panel.textContent).not.toContain(agentUuid);
    expect(panel.textContent).not.toContain('[id]');
  });

  it('keeps an id inside a section label out of visible copy', async () => {
    // Live QA: section ids such as `knowledge:<uuid>` were turned into a
    // human label with the UUID still attached ("Knowledge fd8fbbf5-…").
    const sectionUuid = '0b7c4a2e-3333-4d5f-8a9b-0123456789cd';
    manifestMock.mockResolvedValue([manifest({
      sections: [
        {
          id: `knowledge:${sectionUuid}`,
          sources: ['qmd://knowledge-verified/notes.md'],
          chars: 300,
          tokens: 80,
          truncated: false,
        },
      ],
    })]);
    ui(['/runs?run=r-2']);

    const panel = (await screen.findByText('Context Manifest')).closest('.detail-manifest') as HTMLElement;
    await waitFor(() => expect(within(panel).getByText(/turn #1/i)).toBeInTheDocument());

    expect(within(panel).getByText('Knowledge')).toBeInTheDocument();
    expect(panel.textContent).not.toContain(sectionUuid);
    expect(panel.textContent).not.toContain('0b7c4a2e');
  });

  it('states that no manifest was recorded instead of faking one', async () => {
    ui(['/runs?run=r-2']);

    const panel = (await screen.findByText('Context Manifest')).closest('.detail-manifest') as HTMLElement;
    expect(await within(panel).findByText(/no context manifest recorded/i)).toBeInTheDocument();
  });
});
