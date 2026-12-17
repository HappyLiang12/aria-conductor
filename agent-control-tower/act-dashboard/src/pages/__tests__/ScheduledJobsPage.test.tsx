import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ScheduledJobsPage } from '../ScheduledJobsPage';
import type { ScheduledJob } from '../../types';

vi.mock('../../api/ariaJobs', () => ({
  listJobs: vi.fn(),
  createJob: vi.fn(),
  updateJob: vi.fn(),
  deleteJob: vi.fn(),
  pauseJob: vi.fn(),
  resumeJob: vi.fn(),
}));

import { listJobs, deleteJob } from '../../api/ariaJobs';

const mockListJobs = listJobs as Mock;
const mockDeleteJob = deleteJob as Mock;

const JOB: ScheduledJob = {
  id: 'job-1',
  scheduleType: 'RECURRING',
  category: 'REMINDER',
  title: 'Daily summary',
  scheduleExpression: '0 9 * * *',
  notificationTitle: 'Daily brief ready',
  notificationBody: null,
  nextFireAt: '2026-09-13T09:00:00Z',
  lastFiredAt: null,
  status: 'ACTIVE',
  createdAt: '2026-09-01T09:00:00Z',
  updatedAt: '2026-09-01T09:00:00Z',
};

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ScheduledJobsPage />
    </QueryClientProvider>,
  );
}

async function clickDelete() {
  const del = await screen.findByRole('button', { name: /Delete/ });
  await userEvent.click(del);
}

describe('ScheduledJobsPage delete confirmation (Task 10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListJobs.mockResolvedValue([JOB]);
    mockDeleteJob.mockResolvedValue(undefined);
  });

  it('deletes only after the operator confirms in the shared dialog', async () => {
    ui();
    await clickDelete();

    // Nothing may be deleted from the first click — the dialog only opens.
    expect(mockDeleteJob).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: /Delete/ })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mockDeleteJob).not.toHaveBeenCalled();

    await clickDelete();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(mockDeleteJob).toHaveBeenCalledTimes(1));
    // `deleteJob` is passed straight to useMutation, so it also receives the
    // mutation context as its second argument.
    expect(mockDeleteJob.mock.calls[0][0]).toBe('job-1');
    // Completion clears the pending state.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('backdrop click dismisses the dialog without deleting', async () => {
    ui();
    await clickDelete();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    fireEvent.click(document.querySelector('.modal-overlay') as HTMLElement);

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mockDeleteJob).not.toHaveBeenCalled();
  });

  it('clears the pending state and reports a deletion failure through the page toast', async () => {
    mockDeleteJob.mockRejectedValue({
      response: { data: { message: 'Job is referenced by a running workflow.' } },
    });
    ui();
    await clickDelete();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Job is referenced by a running workflow.',
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mockDeleteJob).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Wave 2 C5: each job renders on the shadcn token card surface. The hooks the
// E2E spec pins (`.job-card`, `.job-card-title`, `.pill`) and the schedule copy
// stay exactly where they were. UX-02 moves the page title to the route's h1
// (the coordinator updates the E2E `.page-header h2` selectors to match).
// ---------------------------------------------------------------------------
describe('ScheduledJobsPage token surfaces (Wave 2 C5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListJobs.mockResolvedValue([JOB]);
  });

  it('renders each job on a token card surface', async () => {
    ui();

    const title = await screen.findByText('Daily summary');
    const card = title.closest('[data-slot="card"]');
    expect(card).not.toBeNull();
    expect(card!.classList.contains('job-card')).toBe(true);
    expect(card).toHaveTextContent('0 9 * * *');
    expect(card).toHaveTextContent('Next:');
    expect(card).toHaveTextContent('Last:');
    expect(card!.querySelector('.pill')).toHaveTextContent('ACTIVE');
    // UX-02: the page title is the route's level-one heading.
    const heading = screen.getByRole('heading', { level: 1, name: /Scheduled Jobs/ });
    expect(heading).toBeInTheDocument();
  });

  it('opens the create form with accessible modal semantics', async () => {
    ui();

    await userEvent.click(screen.getByRole('button', { name: '+ New Job' }));

    const dialog = screen.getByRole('dialog', { name: 'New Job' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog.querySelector('h3')).toHaveTextContent('New Job');
    expect(dialog.querySelector('input[data-slot="input"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Close job form' })).toBeInTheDocument();
  });

  it('exposes the create form as an accessible named dialog', async () => {
    ui();
    await userEvent.click(screen.getByRole('button', { name: /New Job/ }));
    // String `name` already matches exactly; `exact` is not part of ByRoleOptions.
    expect(screen.getByRole('dialog', { name: 'New Job' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Title' })).toBeInTheDocument();
  });
});

// JOB-F5: the preview parser must accept the same day-of-week grammar Spring
// does (7 is Sunday), so an expression the backend accepts is never previewed
// as invalid.
describe('ScheduledJobsPage cron preview (JOB-F5)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListJobs.mockResolvedValue([]);
  });

  async function previewFor(expression: string) {
    ui();
    await userEvent.click(await screen.findByRole('button', { name: '+ New Job' }));
    fireEvent.change(screen.getByLabelText('Schedule Expression'), {
      target: { value: expression },
    });
    return document.querySelectorAll('.cron-preview-item');
  }

  it('previews day-of-week 7 as Sunday instead of reporting it invalid', async () => {
    const items = await previewFor('0 9 * * 7');

    expect(screen.queryByText('Invalid expression')).not.toBeInTheDocument();
    expect(screen.queryByText(/Enter a valid 5-field cron/)).not.toBeInTheDocument();
    expect(items).toHaveLength(3);
  });

  // Spring cron accepts named weekday aliases; the E2E creates a job with
  // `0 9 * * MON-FRI`, so the preview must accept the same grammar instead of
  // blocking Create on an expression the backend schedules.
  it('previews a named day-of-week range (MON-FRI) and keeps Create enabled', async () => {
    const items = await previewFor('0 9 * * MON-FRI');

    expect(screen.queryByText('Invalid expression')).not.toBeInTheDocument();
    expect(screen.queryByText(/Enter a valid 5-field cron/)).not.toBeInTheDocument();
    expect(items).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Create' })).not.toBeDisabled();
  });

  it('previews case-insensitive month names and lists', async () => {
    const items = await previewFor('0 9 1 jan,jun,sep *');

    expect(screen.queryByText('Invalid expression')).not.toBeInTheDocument();
    expect(screen.queryByText(/Enter a valid 5-field cron/)).not.toBeInTheDocument();
    expect(items).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Create' })).not.toBeDisabled();
  });

  it('still rejects a day-of-week value Spring does not accept (8)', async () => {
    await previewFor('0 9 * * 8');

    expect(screen.getByText('Invalid expression')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
  });

  // Spring accepts 6-field cron with a leading seconds column; the preview
  // drops seconds and previews the remaining 5 fields instead of blocking it.
  it('previews a 6-field Spring cron (leading seconds) and keeps Create enabled', async () => {
    const items = await previewFor('0 0 9 * * *');

    expect(screen.queryByText('Invalid expression')).not.toBeInTheDocument();
    expect(screen.queryByText(/Enter a valid 5-field cron/)).not.toBeInTheDocument();
    expect(items).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Create' })).not.toBeDisabled();
  });

  it('still rejects field counts other than 5 or 6', async () => {
    await previewFor('0 0 9 * * * *');

    expect(screen.getByText('Invalid expression')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
  });
});
