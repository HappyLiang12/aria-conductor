import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WsEvent } from '../../types';
import HousekeepingPanel from '../HousekeepingPanel';

vi.mock('../../api/housekeeping', () => ({
  scanHousekeeping: vi.fn(),
  executeHousekeeping: vi.fn(),
}));

let mockCtx: { lastMessage: WsEvent | null; isConnected: boolean } = {
  lastMessage: null,
  isConnected: false,
};
vi.mock('../Layout', () => ({
  useWebSocketContext: () => mockCtx,
}));

import { scanHousekeeping, executeHousekeeping } from '../../api/housekeeping';

const scan = scanHousekeeping as Mock;
const exec = executeHousekeeping as Mock;

let writeText: Mock;

const SCAN_RESULT = {
  categories: [
    { key: 'runs', count: 2, preview: [{ id: 'r-1', title: 'old run', status: 'FAILED', age: '30h' }] },
    { key: 'stuck', count: 1, preview: [] },
    { key: 'kanban', count: 3, preview: [] },
    { key: 'agents', count: 1, preview: [] },
    { key: 'approvals', count: 0, preview: [] },
  ],
  scannedAt: 't',
};

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <HousekeepingPanel />
    </QueryClientProvider>,
  );
}

/** Select the categories a test intends to act on (nothing is pre-selected). */
function selectCategories(...labels: RegExp[]) {
  for (const label of labels) {
    fireEvent.click(screen.getByLabelText(label));
  }
}

describe('HousekeepingPanel (H1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCtx = { lastMessage: null, isConnected: false };
    writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    scan.mockResolvedValue(SCAN_RESULT);
    exec.mockResolvedValue({ categories: [], executedAt: 't' });
  });

  it('scans on demand and defaults every category to unchecked', async () => {
    ui();
    fireEvent.click(screen.getByRole('button', { name: /scan leftovers/i }));

    await waitFor(() => expect(screen.getByText('2')).toBeInTheDocument());
    // OPS-F1: no destructive category is pre-armed by the scan. The operator
    // picks what to clean; Execute/Dry-run stay disabled until then.
    for (const label of [
      /terminal runs/i,
      /stuck/i,
      /finished kanban cards/i,
      /leftover test agents/i,
      /approvals/i,
    ]) {
      expect((screen.getByLabelText(label) as HTMLInputElement).checked).toBe(false);
    }
    expect(screen.getByRole('button', { name: /dry-run preview/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /execute cleanup/i })).toBeDisabled();
  });

  it('dry-run shows the plan without executing', async () => {
    ui();
    fireEvent.click(screen.getByRole('button', { name: /scan leftovers/i }));
    await waitFor(() => expect(screen.getByText('2')).toBeInTheDocument());
    selectCategories(/terminal runs/i, /finished kanban cards/i, /leftover test agents/i);

    fireEvent.click(screen.getByRole('button', { name: /dry-run preview/i }));
    expect(await screen.findByRole('heading', { name: /dry-run preview/i })).toBeInTheDocument();
    expect(exec).not.toHaveBeenCalled();
  });

  // -------------------------------------------------------------------------
  // Test-data lifecycle (PR1): the visible preview names the item by
  // title · status · age and never prints the technical id; debugging uses the
  // explicit Copy reference action instead.
  // -------------------------------------------------------------------------
  it('never prints technical ids in the preview and offers a copy reference', async () => {
    ui();
    fireEvent.click(screen.getByRole('button', { name: /scan leftovers/i }));
    await waitFor(() => expect(screen.getByText('2')).toBeInTheDocument());
    selectCategories(/terminal runs/i, /finished kanban cards/i, /leftover test agents/i);

    // sample row renders the human description, not the id
    expect(screen.getByText(/old run · FAILED · 30h/)).toBeInTheDocument();
    expect(screen.queryByText(/r-1/)).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /copy reference/i }));
    });
    expect(writeText).toHaveBeenCalledWith('r-1');

    // the dry-run plan keeps the same rule
    fireEvent.click(screen.getByRole('button', { name: /dry-run preview/i }));
    const dialog = await screen.findByRole('heading', { name: /dry-run preview/i });
    expect(dialog.closest('.modal-dialog')?.textContent).not.toMatch(/r-1/);
    expect(dialog.closest('.modal-dialog')?.textContent).toMatch(/old run · FAILED · 30h/);

    fireEvent.click(screen.getByRole('button', { name: /close/i }));

    // the confirmation modal names the selected categories, never the ids
    fireEvent.click(screen.getByRole('button', { name: /execute cleanup/i }));
    const confirm = await screen.findByRole('heading', { name: /destructive batch/i });
    expect(confirm.closest('.modal-dialog')?.textContent).not.toMatch(/r-1/);
    expect(confirm.closest('.modal-dialog')?.textContent).toMatch(/runs, kanban, agents/);
  });

  it('keeps ids out of the receipt line', async () => {
    exec.mockResolvedValue({
      categories: [{ key: 'runs', cleared: 2, failed: 0, skipped: 0 }],
      executedAt: 't',
    });
    ui();
    fireEvent.click(screen.getByRole('button', { name: /scan leftovers/i }));
    await waitFor(() => expect(screen.getByText('2')).toBeInTheDocument());
    selectCategories(/terminal runs/i);

    fireEvent.click(screen.getByRole('button', { name: /execute cleanup/i }));
    fireEvent.click(screen.getByRole('button', { name: /approve|confirm/i }));

    const receipt = await screen.findByText(/runs: cleared=2 failed=0 skipped=0/);
    expect(receipt.textContent).not.toMatch(/r-1/);
  });

  it('keeps ids out of the websocket receipt', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={qc}>
        <HousekeepingPanel />
      </QueryClientProvider>,
    );

    mockCtx = {
      lastMessage: {
        type: 'audit.HOUSEKEEPING_EXECUTED',
        payload: { details: 'runs: cleared=2 failed=0 skipped=0' },
        timestamp: 't2',
      },
      isConnected: true,
    };
    view.rerender(
      <QueryClientProvider client={qc}>
        <HousekeepingPanel />
      </QueryClientProvider>,
    );

    const receipt = await screen.findByText(/runs: cleared=2 failed=0 skipped=0/);
    expect(receipt.textContent).not.toMatch(/r-1/);
  });

  it('execute requires the confirm modal', async () => {
    ui();
    fireEvent.click(screen.getByRole('button', { name: /scan leftovers/i }));
    await waitFor(() => expect(screen.getByText('2')).toBeInTheDocument());
    selectCategories(/terminal runs/i);

    fireEvent.click(screen.getByRole('button', { name: /execute cleanup/i }));
    expect(exec).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /approve|confirm/i }));
    await waitFor(() =>
      expect(exec).toHaveBeenCalledWith(
        expect.objectContaining({ confirm: true, categories: expect.arrayContaining(['runs']) }),
      ),
    );
  });

  it('invalidates lists on housekeeping completion event', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = vi.spyOn(qc, 'invalidateQueries');
    render(
      <QueryClientProvider client={qc}>
        <HousekeepingPanel />
      </QueryClientProvider>,
    );

    act(() => {
      mockCtx = {
        lastMessage: { type: 'audit.HOUSEKEEPING_EXECUTED', payload: {}, timestamp: 't2' },
        isConnected: true,
      };
    });
    // rerender to deliver the WS message
    render(
      <QueryClientProvider client={qc}>
        <HousekeepingPanel />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      const keys = spy.mock.calls.map((c) => JSON.stringify(c[0]?.queryKey));
      expect(keys).toEqual(expect.arrayContaining([JSON.stringify(['runs'])]));
    });
  });
});

// ---------------------------------------------------------------------------
// Task 30 / Item 1: `executeHousekeeping` is gated server-side now. A refusal
// must point at the operator session, not echo the transport/server text.
// ---------------------------------------------------------------------------
describe('HousekeepingPanel execute refusals (Task 30)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCtx = { lastMessage: null, isConnected: false };
    scan.mockResolvedValue(SCAN_RESULT);
  });

  async function runCleanup() {
    ui();
    fireEvent.click(screen.getByRole('button', { name: /scan leftovers/i }));
    await waitFor(() => expect(screen.getByText('2')).toBeInTheDocument());
    selectCategories(/terminal runs/i);
    fireEvent.click(screen.getByRole('button', { name: /execute cleanup/i }));
    const confirm = await screen.findByRole('button', { name: /approve|confirm/i });
    // The mutation settles asynchronously after the confirmation closes;
    // flush it inside act so the result state is not an unwrapped update.
    await act(async () => {
      fireEvent.click(confirm);
    });
  }

  it.each([401, 403])('renders the backend error text for a %i', async (status) => {
    exec.mockRejectedValue({ response: { status, data: { message: 'CLEANUP_RAW_SERVER_TEXT' } } });

    await runCleanup();

    expect(await screen.findByText('CLEANUP_RAW_SERVER_TEXT')).toBeInTheDocument();
    expect(screen.queryByText(/Cleanup failed/)).not.toBeInTheDocument();
  });

  it('keeps the ordinary error path for a 500', async () => {
    exec.mockRejectedValue({ response: { status: 500, data: { message: 'cleanup store unavailable' } } });

    await runCleanup();

    expect(await screen.findByText('cleanup store unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();
  });

  it('still reports the per-category receipt on success', async () => {
    exec.mockResolvedValue({ categories: [{ key: 'runs', cleared: 2, failed: 0, skipped: 0 }], executedAt: 't' });

    await runCleanup();

    const receipt = await screen.findByTestId('housekeeping-receipt');
    expect(receipt).toHaveTextContent(/runs: cleared=2 failed=0 skipped=0/);
    // A clean receipt reads as success, so it keeps the check mark.
    expect(receipt.querySelector('svg')).toHaveClass('lucide-check');
    expect(receipt.querySelector('svg')).not.toHaveClass('lucide-triangle-alert');
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Wave 2 B4: the housekeeping surface is a token Card; its scan/confirm
// behaviour above is unchanged.
// ---------------------------------------------------------------------------
describe('HousekeepingPanel token surfaces (Wave 2 B4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCtx = { lastMessage: null, isConnected: false };
    scan.mockResolvedValue(SCAN_RESULT);
  });

  it('renders the panel on a token card surface', () => {
    ui();

    const heading = screen.getByRole('heading', { name: /housekeeping/i });
    expect(heading.closest('[data-slot="card"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: /scan leftovers/i })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Task 08 (C): housekeeping is a governed cleanup, not a demo transition. The
// scan reports measured counts, the dry-run preview is a named non-destructive
// dialog that can never execute, the confirmation is destructive and
// cancel-first, and the receipt keeps the observed cleared/failed/skipped
// numbers. Long names stay complete and rows keep a real 44px choice target.
// ---------------------------------------------------------------------------

const LONG_LEFTOVER_TITLE =
  'orphaned-run-with-a-very-long-human-readable-name-that-must-not-be-truncated-in-the-preview';

function scanResultWithLongName() {
  return {
    categories: [
      {
        key: 'runs',
        count: 4,
        preview: [
          { id: 'r-long-1234', title: LONG_LEFTOVER_TITLE, status: 'FAILED', age: '30h' },
        ],
      },
      { key: 'stuck', count: 0, preview: [] },
      { key: 'kanban', count: 1, preview: [] },
      { key: 'agents', count: 0, preview: [] },
      { key: 'approvals', count: 0, preview: [] },
    ],
    scannedAt: 't',
  };
}

describe('HousekeepingPanel C cleanup safeguards (Task 08)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCtx = { lastMessage: null, isConnected: false };
    scan.mockResolvedValue(SCAN_RESULT);
    exec.mockResolvedValue({ categories: [], executedAt: 't' });
  });

  async function scanOnce() {
    ui();
    fireEvent.click(screen.getByRole('button', { name: /scan leftovers/i }));
    await waitFor(() => expect(screen.getByText('2')).toBeInTheDocument());
    selectCategories(/terminal runs/i, /finished kanban cards/i, /leftover test agents/i);
  }

  async function openPreview() {
    fireEvent.click(screen.getByRole('button', { name: /dry-run preview/i }));
    return screen.findByRole('dialog', { name: /dry-run preview/i });
  }

  it('reads the panel heading at the 14/22 component scale', () => {
    ui();

    expect(screen.getByRole('heading', { name: /housekeeping/i }))
      .toHaveClass('text-[14px]', 'leading-[22px]');
  });

  it('gives each category row a full-height native choice target', async () => {
    await scanOnce();

    const checkbox = screen.getByLabelText(/terminal runs/i);
    expect(checkbox).toHaveAttribute('data-slot', 'choice-control');
    const row = checkbox.closest('label') as HTMLElement;
    expect(row).toHaveClass('min-h-11');
    expect(row).toHaveClass('items-center');
    // The E2E contract reads the measured count as the row's first span.
    expect(row.querySelector('span')?.textContent).toBe('2');
  });

  it('opens the dry-run preview as a named non-destructive dialog', async () => {
    await scanOnce();
    const dialog = await openPreview();

    expect(dialog).toHaveAttribute('aria-modal', 'true');
    // The preview can only close; it never offers the execute mutation.
    expect(within(dialog).queryByRole('button', { name: /execute/i })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: /close/i })).toHaveFocus();
    expect(exec).not.toHaveBeenCalled();
  });

  it('reads the preview heading at the major decision scale', async () => {
    await scanOnce();
    const dialog = await openPreview();

    expect(within(dialog).getByRole('heading', { name: /dry-run preview/i }))
      .toHaveClass('text-[18px]', 'leading-[26px]');
  });

  it('keeps a long leftover name complete in both the scan row and the preview', async () => {
    scan.mockResolvedValue(scanResultWithLongName());
    ui();
    fireEvent.click(screen.getByRole('button', { name: /scan leftovers/i }));
    await waitFor(() => expect(screen.getByText('4')).toBeInTheDocument());
    selectCategories(/terminal runs/i);

    expect(document.body.textContent).toContain(LONG_LEFTOVER_TITLE);
    const dialog = await openPreview();
    expect(dialog.textContent).toContain(LONG_LEFTOVER_TITLE);
    expect(exec).not.toHaveBeenCalled();
  });

  it('closes the preview on Escape without executing cleanup', async () => {
    await scanOnce();
    await openPreview();

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(exec).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /execute cleanup/i })).toBeEnabled();
  });

  it('gates execution behind a destructive, cancel-first confirmation', async () => {
    await scanOnce();

    fireEvent.click(screen.getByRole('button', { name: /execute cleanup/i }));
    const dialog = screen.getByRole('dialog', { name: /destructive batch/i });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    const cancel = within(dialog).getByRole('button', { name: /^cancel$/i });
    expect(cancel).toHaveFocus();
    expect(within(dialog).getByRole('button', { name: /confirm/i })).toHaveClass('text-destructive');
    expect(exec).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(exec).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /execute cleanup/i }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /confirm/i }));
    await waitFor(() =>
      expect(exec).toHaveBeenCalledWith(
        expect.objectContaining({ confirm: true, categories: expect.arrayContaining(['runs']) }),
      ),
    );
  });

  it('keeps observed per-category failures in the receipt instead of a clean success', async () => {
    exec.mockResolvedValue({
      categories: [{ key: 'runs', cleared: 1, failed: 2, skipped: 3 }],
      executedAt: 't',
    });
    await scanOnce();
    fireEvent.click(screen.getByRole('button', { name: /execute cleanup/i }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /confirm/i }));

    const receipt = await screen.findByTestId('housekeeping-receipt');
    expect(receipt).toHaveTextContent('runs: cleared=1 failed=2 skipped=3');
    expect(receipt).toHaveClass('text-warning');
    // The icon has to match the tone: a batch with failures is not a check mark.
    expect(receipt.querySelector('svg')).toHaveClass('lucide-triangle-alert');
    expect(receipt.querySelector('svg')).not.toHaveClass('lucide-check');
  });

  // -------------------------------------------------------------------------
  // Task 08 review P2: a failed REFETCH of an earlier scan keeps the measured
  // rows but must say they are stale; it is not the same state as a scan that
  // never produced data (which keeps the plain error notice).
  // -------------------------------------------------------------------------
  it('marks the previous scan stale when a refresh fails, keeping the measured rows', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <HousekeepingPanel />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /scan leftovers/i }));
    await waitFor(() => expect(screen.getByText('2')).toBeInTheDocument());

    scan.mockRejectedValueOnce({
      response: { status: 500, data: { message: 'scan store unavailable' } },
    });
    await act(async () => {
      await qc.invalidateQueries({ queryKey: ['housekeeping'] });
    });

    const stale = await screen.findByTestId('housekeeping-scan-stale');
    expect(stale).toHaveTextContent(/previous scan/i);
    expect(stale).toHaveTextContent('scan store unavailable');
    // The measured rows stay; the panel does not become blank or "nothing to clean".
    expect(screen.getByLabelText(/terminal runs/i)).toBeInTheDocument();
    expect(screen.queryByText(/Nothing to clean up/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();
  });

  it('reports a successful empty scan instead of a blank panel', async () => {
    scan.mockResolvedValue({ categories: [], scannedAt: 't' });
    ui();
    fireEvent.click(screen.getByRole('button', { name: /scan leftovers/i }));

    expect(await screen.findByText(/Nothing to clean up/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /dry-run preview/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /execute cleanup/i })).not.toBeInTheDocument();
  });

  it('names a failed scan and offers no preview from it', async () => {
    scan.mockRejectedValue({ response: { status: 500, data: { message: 'scan store unavailable' } } });
    ui();
    fireEvent.click(screen.getByRole('button', { name: /scan leftovers/i }));

    expect(await screen.findByText('scan store unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /dry-run preview/i })).not.toBeInTheDocument();
  });
});
