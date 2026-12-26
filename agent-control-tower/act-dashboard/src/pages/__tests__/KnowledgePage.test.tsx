import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { KnowledgePage, formatVersion } from '../KnowledgePage';
import type { KnowledgeItem } from '../../types';

vi.mock('../../api/knowledge', () => ({
  listKnowledge: vi.fn(),
  createKnowledge: vi.fn(),
  batchReviewKnowledge: vi.fn(),
  updateKnowledge: vi.fn(),
  getKnowledgeYaml: vi.fn(),
  getKnowledgeVersions: vi.fn(),
  updateKnowledgeContent: vi.fn(),
}));
vi.mock('../../api/agents', () => ({
  listAgents: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../api/vault', () => ({
  getVaultStatus: vi.fn().mockResolvedValue({ sources: [] }),
}));
vi.mock('../../components/Layout', () => ({
  useWebSocketContext: () => ({
    lastMessage: null,
    isConnected: true,
    subscribe: () => ({ unsubscribe: () => {} }),
  }),
}));

import {
  listKnowledge,
  updateKnowledge,
  batchReviewKnowledge,
  createKnowledge,
  getKnowledgeYaml,
  getKnowledgeVersions,
  updateKnowledgeContent,
} from '../../api/knowledge';
import { listAgents } from '../../api/agents';
import { getVaultStatus } from '../../api/vault';

function mkItem(over: Partial<KnowledgeItem> = {}): KnowledgeItem {
  return {
    id: 'k-1',
    name: 'Review Skill',
    type: 'SKILL',
    description: 'A skill awaiting review',
    currentVersion: 1,
    status: 'PENDING',
    sensitivity: 'INTERNAL',
    createdAt: new Date().toISOString(),
    ...over,
  };
}

function ui() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <KnowledgePage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listKnowledge).mockResolvedValue([mkItem()]);
  vi.mocked(createKnowledge).mockResolvedValue(mkItem({ name: 'New Skill' }));
  vi.mocked(updateKnowledge).mockResolvedValue(mkItem());
  vi.mocked(batchReviewKnowledge).mockResolvedValue(
    [mkItem()].map((r) => ({ status: 'fulfilled' as const, value: r })),
  );
  vi.mocked(getKnowledgeVersions).mockResolvedValue([]);
  vi.mocked(updateKnowledgeContent).mockResolvedValue(mkItem());
});

describe('KnowledgePage token surfaces (Wave 2 C1)', () => {
  it('renders the page header and governance sections on token surfaces', async () => {
    ui();
    await screen.findByTitle('Approve');

    expect(document.querySelector('[data-slot="page-header"]')).not.toBeNull();
    // Promotion path, per-agent spaces, review queue and library.
    expect(document.querySelectorAll('[data-slot="card"]').length).toBeGreaterThanOrEqual(4);
    expect(document.querySelector('[data-slot="badge"]')).not.toBeNull();
  });
});

describe('KnowledgePage submission', () => {
  it('opens an interactive token dialog and submits the entered knowledge', async () => {
    const user = userEvent.setup();
    ui();
    await user.click(await screen.findByRole('button', { name: '+ Submit New' }));

    const dialog = screen.getByRole('dialog', { name: 'Submit New Knowledge' });
    expect(dialog).toHaveClass('bg-card');
    expect(dialog).toHaveClass('knowledge-pop');

    await user.type(screen.getByLabelText('Title'), 'New Skill');
    await user.type(screen.getByLabelText('Description'), 'Summary');
    await user.type(screen.getByLabelText('Content'), 'Body');
    await user.click(screen.getByRole('button', { name: 'Submit for Review' }));

    await waitFor(() => expect(createKnowledge).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createKnowledge).mock.calls[0][0]).toEqual({
      name: 'New Skill',
      type: 'SKILL',
      description: 'Summary',
      content: 'Body',
      sensitivity: 'INTERNAL',
    });
  });
});

describe('KnowledgePage review confirmation (#UI audit)', () => {
  it('review_requiresConfirmation: clicking ✓ opens a dialog and the mutation fires only on confirm', async () => {
    ui();
    fireEvent.click(await screen.findByTitle('Approve'));

    expect(screen.getByText('Confirm Review')).toBeInTheDocument();
    expect(updateKnowledge).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Confirm Review')).not.toBeInTheDocument();
    expect(updateKnowledge).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTitle('Approve'));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Approve/i }));
    await waitFor(() =>
      expect(updateKnowledge).toHaveBeenCalledWith('k-1', { status: 'APPROVED', reason: '' }),
    );
  });

  it('reject via ✗ fires only after dialog confirm', async () => {
    ui();
    fireEvent.click(await screen.findByTitle('Reject'));

    expect(screen.getByText('Confirm Review')).toBeInTheDocument();
    expect(updateKnowledge).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Confirm Reject/i }));
    await waitFor(() =>
      expect(updateKnowledge).toHaveBeenCalledWith('k-1', { status: 'REJECTED', reason: 'Rejected' }),
    );
  });

  it('batch approve goes through the confirm dialog', async () => {
    ui();
    await screen.findByTitle('Approve');
    // "Select all visible" is the first checkbox in the review queue toolbar
    const checkboxes = document.querySelectorAll('input[type="checkbox"]');
    fireEvent.click(checkboxes[0]);
    fireEvent.click(screen.getByRole('button', { name: /Batch Approve/ }));

    expect(screen.getByText('Confirm Review')).toBeInTheDocument();
    expect(batchReviewKnowledge).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Confirm Approve/i }));
    await waitFor(() =>
      expect(batchReviewKnowledge).toHaveBeenCalledWith(['k-1'], true, 'Batch approved'),
    );
  });
});

describe('KnowledgePage promote confirmation (#UI audit Task 10)', () => {
  function mockApprovedLibrary() {
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'k-live', name: 'Live Playbook', status: 'APPROVED', currentVersion: 2 }),
    ]);
  }

  async function selectApprovedItem() {
    const title = await screen.findByText('Live Playbook');
    fireEvent.click(title.closest('.kitem') as HTMLElement);
    await screen.findByRole('button', { name: /Promote/ });
  }

  it('does not promote until the operator confirms', async () => {
    mockApprovedLibrary();
    ui();
    await selectApprovedItem();

    fireEvent.click(screen.getByRole('button', { name: /Promote/ }));

    // Nothing may fire from the first click — the dialog only opens.
    expect(updateKnowledge).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(updateKnowledge).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Promote/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(updateKnowledge).toHaveBeenCalledTimes(1));
    // KM-F1: the promote body carries the item's type so the backend can
    // apply source-type defaults instead of rejecting an empty body.
    expect(updateKnowledge).toHaveBeenCalledWith('k-live', {
      status: 'PROMOTED',
      targetType: 'SKILL',
    });
    // Completion clears the pending state.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('backdrop click clears the pending promote without mutating', async () => {
    mockApprovedLibrary();
    ui();
    await selectApprovedItem();

    fireEvent.click(screen.getByRole('button', { name: /Promote/ }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.click(document.querySelector('.modal-overlay') as HTMLElement);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(updateKnowledge).not.toHaveBeenCalled();
  });

  it('surfaces the backend rejection instead of failing silently', async () => {
    mockApprovedLibrary();
    vi.mocked(updateKnowledge).mockRejectedValueOnce({
      response: { data: { message: 'Promote denied: the item is already in review.' } },
    });
    ui();
    await selectApprovedItem();

    fireEvent.click(screen.getByRole('button', { name: /Promote/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(
      await screen.findByText('Promote denied: the item is already in review.'),
    ).toBeInTheDocument();
    expect(updateKnowledge).toHaveBeenCalledTimes(1);
  });
});

describe('KnowledgePage version rendering (approved list render site)', () => {
  /** Reads the meta line ("<version> · <owner> · <date>") of a rendered item card. */
  function metaLineOf(name: string): string {
    const title = screen.getByText(name);
    const card = title.closest('.kitem');
    return (card?.querySelector('.desc')?.textContent ?? '').trim();
  }

  it('renders an em dash for a null version and exactly "v1.0.0" for an already-prefixed version', async () => {
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'k-null', name: 'Unversioned Playbook', status: 'APPROVED', currentVersion: null }),
      mkItem({ id: 'k-prefixed', name: 'Prefixed Playbook', status: 'APPROVED', currentVersion: 'v1.0.0' }),
    ]);
    ui();
    await screen.findByText('Unversioned Playbook');

    const nullMeta = metaLineOf('Unversioned Playbook');
    const prefixedMeta = metaLineOf('Prefixed Playbook');

    // A null version must render the em dash placeholder — never a bare "v".
    expect(nullMeta).toMatch(/^—\s·/);
    expect(nullMeta).not.toMatch(/^v\s*·/);

    // An already-prefixed version must not be prefixed twice.
    expect(prefixedMeta).toMatch(/^v1\.0\.0\s·/);
    expect(prefixedMeta).not.toContain('vv1.0.0');
  });
});

describe('formatVersion', () => {
  it('returns an em dash when the backend sends null', () => {
    expect(formatVersion(null)).toBe('—');
  });
  it('does not double the v prefix when the backend value already has one', () => {
    expect(formatVersion('v1.0.0')).toBe('v1.0.0');
  });
  it('adds the v prefix to a bare number', () => {
    expect(formatVersion(3)).toBe('v3');
  });
  it('returns an em dash when the backend sends a whitespace-only value', () => {
    expect(formatVersion('   ')).toBe('—');
  });
});

// ---------------------------------------------------------------------------
// Task 11: ownership is a fact, not an inference. An item without a matching
// agentId belongs to the Unattributed bucket - never a hash-picked agent and
// never a "Shared" permission claim.
// ---------------------------------------------------------------------------

const agentA = {
  id: 'agent-a', name: 'Agent A', role: 'developer', agentType: 'ADK',
  healthStatus: 'HEALTHY', description: '', model: '', provider: 'opencode',
  createdAt: '2026-01-01T00:00:00Z',
} as never;
const agentB = {
  id: 'agent-b', name: 'Agent B', role: 'qa', agentType: 'ADK',
  healthStatus: 'HEALTHY', description: '', model: '', provider: 'opencode',
  createdAt: '2026-01-01T00:00:00Z',
} as never;
const agentC = {
  id: 'agent-c', name: 'Agent C', role: 'reviewer', agentType: 'ADK',
  healthStatus: 'HEALTHY', description: '', model: '', provider: 'opencode',
  createdAt: '2026-01-01T00:00:00Z',
} as never;

function totalOf(button: HTMLElement): number {
  return Number(button.querySelector('.metrics b')?.textContent ?? Number.NaN);
}

function spaceButtons(): HTMLElement[] {
  return Array.from(document.querySelectorAll('.kspace')) as HTMLElement[];
}

describe('KnowledgePage truthful ownership (Task 11)', () => {
  beforeEach(() => {
    vi.mocked(listAgents).mockResolvedValue([agentA, agentB] as never);
  });

  afterEach(() => {
    vi.mocked(listAgents).mockResolvedValue([]);
  });

  it('shows Unattributed for a missing owner and never invents one', async () => {
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'item-1', name: 'Legacy import', status: 'APPROVED', agentId: 'missing-agent' } as never),
    ]);
    ui();

    expect(await screen.findByRole('button', { name: /unattributed/i })).toBeInTheDocument();
    expect((await screen.findAllByText('Unattributed')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Shared')).not.toBeInTheDocument();
  });

  it('does not migrate an unowned item when another agent is added', async () => {
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'item-1', agentId: 'missing-agent' } as never),
    ]);

    const first = ui();
    expect(totalOf(await screen.findByRole('button', { name: /unattributed/i }))).toBe(1);
    first.unmount();

    // A third unrelated agent appears: ownership cannot change, because none
    // was ever derived from the agent list.
    vi.mocked(listAgents).mockResolvedValue([agentA, agentB, agentC] as never);
    ui();
    expect(totalOf(await screen.findByRole('button', { name: /unattributed/i }))).toBe(1);
    expect(totalOf(screen.getByRole('button', { name: /Agent C/ }))).toBe(0);
  });

  it('filters the review queue to unowned items from the Unattributed space', async () => {
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'owned', name: 'Owned pending', status: 'PENDING', agentId: 'agent-a' } as never),
      mkItem({ id: 'lost', name: 'Unowned pending', status: 'PENDING', agentId: 'gone' } as never),
    ]);
    ui();

    expect(await screen.findByText('Owned pending')).toBeInTheDocument();
    expect(screen.getByText('Unowned pending')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /unattributed/i }));
    await waitFor(() => expect(screen.queryByText('Owned pending')).not.toBeInTheDocument());
    expect(screen.getByText('Unowned pending')).toBeInTheDocument();

    // Toggling the same space again clears the filter.
    fireEvent.click(screen.getByRole('button', { name: /unattributed/i }));
    await waitFor(() => expect(screen.getByText('Owned pending')).toBeInTheDocument());
  });

  it('accounts for every loaded item across real spaces and the Unattributed bucket', async () => {
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'k-1', status: 'PENDING', agentId: 'agent-a' } as never),
      mkItem({ id: 'k-2', status: 'APPROVED', agentId: 'agent-b' } as never),
      mkItem({ id: 'k-3', status: 'PENDING', agentId: 'gone' } as never),
      mkItem({ id: 'k-4', status: 'APPROVED' } as never),
    ]);
    ui();

    await screen.findByRole('button', { name: /unattributed/i });
    const spaces = spaceButtons();
    const total = spaces.reduce((sum, el) => sum + totalOf(el), 0);
    expect(total).toBe(4);
  });

  it('labels an unowned approved item Unattributed in the row and the detail', async () => {
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'k-live', name: 'Legacy playbook', status: 'APPROVED', agentId: 'gone' } as never),
    ]);
    ui();

    const title = await screen.findByText('Legacy playbook');
    const row = title.closest('.kitem') as HTMLElement;
    expect(row.textContent).toContain('Unattributed');
    expect(screen.queryByText('Shared')).not.toBeInTheDocument();

    fireEvent.click(row);
    const detail = document.querySelector('.kb-detail .meta') as HTMLElement;
    expect(detail.textContent).toContain('Unattributed');
    expect(detail.textContent).not.toContain('Shared');
  });

  it('never claims an item is Unattributed when the agent list failed to load', async () => {
    // A failed ownership source is not evidence of missing ownership: the item
    // must still be listed, but no bucket and no ownership label may be invented.
    vi.mocked(listAgents).mockRejectedValue(new Error('agents unavailable'));
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'k-live', name: 'Legacy playbook', status: 'APPROVED', agentId: 'agent-a' } as never),
    ]);
    ui();

    expect(await screen.findByText('Legacy playbook')).toBeInTheDocument();
    expect(await screen.findByText(/agent ownership unavailable/i)).toBeInTheDocument();
    expect(screen.queryByText('Unattributed')).not.toBeInTheDocument();
    expect(screen.queryByText(/No agents registered yet/i)).not.toBeInTheDocument();
    expect(spaceButtons()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Task 13: C knowledge governance. The page keeps every branch (promotion
// path, agent spaces, submitted review, unified library, submit form and the
// view/review/promote dialogs) while associating real form controls, exposing
// the workflow view modes as tabs, wrapping long ownership labels and keeping
// partial ownership truthful instead of filling it with a raw id.
// ---------------------------------------------------------------------------

describe('KnowledgePage C governance (Task 13)', () => {
  const LONG_AGENT =
    'Agent With An Extremely Long Operator Assigned Display Name For Ownership';
  const LONG_ITEM =
    'Playbook With An Extremely Long Governance Title That Must Never Be Truncated In The Queue';

  it('keeps the page header and every governance branch on one page', async () => {
    ui();

    const heading = await screen.findByRole('heading', {
      level: 1,
      name: 'Knowledge Governance',
    });
    expect(heading.closest('[data-slot="page-header"]')).not.toBeNull();
    // The 4-card promotion tutorial is collapsed behind "How it works" so real
    // knowledge items land above the fold.
    const toggle = screen.getByRole('button', { name: /how it works/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelectorAll('.kstep')).toHaveLength(0);
    for (const title of [
      'Per-Agent Spaces',
      'Submitted For Review',
      'Unified Knowledge Space',
    ]) {
      expect(screen.getByRole('heading', { level: 2, name: title })).toBeInTheDocument();
    }

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(document.querySelectorAll('.kstep')).toHaveLength(4);
    expect(screen.getByText('Stage 01')).toBeInTheDocument();
    expect(screen.getByText('Stage 04')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Promotion Path / governance flow' }),
    ).toBeInTheDocument();
  });

  it('associates the library search and review note through Field', async () => {
    ui();

    const search = await screen.findByLabelText('Search library');
    expect(search).toHaveAttribute('id', 'knowledge-search');
    expect(search.closest('[data-slot="field"]')).not.toBeNull();

    const note = await screen.findByLabelText('Review note (optional)');
    expect(note).toHaveAttribute('id', 'knowledge-review-reason');
    expect(note.closest('[data-slot="field"]')).not.toBeNull();
  });

  it('gives each review checkbox an item-specific name', async () => {
    ui();

    expect(
      await screen.findByRole('checkbox', { name: 'Select all visible' }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('checkbox', { name: 'Select Review Skill' }),
    ).toBeInTheDocument();
  });

  it('composes the submit form from shared Field controls', async () => {
    ui();
    fireEvent.click(await screen.findByRole('button', { name: '+ Submit New' }));

    const dialog = await screen.findByRole('dialog', { name: 'Submit New Knowledge' });
    for (const label of ['Title', 'Type', 'Sensitivity', 'Description', 'Content']) {
      expect(within(dialog).getByLabelText(label)).toBeInTheDocument();
    }
    expect(dialog.querySelectorAll('[data-slot="field"]')).toHaveLength(5);
    // The WORKFLOW type option stays available for the governance E2E contract.
    const type = within(dialog).getByLabelText('Type') as HTMLSelectElement;
    expect(type.querySelector('option[value="WORKFLOW"]')).not.toBeNull();
  });

  it('exposes the workflow view modes as tabs with arrow-key navigation', async () => {
    const user = userEvent.setup();
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'k-flow', name: 'Flow Playbook', status: 'APPROVED', type: 'WORKFLOW' }),
    ]);
    vi.mocked(getKnowledgeYaml).mockResolvedValue('steps:\n  - name: first');
    ui();

    fireEvent.click(await screen.findByText('Flow Playbook'));

    const markdown = await screen.findByRole('tab', { name: 'Markdown' });
    const yaml = screen.getByRole('tab', { name: 'YAML' });
    expect(markdown).toHaveAttribute('aria-selected', 'true');
    expect(yaml).toHaveAttribute('aria-selected', 'false');

    markdown.focus();
    await user.keyboard('[ArrowRight]');
    expect(yaml).toHaveFocus();

    await user.click(yaml);
    expect(yaml).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByText(/steps:/)).toBeInTheDocument();
  });

  it('dismisses the review dialog with Escape without mutating', async () => {
    ui();
    fireEvent.click(await screen.findByTitle('Approve'));
    expect(screen.getByText('Confirm Review')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() =>
      expect(screen.queryByText('Confirm Review')).not.toBeInTheDocument(),
    );
    expect(updateKnowledge).not.toHaveBeenCalled();
  });

  it('dismisses the submit dialog with Escape without losing the draft', async () => {
    ui();
    fireEvent.click(await screen.findByRole('button', { name: '+ Submit New' }));
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Escaped draft' },
    });

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Submit New Knowledge' }),
      ).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('button', { name: '+ Submit New' }));
    expect(screen.getByLabelText('Title')).toHaveValue('Escaped draft');
  });

  it('wraps long ownership names instead of truncating them', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      { ...(agentA as Record<string, unknown>), name: LONG_AGENT } as never,
    ]);
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'k-owned', name: 'Owned pending', agentId: 'agent-a' } as never),
    ]);
    ui();

    const space = await screen.findByRole('button', { name: new RegExp(LONG_AGENT.slice(0, 24)) });
    const name = space.querySelector('.name') as HTMLElement;
    expect(name).toHaveAttribute('title', LONG_AGENT);
    expect(name).toHaveClass('break-words', 'wrap-anywhere');
    expect(name).not.toHaveClass('truncate');
  });

  it('wraps long item titles in the queue and the library instead of truncating', async () => {
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'k-long-pending', name: LONG_ITEM, status: 'PENDING' }),
      mkItem({ id: 'k-long-live', name: `${LONG_ITEM} approved`, status: 'APPROVED' }),
    ]);
    ui();

    const pendingTitle = await screen.findByText(LONG_ITEM);
    expect(pendingTitle).toHaveAttribute('title', LONG_ITEM);
    expect(pendingTitle).toHaveClass('break-words');
    expect(pendingTitle).not.toHaveClass('wrap-anywhere', 'truncate');

    const liveTitle = screen.getByText(`${LONG_ITEM} approved`);
    expect(liveTitle).toHaveAttribute('title', `${LONG_ITEM} approved`);
    expect(liveTitle).toHaveClass('break-words');
    expect(liveTitle).not.toHaveClass('wrap-anywhere', 'truncate');
  });

  it('labels partial ownership instead of leaving it blank or showing a raw id', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      { ...(agentA as Record<string, unknown>), id: 'agent-blank', name: '   ' } as never,
    ]);
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'k-owned', name: 'Owned pending', agentId: 'agent-blank' } as never),
      mkItem({ id: 'k-lost', name: 'Unowned pending', agentId: 'agent-missing' } as never),
    ]);
    ui();

    const space = await screen.findByRole('button', { name: /Agent name unavailable/ });
    expect(space).toHaveClass('kspace');

    const owned = screen.getByText('Owned pending').closest('.kitem') as HTMLElement;
    expect(owned.textContent).toContain('Agent name unavailable');
    expect(owned.textContent).not.toContain('agent-blank');

    const lost = screen.getByText('Unowned pending').closest('.kitem') as HTMLElement;
    expect(lost.textContent).toContain('Unattributed');
    expect(lost.textContent).not.toContain('agent-missing');
  });

  it('labels the detail date as created rather than approved', async () => {
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'k-live', name: 'Live Playbook', status: 'APPROVED' }),
    ]);
    ui();

    fireEvent.click(await screen.findByText('Live Playbook'));

    const meta = document.querySelector('.kb-detail .meta') as HTMLElement;
    expect(meta.textContent).toContain('created');
    expect(meta.textContent).not.toContain('approved');
  });

  it('renders item copy as text and never as executable markup', async () => {
    const payload = '<img src=x onerror="window.__pwned=1">';
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({
        id: 'k-live',
        name: 'Unsafe Playbook',
        status: 'APPROVED',
        description: payload,
      }),
    ]);
    ui();

    fireEvent.click(await screen.findByText('Unsafe Playbook'));

    const content = document.querySelector('.kb-detail .content') as HTMLElement;
    expect(content.textContent).toContain(payload);
    expect(content.querySelector('img')).toBeNull();
    expect(content.querySelector('script')).toBeNull();
    expect(document.querySelector('.kb-detail script')).toBeNull();
  });

  it('keeps the submit draft on dismiss and resets it only after success', async () => {
    vi.mocked(createKnowledge).mockResolvedValue(mkItem());
    ui();
    fireEvent.click(await screen.findByRole('button', { name: '+ Submit New' }));
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Draft title' },
    });
    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Draft description' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: '+ Submit New' }));
    expect(screen.getByLabelText('Title')).toHaveValue('Draft title');
    expect(screen.getByLabelText('Description')).toHaveValue('Draft description');

    fireEvent.click(screen.getByRole('button', { name: 'Submit for Review' }));
    await waitFor(() => expect(createKnowledge).toHaveBeenCalled());
    expect(vi.mocked(createKnowledge).mock.calls[0][0]).toEqual(
      expect.objectContaining({ name: 'Draft title', description: 'Draft description' }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Submit New Knowledge' }),
      ).not.toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole('button', { name: '+ Submit New' }));
    expect(screen.getByLabelText('Title')).toHaveValue('');
  });

  it('surfaces a refused submission and keeps the draft for correction', async () => {
    vi.mocked(createKnowledge).mockRejectedValueOnce({
      response: { data: { message: 'Submission denied: operator review required.' } },
    });
    ui();
    fireEvent.click(await screen.findByRole('button', { name: '+ Submit New' }));
    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Refused title' },
    });
    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Refused description' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Submit for Review' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Submission denied: operator review required.',
    );
    expect(
      screen.getByRole('dialog', { name: 'Submit New Knowledge' }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Title')).toHaveValue('Refused title');
  });

  it('reports a refused review decision and keeps the dialog open', async () => {
    vi.mocked(updateKnowledge).mockRejectedValueOnce({
      response: { data: { message: 'Decision denied: operator session required.' } },
    });
    ui();

    fireEvent.click(await screen.findByTitle('Approve'));
    fireEvent.click(screen.getByRole('button', { name: /Confirm Approve/i }));

    expect(
      await screen.findByText('Decision denied: operator session required.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Confirm Review')).toBeInTheDocument();
  });
});

// QA M2: vault degradation (qmd-error / qmd-disabled) existed only in raw tool
// JSON. The knowledge surface states each read path's real state.
// ---------------------------------------------------------------------------
describe('KnowledgePage vault health (M2)', () => {
  const source = (over: Record<string, unknown> = {}) => ({
    id: 'knowledge-vault',
    label: 'Knowledge vault',
    enabled: true,
    endpoint: 'http://127.0.0.1:8181',
    collections: ['knowledge-verified'],
    state: 'AVAILABLE',
    reason: null,
    checkedAt: '2026-12-03T09:00:00Z',
    ...over,
  });

  it('shows the knowledge vault and WeKnora states with their real reasons', async () => {
    vi.mocked(getVaultStatus).mockResolvedValueOnce({
      sources: [
        { ...source({ state: 'DEGRADED', reason: 'qmd-error' }) },
        // The memory vault belongs to the Memory page, not this one.
        { ...source({ id: 'memory-vault', label: 'Verified memory vault' }) },
        {
          ...source({
            id: 'knowledge-weknora', label: 'Knowledge (WeKnora)', enabled: true,
            state: 'UNCONFIGURED', reason: 'weknora-unconfigured', collections: [],
          }),
        },
      ] as never,
    });
    ui();

    // KM-F7: the badge reads as plain language; the raw reason code stays in
    // the details tooltip instead of leaking into user-facing copy.
    const vault = await screen.findByTestId('vault-source-knowledge-vault');
    expect(vault).toHaveAttribute('data-vault-state', 'DEGRADED');
    expect(vault).toHaveTextContent(/vault read degraded/i);
    expect(vault).not.toHaveTextContent(/qmd-error/);
    expect(vault).toHaveAttribute('title', expect.stringContaining('qmd-error'));

    const weknora = screen.getByTestId('vault-source-knowledge-weknora');
    expect(weknora).toHaveAttribute('data-vault-state', 'UNCONFIGURED');
    expect(weknora).toHaveTextContent(/external service not configured/i);
    expect(weknora).not.toHaveTextContent(/weknora-unconfigured/);
    expect(weknora).toHaveAttribute('title', expect.stringContaining('weknora-unconfigured'));

    expect(screen.queryByTestId('vault-source-memory-vault')).not.toBeInTheDocument();
  });

  it('never invents a healthy vault when the status read fails', async () => {
    vi.mocked(getVaultStatus).mockRejectedValueOnce(new Error('status read failed'));
    ui();

    expect(await screen.findByTestId('vault-health-unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/vault available/i)).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Task 13 fix round: the moved surfaces must actually paint and behave as an
// aria-modal dialog. The `.knowledge-pop` hook and open state are retained and
// `.modal-dialog`, so the open state and the C typography are asserted as
// important overrides; focus containment, opener restore and stacked Escape
// are asserted behaviourally in jsdom (browser paint remains NOT RUN).
// ---------------------------------------------------------------------------

describe('KnowledgePage Task 13 fixes: dialog visibility', () => {
  it('renders the submit dialog with the legacy hook and an explicit open state', async () => {
    ui();
    fireEvent.click(await screen.findByRole('button', { name: '+ Submit New' }));

    const dialog = screen.getByRole('dialog', { name: 'Submit New Knowledge' });
    // `.knowledge-pop` is the E2E/unit hook and must survive the migration.
    expect(dialog).toHaveClass('knowledge-pop');
    // `open` keeps the state hook; the token utilities own opacity/pointer
    // events, and `transform-none` keeps Tailwind's translate as the single
    // centring transform.
    expect(dialog).toHaveClass('open', 'opacity-100', 'pointer-events-auto', 'transform-none');
    expect(dialog).toHaveClass('-translate-x-1/2', '-translate-y-1/2');
    expect(document.querySelector('.knowledge-pop-scrim')).toHaveClass('open', 'opacity-100');
  });

  it('keeps the C 18/26 and 14/22 scale on the review dialog heading and body', async () => {
    ui();
    fireEvent.click(await screen.findByTitle('Approve'));

    const dialog = screen.getByRole('dialog', { name: 'Confirm Review' });
    const heading = dialog.querySelector('h3') as HTMLElement;
    const body = dialog.querySelector('p') as HTMLElement;
    expect(heading).toHaveClass('text-lg', 'leading-[26px]');
    expect(body).toHaveClass('text-sm', 'leading-[22px]');
  });
});

describe('KnowledgePage Task 13 fixes: aria-modal containment', () => {
  it('focuses the first submit control on open', async () => {
    ui();
    const opener = await screen.findByRole('button', { name: '+ Submit New' });
    opener.focus();
    fireEvent.click(opener);

    expect(screen.getByLabelText('Title')).toHaveFocus();
  });

  it('focuses the safe exit, not the destructive control, of the review dialog on open', async () => {
    ui();
    fireEvent.click(await screen.findByTitle('Approve'));

    // C11: a destructive confirmation must open on the non-mutating exit.
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    expect(screen.getByRole('button', { name: /Confirm Approve/i })).not.toHaveFocus();
  });

  it('traps Tab and Shift+Tab inside the submit dialog', async () => {
    const user = userEvent.setup();
    ui();
    fireEvent.click(await screen.findByRole('button', { name: '+ Submit New' }));

    const close = screen.getByRole('button', { name: 'Close submit form' });
    const submit = screen.getByRole('button', { name: 'Submit for Review' });

    submit.focus();
    await user.tab();
    expect(close).toHaveFocus();

    close.focus();
    await user.tab({ shift: true });
    expect(submit).toHaveFocus();
  });

  it('restores the opener when the dialog closes', async () => {
    ui();
    const opener = await screen.findByRole('button', { name: '+ Submit New' });
    opener.focus();
    fireEvent.click(opener);
    // Focus really moved inside first — otherwise "restored" would be a no-op.
    expect(screen.getByLabelText('Title')).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Submit New Knowledge' }),
      ).not.toBeInTheDocument(),
    );
    expect(opener).toHaveFocus();
  });

  it('closes only the topmost dialog on stacked Escape', async () => {
    ui();
    fireEvent.click(await screen.findByTitle('Approve'));
    expect(screen.getByRole('dialog', { name: 'Confirm Review' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '+ Submit New' }));
    expect(screen.getByRole('dialog', { name: 'Submit New Knowledge' })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Submit New Knowledge' }),
      ).not.toBeInTheDocument(),
    );
    // The review decision is still pending; the first Escape must not reach it.
    expect(screen.getByRole('dialog', { name: 'Confirm Review' })).toBeInTheDocument();
    expect(updateKnowledge).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Confirm Review' })).not.toBeInTheDocument(),
    );
    expect(updateKnowledge).not.toHaveBeenCalled();
  });
});

describe('KnowledgePage Task 13 fixes: field error announcement', () => {
  it('announces a required field once through role=alert and links the field message', async () => {
    ui();
    fireEvent.click(await screen.findByRole('button', { name: '+ Submit New' }));
    fireEvent.click(screen.getByRole('button', { name: 'Submit for Review' }));

    const alerts = await screen.findAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent('Title is required');

    const title = screen.getByLabelText('Title');
    expect(title).toHaveAttribute('aria-invalid', 'true');
    expect(title).toHaveAttribute('aria-describedby', 'knowledge-title-message');
    // The linked message is plain text, so it is not announced a second time.
    const describedBy = document.getElementById('knowledge-title-message') as HTMLElement;
    expect(describedBy).toHaveTextContent('Title is required');
    expect(describedBy).not.toHaveAttribute('role');
    expect(screen.queryAllByRole('alert')).toHaveLength(1);
  });

  it('replaces the announcement when a different field is refused', async () => {
    ui();
    fireEvent.click(await screen.findByRole('button', { name: '+ Submit New' }));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Named item' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit for Review' }));

    const alerts = await screen.findAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent('Description is required');
    expect(createKnowledge).not.toHaveBeenCalled();
  });
});

describe('KnowledgePage Task 13 fixes: inspect rows', () => {
  function mockLibrary() {
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'k-alpha', name: 'Alpha Playbook', status: 'APPROVED', currentVersion: 2 }),
      mkItem({ id: 'k-beta', name: 'Beta Playbook', status: 'APPROVED', type: 'WORKFLOW', currentVersion: 'v1.0.0' }),
    ]);
  }

  it('names the non-toggling row with content, type and version and drops aria-pressed', async () => {
    mockLibrary();
    ui();

    const alpha = await screen.findByRole('button', {
      name: 'Inspect Alpha Playbook (SKILL, v2)',
    });
    const beta = screen.getByRole('button', {
      name: 'Inspect Beta Playbook (WORKFLOW, v1.0.0)',
    });
    for (const row of [alpha, beta]) {
      // Selecting only reveals the item in the detail pane; it never toggles
      // back off, so a pressed state would be a false claim.
      expect(row).not.toHaveAttribute('aria-pressed');
      expect(row).toHaveClass('kitem');
    }
  });

  it('activates the row from the keyboard with Enter and Space', async () => {
    const user = userEvent.setup();
    mockLibrary();
    ui();

    const alpha = await screen.findByRole('button', {
      name: 'Inspect Alpha Playbook (SKILL, v2)',
    });
    alpha.focus();
    await user.keyboard('{Enter}');
    expect(document.querySelector('.kb-detail .ttl')).toHaveTextContent('Alpha Playbook');

    const beta = screen.getByRole('button', {
      name: 'Inspect Beta Playbook (WORKFLOW, v1.0.0)',
    });
    beta.focus();
    await user.keyboard(' ');
    expect(document.querySelector('.kb-detail .ttl')).toHaveTextContent('Beta Playbook');
  });
});

describe('KnowledgePage Task 13 fixes: identity and provenance copy', () => {
  it('draws a placeholder glyph for a blank name and never an id character', async () => {
    vi.mocked(listAgents).mockResolvedValue([
      { ...(agentA as Record<string, unknown>), id: 'agent-blank', name: '   ' } as never,
    ]);
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'k-owned', name: 'Owned pending', agentId: 'agent-blank' } as never),
    ]);
    ui();

    const space = await screen.findByRole('button', { name: /Agent name unavailable/ });
    const avatar = space.querySelector('.top > div') as HTMLElement;
    expect(avatar.textContent).toBe('?');
    expect(avatar.textContent).not.toContain('a');
    expect(avatar.textContent).not.toContain('agent-blank');
  });

  it('labels the review queue date as created rather than submitted', async () => {
    ui();

    const row = (await screen.findByText('Review Skill')).closest('.kitem') as HTMLElement;
    expect(row.textContent).toContain('created');
    expect(row.textContent).not.toContain('submitted');
  });
});

// ---------------------------------------------------------------------------
// QA L4: a space read "62 TOTAL / 1 LIVE" with the 61 retired items invisible
// in the metrics. The total stays inclusive, and the excluded band is named.
// ---------------------------------------------------------------------------
describe('KnowledgePage space totals (L4)', () => {
  beforeEach(() => {
    vi.mocked(listAgents).mockResolvedValue([agentA] as never);
  });

  it('breaks the total down so retired items are visible, not hidden', async () => {
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({ id: 'k-live', name: 'Live skill', status: 'APPROVED', agentId: 'agent-a' } as never),
      mkItem({ id: 'k-r1', name: 'Retired one', status: 'RETIRED', agentId: 'agent-a' } as never),
      mkItem({ id: 'k-r2', name: 'Retired two', status: 'RETIRED', agentId: 'agent-a' } as never),
    ]);
    ui();

    const space = await screen.findByRole('button', { name: /Agent A/ });
    const metrics = Array.from(space.querySelectorAll('.metrics > div')) as HTMLElement[];
    const byLabel = (label: RegExp) =>
      metrics.find((cell) => label.test(cell.textContent ?? ''))?.textContent ?? '';

    expect(byLabel(/total/i)).toMatch(/^3Total/i);
    expect(byLabel(/live/i)).toMatch(/^1Live/i);
    expect(byLabel(/retired/i)).toMatch(/^2Retired/i);
    // The retired count appears once, in the metrics row — no duplicate badge.
    expect(within(space).getAllByText(/^Retired$/)).toHaveLength(1);
    expect(screen.getByTestId('space-total-semantics')).toHaveTextContent(
      /total counts every item/i,
    );
    expect(screen.getByTestId('space-total-semantics')).toHaveTextContent(/retired/i);
  });
});

describe('KnowledgePage edit modal and version history (F-01)', () => {
  function mockApproved() {
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({
        id: 'k-live',
        name: 'Live Playbook',
        status: 'APPROVED',
        description: 'Original description',
        latestVersion: {
          id: 'v-1',
          version: '1',
          status: 'APPROVED',
          content: 'Original body',
          createdAt: '2026-12-01T09:00:00Z',
          approvedAt: '2026-12-01T10:00:00Z',
        },
      }),
    ]);
  }

  it('edits description and content through PUT updateKnowledgeContent', async () => {
    mockApproved();
    const user = userEvent.setup();
    ui();
    fireEvent.click(await screen.findByText('Live Playbook'));
    await user.click(await screen.findByRole('button', { name: /Edit/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Edit Knowledge' });
    const description = within(dialog).getByLabelText('Description');
    const content = within(dialog).getByLabelText('Content');
    expect(description).toHaveValue('Original description');
    expect(content).toHaveValue('Original body');

    fireEvent.change(description, { target: { value: 'Updated description' } });
    fireEvent.change(content, { target: { value: 'Updated body' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }));

    await waitFor(() =>
      expect(updateKnowledgeContent).toHaveBeenCalledWith('k-live', {
        description: 'Updated description',
        content: 'Updated body',
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Edit Knowledge' })).not.toBeInTheDocument(),
    );
  });

  it('cancels the edit dialog without calling updateKnowledgeContent', async () => {
    mockApproved();
    ui();
    fireEvent.click(await screen.findByText('Live Playbook'));
    fireEvent.click(await screen.findByRole('button', { name: /Edit/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Edit Knowledge' })).not.toBeInTheDocument();
    expect(updateKnowledgeContent).not.toHaveBeenCalled();
  });

  it('loads and renders version history from GET /versions', async () => {
    mockApproved();
    vi.mocked(getKnowledgeVersions).mockResolvedValue([
      {
        id: 'v-2',
        knowledgeItemId: 'k-live',
        version: '1.1',
        status: 'PENDING',
        content: 'Newest body',
        createdAt: '2026-12-02T09:00:00Z',
        approvedAt: null,
      },
      {
        id: 'v-1',
        knowledgeItemId: 'k-live',
        version: '1.0',
        status: 'APPROVED',
        content: 'First body',
        createdAt: '2026-12-01T09:00:00Z',
        approvedAt: '2026-12-01T10:00:00Z',
      },
    ]);
    ui();
    fireEvent.click(await screen.findByText('Live Playbook'));
    fireEvent.click(await screen.findByRole('button', { name: /Version History/ }));

    expect(await screen.findByTestId('knowledge-versions')).toBeInTheDocument();
    expect(getKnowledgeVersions).toHaveBeenCalledWith('k-live');
    expect(await screen.findByText('v1.1')).toBeInTheDocument();
    expect(screen.getByText('v1.0')).toBeInTheDocument();
    expect(screen.getByText('Newest body')).toBeInTheDocument();
    expect(screen.getByText('First body')).toBeInTheDocument();
  });

  it('renders a workflow YAML field in the edit dialog and sends yamlContent', async () => {
    vi.mocked(listKnowledge).mockResolvedValue([
      mkItem({
        id: 'k-flow',
        name: 'Flow Playbook',
        status: 'APPROVED',
        type: 'WORKFLOW',
        description: 'Flow desc',
      }),
    ]);
    vi.mocked(getKnowledgeYaml).mockResolvedValue('steps:\n  - name: first');
    ui();
    fireEvent.click(await screen.findByText('Flow Playbook'));
    fireEvent.click(await screen.findByRole('button', { name: /Edit/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Edit Knowledge' });
    const yaml = await within(dialog).findByLabelText('YAML content');
    await waitFor(() => expect(yaml).toHaveValue('steps:\n  - name: first'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }));

    await waitFor(() =>
      expect(updateKnowledgeContent).toHaveBeenCalledWith('k-flow', {
        description: 'Flow desc',
        yamlContent: 'steps:\n  - name: first',
      }),
    );
  });
});
