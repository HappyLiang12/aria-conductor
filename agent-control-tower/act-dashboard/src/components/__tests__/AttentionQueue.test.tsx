import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AttentionQueue } from '../AttentionQueue';
import type { AttentionRow } from '../../hooks/useAttentionQueue';
import { groupAttention } from '../../utils/errorSignature';

const pickup: AttentionRow = {
  id: 'pickup-k-1', kind: 'pickup', title: 'Fix pickup retry', label: 'Fix pickup retry',
  reason: 'port busy', at: '2026-10-27T09:01:00Z', taskId: 'k-1', cardStatus: 'TODO',
};
const run: AttentionRow = {
  id: 'run-run-1', kind: 'run', title: 'Ship the export', label: 'Ship the export', reason: 'boom',
  at: '2026-10-27T09:01:00Z', taskId: 'k-2', runId: 'run-1', cardStatus: 'REVIEW',
};
const provider: AttentionRow = {
  id: 'provider-p-2', kind: 'provider', title: 'Broken core', label: 'Broken core',
  reason: 'Provider health check reported unhealthy', at: null,
};

/** Frozen "now" so the seeded rows are fresh, not stale history. */
const NOW = Date.parse('2026-10-27T12:00:00Z');

function renderQueue(over: Partial<React.ComponentProps<typeof AttentionQueue>> = {}) {
  const rows = over.rows ?? [pickup, run, provider];
  const groups = over.groups ?? groupAttention(rows, NOW);
  return render(
    <AttentionQueue
      rows={rows}
      groups={groups}
      phase="success"
      partial={false}
      count={over.count ?? groups.length}
      retry={vi.fn()}
      onOpenTask={vi.fn()}
      onRetryPickup={vi.fn()}
      onOpenConfigure={vi.fn()}
      collapsed={false}
      {...over}
    />,
  );
}

/** Root causes start collapsed; per-row facts live behind their Show control. */
async function expandAll() {
  for (const button of screen.getAllByRole('button', { name: /^Show / })) {
    await userEvent.click(button);
  }
}

describe('AttentionQueue', () => {
  it('heads the queue as a major recovery group on the shared C type scale', () => {
    renderQueue();
    const heading = screen.getByRole('heading', { level: 2, name: /needs attention/i });
    expect(heading).toHaveClass('text-[18px]', 'leading-[26px]');
  });

  it('marks only the row whose remedy is in flight as busy', async () => {
    renderQueue({ busyId: pickup.id });
    await expandAll();

    expect(screen.getByTestId(`attention-row-${pickup.id}`)).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByTestId(`attention-row-${run.id}`)).not.toHaveAttribute('aria-busy');
  });

  it('wraps a long recovery reason inside the row', async () => {
    const long = 'provider-health-check-failed-because-the-runtime-socket-'.repeat(4);
    renderQueue({ rows: [{ ...pickup, reason: long }], count: 1 });
    await expandAll();

    expect(screen.getByText(long)).toHaveClass('break-words');
    expect(screen.getByTestId(`attention-row-${pickup.id}`)).toHaveClass('min-w-0');
  });

  it('shows one issue row per root cause, not one row per symptom', () => {
    const repeated = Array.from({ length: 34 }, (_, i) => ({
      ...run,
      id: `run-${i}`,
      at: `2026-10-27T09:${String(i % 60).padStart(2, '0')}:00Z`,
    }));
    renderQueue({ rows: repeated, groups: groupAttention(repeated, NOW), count: 1 });

    expect(screen.getAllByTestId('attention-issue')).toHaveLength(1);
    expect(screen.getByText('34 runs')).toBeInTheDocument();
    expect(screen.queryByText(/[0-9a-f]{8}-[0-9a-f-]{27,}/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/run-[0-9]/)).not.toBeInTheDocument();
  });

  it('keeps a distinct root cause as its own issue', () => {
    const rows = [run, { ...run, id: 'run-2', reason: 'model gpt-9 not found' }];
    renderQueue({ rows, groups: groupAttention(rows, NOW), count: 2 });

    expect(screen.getAllByTestId('attention-issue')).toHaveLength(2);
    expect(screen.getByText('Model not found')).toBeInTheDocument();
  });

  it('exposes one real action per row without a batch action, after expansion', async () => {
    const onOpenTask = vi.fn();
    const onRetryPickup = vi.fn();
    const onOpenConfigure = vi.fn();
    renderQueue({ onOpenTask, onRetryPickup, onOpenConfigure });

    expect(screen.getByText('port busy')).toBeInTheDocument();
    expect(screen.getByText('boom')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry all/i })).not.toBeInTheDocument();
    // Collapsed groups hold no decisions, only the expand affordance.
    expect(screen.queryByRole('button', { name: 'Retry pickup (starts 1 run)' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Show 1 task' }));
    expect(screen.getByTestId('attention-row-pickup-k-1')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry pickup (starts 1 run)' }));
    expect(onRetryPickup).toHaveBeenCalledWith(pickup);

    await userEvent.click(screen.getByRole('button', { name: 'Show 1 provider' }));
    await userEvent.click(screen.getByRole('button', { name: 'Open Configure' }));
    expect(onOpenConfigure).toHaveBeenCalledTimes(1);
  });

  it('never claims nothing needs attention while loading or unavailable', () => {
    const { rerender } = renderQueue({ rows: [], groups: [], phase: 'loading', count: null });
    expect(screen.queryByText(/nothing needs attention/i)).not.toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
    rerender(
      <AttentionQueue
        rows={[]} groups={[]} phase="error" partial={false} count={null}
        retry={vi.fn()} onOpenTask={vi.fn()} onRetryPickup={vi.fn()} onOpenConfigure={vi.fn()}
        collapsed={false}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/unavailable/i);
  });

  it('shows the stale notice, never the all-clear, when a source failed', () => {
    renderQueue({ rows: [], groups: [], phase: 'success', partial: true, count: null });
    expect(screen.getByText(/refresh failed/i)).toBeInTheDocument();
    expect(screen.queryByText(/nothing needs attention/i)).not.toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('renders a served action error on the matching row once expanded', async () => {
    renderQueue({ actionError: { id: pickup.id, presented: { text: 'Pickup was rejected' } } });
    await userEvent.click(screen.getByRole('button', { name: 'Show 1 task' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Pickup was rejected');
  });

  it('collapses to a one-line all-clear section', () => {
    renderQueue({ rows: [], groups: [], count: 0, collapsed: true });
    expect(screen.getByText(/nothing needs attention/i)).toBeInTheDocument();
    expect(screen.queryByTestId('state-notice-empty')).not.toBeInTheDocument();
  });

  it('folds issues older than a day under History', async () => {
    const old = { ...run, at: '2026-10-20T09:00:00Z' };
    renderQueue({ rows: [old], groups: groupAttention([old], NOW), count: 0 });

    expect(screen.queryAllByTestId('attention-issue')).toHaveLength(0);
    const history = screen.getByRole('button', { name: /show history \(1 older issue\)/i });
    expect(screen.getByText('No active issues')).toBeInTheDocument();
    await userEvent.click(history);
    expect(screen.getAllByTestId('attention-issue')).toHaveLength(1);
  });

  it('keeps a plain failure readable without a technical-details disclosure', async () => {
    renderQueue({ rows: [run], groups: groupAttention([run], NOW), count: 1 });
    await userEvent.click(screen.getByRole('button', { name: 'Show 1 run' }));

    expect(screen.getAllByText('boom').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('attention-technical-details')).not.toBeInTheDocument();
  });

  it.each([
    ['HTTP 502 Bad Gateway', /temporarily unavailable/i],
    ['Request timed out while waiting for model', /timed out/i],
    ['Unexpected token < in JSON at position 0', /unexpected response/i],
    ['Template term_abc123 could not be resolved', /referenced term could not be found/i],
  ])('turns %s into a plain-English summary', async (reason, pattern) => {
    const technical = { ...run, id: 'run-technical', reason };
    renderQueue({ rows: [technical], groups: groupAttention([technical], NOW), count: 1 });
    await userEvent.click(screen.getByRole('button', { name: 'Show 1 run' }));

    expect(screen.getAllByText(pattern).length).toBeGreaterThan(0);
  });

  it('humanizes a raw 401 APIError ahead of the generic JSON syntax fallback', async () => {
    const raw = '{"name":"APIError","data":{"message":"Invalid API key","statusCode":401';
    const technical = { ...run, id: 'run-api-error', reason: raw };
    renderQueue({ rows: [technical], groups: groupAttention([technical], NOW), count: 1 });
    await userEvent.click(screen.getByRole('button', { name: 'Show 1 run' }));

    const summaries = screen.getAllByText(/rejected the API key \(401\)/i);
    expect(summaries.length).toBeGreaterThan(0);
    expect(summaries[0].textContent).not.toContain('APIError');
    expect(screen.queryByText(/unexpected response/i)).not.toBeInTheDocument();
  });

  it('folds raw technical details behind a closed Technical details disclosure', async () => {
    const raw = 'HTTP 502 Bad Gateway: {"error":"upstream"}';
    const technical = { ...run, id: 'run-tech-details', reason: raw };
    const { container } = renderQueue({
      rows: [technical],
      groups: groupAttention([technical], NOW),
      count: 1,
    });
    await userEvent.click(screen.getByRole('button', { name: 'Show 1 run' }));

    const details = container.querySelector(
      '[data-testid="attention-technical-details"]',
    ) as HTMLDetailsElement;
    expect(details).not.toBeNull();
    expect(details.open).toBe(false);
    expect(within(details).getByText('Technical details')).toBeInTheDocument();
    expect(within(details).getByText(raw)).toHaveClass('break-words');
    expect(within(details).getByText(raw)).toHaveClass('wrap-anywhere');

    await userEvent.click(within(details).getByText('Technical details'));
    expect(details.open).toBe(true);
  });
});
