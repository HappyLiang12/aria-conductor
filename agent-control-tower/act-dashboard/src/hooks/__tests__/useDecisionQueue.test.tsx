import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { listApprovals } from '../../api/approvals';
import { getSummary } from '../../api/dashboard';
import { listKanbanItems } from '../../api/kanban';
import { useDecisionQueue } from '../useDecisionQueue';

vi.mock('../../api/approvals', () => ({ listApprovals: vi.fn() }));
vi.mock('../../api/dashboard', () => ({ getSummary: vi.fn() }));
vi.mock('../../api/kanban', () => ({ listKanbanItems: vi.fn() }));
vi.mock('../../components/NativePermissionAsk', () => ({ nativePermissionOf: () => null }));

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

/** The backend summary is the one authority for the two counts the queue shows. */
const summary = (over: Record<string, unknown> = {}) => ({
  activeAgents: 0,
  healthyAgents: 0,
  degradedAgents: 0,
  runningRuns: 0,
  pendingDecisions: 0,
  pendingReviews: 0,
  totalTokensBurned: 0,
  runsWithoutUsage: 0,
  runsWithoutUsageToday: 0,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSummary).mockResolvedValue(summary() as never);
  vi.mocked(listKanbanItems).mockResolvedValue([] as never);
});

const approval = (over: Record<string, unknown> = {}) => ({
  id: 'ap-1',
  runId: 'run-abcdef12',
  status: 'PENDING',
  askType: 'APPROVAL',
  approvalType: 'TOOL_CALL',
  source: 'LEGACY_GATE',
  content: 'Check output',
  reason: 'Check output',
  requestedAt: '2026-10-27T10:00:00Z',
  riskTier: null,
  toolName: null,
  expiresAt: null,
  ...over,
});

describe('useDecisionQueue', () => {
  it('uses the approval id as row identity and joins the card title', async () => {
    vi.mocked(getSummary).mockResolvedValue(summary({ pendingDecisions: 1 }) as never);
    vi.mocked(listApprovals).mockResolvedValue([approval()] as never);
    vi.mocked(listKanbanItems).mockResolvedValue([
      { id: 'k-1', title: 'Fix pickup retry', status: 'REVIEW', linkedRunId: 'run-abcdef12', pendingAskCount: 2, lastError: null },
    ] as never);

    const { result } = renderHook(() => useDecisionQueue({ locked: false }), { wrapper });
    await waitFor(() => expect(result.current.phase).toBe('success'));
    expect(result.current.rows).toHaveLength(1);
    expect(result.current.rows[0]).toMatchObject({ id: 'ap-1', taskId: 'k-1', title: 'Fix pickup retry', state: 'REVIEW' });
    expect(result.current.count).toBe(1);
  });

  it('prefers kanbanItemId over the run-derived card', async () => {
    vi.mocked(listApprovals).mockResolvedValue([
      approval({ kanbanItemId: 'k-direct', runId: 'run-abcdef12' }),
    ] as never);
    vi.mocked(listKanbanItems).mockResolvedValue([
      { id: 'k-direct', title: 'Direct card', status: 'TODO', linkedRunId: null, pendingAskCount: 0 },
      { id: 'k-run', title: 'Run card', status: 'REVIEW', linkedRunId: 'run-abcdef12', pendingAskCount: 1 },
    ] as never);

    const { result } = renderHook(() => useDecisionQueue({ locked: false }), { wrapper });
    await waitFor(() => expect(result.current.phase).toBe('success'));
    expect(result.current.rows[0]).toMatchObject({ taskId: 'k-direct', title: 'Direct card' });
  });

  it('keeps an unlinked approval actionable with a null task id', async () => {
    vi.mocked(getSummary).mockResolvedValue(summary({ pendingDecisions: 1 }) as never);
    vi.mocked(listApprovals).mockResolvedValue([
      approval({ id: 'ap-unlinked', runId: 'run-ffffffff', kanbanItemId: null, source: 'CLARIFICATION' }),
    ] as never);
    vi.mocked(listKanbanItems).mockResolvedValue([] as never);

    const { result } = renderHook(() => useDecisionQueue({ locked: false }), { wrapper });
    await waitFor(() => expect(result.current.phase).toBe('success'));
    expect(result.current.rows[0]).toMatchObject({
      id: 'ap-unlinked',
      taskId: null,
      title: 'Untitled decision',
      state: 'UNKNOWN',
    });
    // The row still correlates internally, but no run id reaches visible copy.
    expect(result.current.rows[0].title).not.toContain('run-ffff');
    expect(result.current.rows[0].title).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i);
    expect(result.current.count).toBe(1);
  });

  it('reports partial data and a null count when the board join fails', async () => {
    vi.mocked(listApprovals).mockResolvedValue([
      approval(),
      approval({ id: 'a-review', askType: 'REVIEW_REQUEST' }),
    ] as never);
    vi.mocked(listKanbanItems).mockRejectedValue(new Error('board unavailable'));

    const { result } = renderHook(() => useDecisionQueue({ locked: false }), { wrapper });
    await waitFor(() => expect(result.current.partial).toBe(true));
    expect(result.current.rows).toHaveLength(1);
    expect(result.current.rows[0].taskId).toBeNull();
    expect(result.current.count).toBeNull();
    // A partial load cannot render a fresh review count either.
    expect(result.current.reviewCount).toBeNull();
  });

  it('reports a null count when the summary is unavailable even if every row loaded', async () => {
    // Rows alone are not the authority: a summary failure withholds the number
    // instead of quietly deriving it from the list.
    vi.mocked(getSummary).mockRejectedValue(new Error('summary unavailable'));
    vi.mocked(listApprovals).mockResolvedValue([approval()] as never);

    const { result } = renderHook(() => useDecisionQueue({ locked: false }), { wrapper });
    await waitFor(() => expect(result.current.phase).toBe('success'));
    expect(result.current.rows).toHaveLength(1);
    expect(result.current.count).toBeNull();
    expect(result.current.reviewCount).toBeNull();
  });

  // T51: the same sparse payload that blanked the Review Queue reaches this
  // queue's row title. It must stay a row with an unknown run, never throw.
  it('keeps a row with an unknown run when the approval carries no runId', async () => {
    vi.mocked(listApprovals).mockResolvedValue([approval({ runId: undefined })] as never);
    vi.mocked(listKanbanItems).mockResolvedValue([] as never);

    const { result } = renderHook(() => useDecisionQueue({ locked: false }), { wrapper });
    await waitFor(() => expect(result.current.phase).toBe('success'));
    expect(result.current.rows).toHaveLength(1);
    expect(result.current.rows[0].title).toBe('Untitled decision');
    expect(result.current.rows[0].title).not.toContain('unknown');
    expect(result.current.rows[0].title).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}/i);
  });

  it('reports an error phase when the approvals source fails but the board succeeds', async () => {
    // Approvals own the row identity: a successful board cannot turn a failed
    // approvals fetch into an all-clear or a partial view with zero rows.
    vi.mocked(listApprovals).mockRejectedValue(new Error('approvals unavailable'));
    vi.mocked(listKanbanItems).mockResolvedValue([] as never);

    const { result } = renderHook(() => useDecisionQueue({ locked: false }), { wrapper });
    await waitFor(() => expect(result.current.phase).toBe('error'));
    expect(result.current.count).toBeNull();
    expect(result.current.reviewCount).toBeNull();
    expect(result.current.rows).toHaveLength(0);
  });

  it('consumes the backend decision count instead of deriving it from the rows', async () => {
    // The 0-vs-12 regression: the backend says 12 open decisions while this
    // filtered list shows two rows. The queue must report 12, never 2 or 0; the
    // legacy post-run review is the separate board count.
    vi.mocked(getSummary).mockResolvedValue(
      summary({ pendingDecisions: 12, pendingReviews: 1 }) as never,
    );
    vi.mocked(listApprovals).mockResolvedValue([
      approval({ id: 'a-perm', source: 'ACP_PERMISSION', riskTier: 'DESTRUCTIVE', toolName: 'Bash' }),
      approval({ id: 'a-clar', source: 'CLARIFICATION', askType: 'QUESTION' }),
      approval({ id: 'a-review', askType: 'REVIEW_REQUEST' }),
    ] as never);

    const { result } = renderHook(() => useDecisionQueue({ locked: false }), { wrapper });
    await waitFor(() => expect(result.current.phase).toBe('success'));
    expect(result.current.rows.map((r) => r.id)).toEqual(['a-perm', 'a-clar']);
    expect(result.current.count).toBe(12);
    expect(result.current.reviewCount).toBe(1);
  });

  it('sorts dangerous asks before pushes, local writes and reads, then by age', async () => {
    vi.mocked(listApprovals).mockResolvedValue([
      approval({ id: 'a-read', riskTier: 'READ', requestedAt: '2026-10-27T08:00:00Z' }),
      approval({ id: 'a-local', riskTier: 'WRITE_LOCAL', toolName: 'write_file', requestedAt: '2026-10-27T07:00:00Z' }),
      approval({ id: 'a-push', riskTier: 'PUSH', toolName: 'Edit', requestedAt: '2026-10-27T09:00:00Z' }),
      approval({ id: 'a-danger', riskTier: 'DESTRUCTIVE', toolName: 'Bash', requestedAt: '2026-10-27T10:00:00Z' }),
    ] as never);
    vi.mocked(listKanbanItems).mockResolvedValue([] as never);

    const { result } = renderHook(() => useDecisionQueue({ locked: false }), { wrapper });
    await waitFor(() => expect(result.current.phase).toBe('success'));
    expect(result.current.rows.map((r) => r.id)).toEqual(['a-danger', 'a-push', 'a-local', 'a-read']);
    expect(result.current.rows[0]).toMatchObject({ riskTier: 'DESTRUCTIVE', toolName: 'Bash' });
  });

  it('summarizes a long markdown reason to one short line', async () => {
    vi.mocked(listApprovals).mockResolvedValue([
      approval({
        approvalType: 'SPEC_REVIEW',
        reason: null,
        content: '# Spec\n\n' + 'x'.repeat(400),
      }),
    ] as never);
    vi.mocked(listKanbanItems).mockResolvedValue([] as never);

    const { result } = renderHook(() => useDecisionQueue({ locked: false }), { wrapper });
    await waitFor(() => expect(result.current.phase).toBe('success'));
    expect(result.current.rows[0].reason).not.toContain('\n');
    expect(result.current.rows[0].reason.length).toBeLessThanOrEqual(160);
  });

  it('falls back to a decision prompt when the content summarizes to nothing', async () => {
    vi.mocked(listApprovals).mockResolvedValue([
      approval({ reason: null, content: '```\n\n```' }),
    ] as never);
    vi.mocked(listKanbanItems).mockResolvedValue([] as never);

    const { result } = renderHook(() => useDecisionQueue({ locked: false }), { wrapper });
    await waitFor(() => expect(result.current.phase).toBe('success'));
    expect(result.current.rows[0].reason).toBe('Decision requested');
  });

  it('marks a clarification as holding a run slot', async () => {
    vi.mocked(listApprovals).mockResolvedValue([
      approval({ id: 'a-clar', source: 'CLARIFICATION', askType: 'QUESTION' }),
      approval({ id: 'a-perm', source: 'ACP_PERMISSION' }),
    ] as never);
    vi.mocked(listKanbanItems).mockResolvedValue([] as never);

    const { result } = renderHook(() => useDecisionQueue({ locked: false }), { wrapper });
    await waitFor(() => expect(result.current.phase).toBe('success'));
    expect(result.current.rows.find((r) => r.id === 'a-clar')?.blocksRunSlot).toBe(true);
    expect(result.current.rows.find((r) => r.id === 'a-perm')?.blocksRunSlot).toBe(false);
  });

  // W3-B: a workflow gate has no Kanban card, so its own context markdown and
  // artifacts must ride on the row for the card to title and render it.
  it('carries a workflow gate context markdown and artifacts into the row', async () => {
    vi.mocked(getSummary).mockResolvedValue(summary({ pendingDecisions: 1 }) as never);
    vi.mocked(listApprovals).mockResolvedValue([
      approval({
        toolName: 'workflow:sales-brief:review-gate',
        content: '# Sales brief\n\nApprove it.',
        contextMarkdown: '# Sales brief\n\nApprove it.',
        artifactIdsJson: '["art-1"]',
      }),
    ] as never);
    vi.mocked(listKanbanItems).mockResolvedValue([] as never);

    const { result } = renderHook(() => useDecisionQueue({ locked: false }), { wrapper });
    await waitFor(() => expect(result.current.phase).toBe('success'));
    expect(result.current.rows[0]).toMatchObject({
      taskId: null,
      contextMarkdown: '# Sales brief\n\nApprove it.',
      artifactIdsJson: '["art-1"]',
    });
  });

  it('carries the structured gate context into the row', async () => {
    vi.mocked(getSummary).mockResolvedValue(summary({ pendingDecisions: 1 }) as never);
    const gateContext = {
      title: 'Merge Draft PR',
      riskTier: 'PUSH',
      summaryMarkdown: 'Ready to merge',
      approveLabel: 'Approve & merge',
      rejectLabel: 'Request changes',
    };
    vi.mocked(listApprovals).mockResolvedValue([
      approval({
        toolName: 'workflow:sdd-homelab-uat:merge_gate',
        contextMarkdown: 'Legacy context',
        gateContext,
      }),
    ] as never);
    vi.mocked(listKanbanItems).mockResolvedValue([] as never);

    const { result } = renderHook(() => useDecisionQueue({ locked: false }), { wrapper });
    await waitFor(() => expect(result.current.phase).toBe('success'));
    expect(result.current.rows[0].gateContext).toEqual(gateContext);
  });
});
