import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReportsPage } from '../ReportsPage';
import type { ReportArtifact } from '../../types';

vi.mock('../../api/reports', () => ({
  listReports: vi.fn(),
  archiveReport: vi.fn(),
  generateReport: vi.fn(),
  amendReport: vi.fn(),
  regenerateReport: vi.fn(),
  getReportHtml: vi.fn(),
  reportHtmlUrl: vi.fn((id: string) => `/api/reports/${id}/html`),
}));
vi.mock('../../components/Layout', () => ({
  useWebSocketContext: () => ({ lastMessage: null, isConnected: true }),
}));

import {
  amendReport,
  archiveReport,
  generateReport,
  getReportHtml,
  listReports,
  regenerateReport,
} from '../../api/reports';

const mockListReports = listReports as Mock;
const mockArchiveReport = archiveReport as Mock;
const mockGetReportHtml = getReportHtml as Mock;
const mockRegenerateReport = regenerateReport as Mock;
const mockAmendReport = amendReport as Mock;
const mockGenerateReport = generateReport as Mock;

const REPORT: ReportArtifact = {
  id: 'r-1',
  title: 'Q1 Agent Performance Brief',
  sourceRunId: null,
  owner: 'alice',
  sensitivity: 'internal',
  dataScope: 'runs:Q1',
  htmlPath: null,
  htmlUrl: '/api/reports/report/r-1/html',
  version: 1,
  status: 'GENERATED',
  createdAt: '2026-09-01T10:00:00Z',
  amendedAt: null,
  amendmentHistory: null,
};

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ReportsPage />
    </QueryClientProvider>,
  );
}

/** Waits for the auto-selected report to enable the toolbar and clicks Delete. */
async function clickDelete() {
  const del = await screen.findByRole('button', { name: 'Delete' });
  await waitFor(() => expect(del).not.toBeDisabled());
  await userEvent.click(del);
  return del;
}

/**
 * Targets the shared ConfirmDialog by name: the page also keeps its closed
 * generate-report mini-dialog mounted with role="dialog".
 */
const confirmDialog = () => screen.queryByRole('dialog', { name: 'Delete this report?' });

describe('ReportsPage archive confirmation (Task 10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListReports.mockResolvedValue([REPORT]);
    mockGetReportHtml.mockResolvedValue('<html><body>brief</body></html>');
    mockArchiveReport.mockResolvedValue(undefined);
  });

  it('archives only after the operator confirms in the shared dialog', async () => {
    ui();
    await clickDelete();

    // Nothing may be archived from the first click — the dialog only opens.
    expect(mockArchiveReport).not.toHaveBeenCalled();
    expect(confirmDialog()).toBeInTheDocument();

    await userEvent.click(within(confirmDialog() as HTMLElement).getByRole('button', { name: 'Cancel' }));
    expect(confirmDialog()).not.toBeInTheDocument();
    expect(mockArchiveReport).not.toHaveBeenCalled();

    await clickDelete();
    await userEvent.click(within(confirmDialog() as HTMLElement).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(mockArchiveReport).toHaveBeenCalledTimes(1));
    expect(mockArchiveReport).toHaveBeenCalledWith('r-1');
    // Completion clears the pending state.
    await waitFor(() => expect(confirmDialog()).not.toBeInTheDocument());
  });

  it('backdrop click dismisses the dialog without archiving', async () => {
    ui();
    await clickDelete();
    expect(confirmDialog()).toBeInTheDocument();

    fireEvent.click(document.querySelector('.modal-overlay') as HTMLElement);

    expect(confirmDialog()).not.toBeInTheDocument();
    expect(mockArchiveReport).not.toHaveBeenCalled();
  });

  it('clears the pending state and reports an archive failure', async () => {
    mockArchiveReport.mockRejectedValue(new Error('boom'));
    ui();
    await clickDelete();
    await userEvent.click(within(confirmDialog() as HTMLElement).getByRole('button', { name: 'Confirm' }));

    expect(await screen.findByText('Archive failed. Please retry.')).toBeInTheDocument();
    expect(confirmDialog()).not.toBeInTheDocument();
    expect(mockArchiveReport).toHaveBeenCalledTimes(1);
  });
});

// Task 33 / Item 5: regenerate and archive hit routes gated operator-only in a
// merged lane, but their failures still rendered as plain toolbar text. They
// use the same notice idiom as every other gated caller now: a 401/403 is the
// operator-session notice, anything else keeps the ordinary error path.
describe('ReportsPage gated mutations (Task 33)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListReports.mockResolvedValue([REPORT]);
    mockGetReportHtml.mockResolvedValue('<html><body>brief</body></html>');
    mockArchiveReport.mockResolvedValue(undefined);
    mockRegenerateReport.mockResolvedValue(REPORT);
  });

  async function clickRegenerate() {
    const button = await screen.findByRole('button', { name: /Regenerate/ });
    await waitFor(() => expect(button).not.toBeDisabled());
    await userEvent.click(button);
    // REP-F3: Regenerate is a mutating LLM call, so it opens the shared
    // confirmation dialog and only fires from Confirm.
    const dialog = await screen.findByRole('dialog');
    expect(mockRegenerateReport).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
  }

  async function confirmArchive() {
    await clickDelete();
    await userEvent.click(within(confirmDialog() as HTMLElement).getByRole('button', { name: 'Confirm' }));
  }

  it.each([401, 403])('renders the backend error text for a %i regenerate', async (status) => {
    mockRegenerateReport.mockRejectedValue({
      response: { status, data: { message: 'REGENERATE_RAW_SERVER_TEXT' } },
    });
    ui();

    await clickRegenerate();

    expect(await screen.findByText('REGENERATE_RAW_SERVER_TEXT')).toBeInTheDocument();
    expect(screen.queryByText('Regeneration failed.')).not.toBeInTheDocument();
  });

  it.each([401, 403])('renders the backend error text for a %i archive', async (status) => {
    mockArchiveReport.mockRejectedValue({
      response: { status, data: { message: 'ARCHIVE_RAW_SERVER_TEXT' } },
    });
    ui();

    await confirmArchive();

    expect(await screen.findByText('ARCHIVE_RAW_SERVER_TEXT')).toBeInTheDocument();
    expect(screen.queryByText('Archive failed. Please retry.')).not.toBeInTheDocument();
    expect(confirmDialog()).not.toBeInTheDocument();
  });

  // Positive controls: a 500 is a fault, not an authority problem, and success
  // must not leave a notice behind.
  it('keeps the ordinary error path for a 500 regenerate', async () => {
    mockRegenerateReport.mockRejectedValue({
      response: { status: 500, data: { message: 'report engine unavailable' } },
    });
    ui();

    await clickRegenerate();

    expect(await screen.findByText('report engine unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();
  });

  it('keeps the ordinary error path for a 500 archive', async () => {
    mockArchiveReport.mockRejectedValue({
      response: { status: 500, data: { message: 'archive store unavailable' } },
    });
    ui();

    await confirmArchive();

    expect(await screen.findByText('archive store unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();
  });

  it('shows no notice after a successful regenerate or archive', async () => {
    ui();

    await clickRegenerate();
    await waitFor(() => expect(mockRegenerateReport).toHaveBeenCalledWith('r-1'));
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();

    await confirmArchive();
    await waitFor(() => expect(mockArchiveReport).toHaveBeenCalledWith('r-1'));
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();
  });
});

describe('ReportsPage token surfaces (Wave 2 C3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListReports.mockResolvedValue([REPORT]);
    mockGetReportHtml.mockResolvedValue('<html><body>brief</body></html>');
  });

  it('renders the archive, preview and report viewer on token surfaces', async () => {
    ui();
    await screen.findByRole('button', { name: /Q1 Agent Performance Brief/ });

    expect(document.querySelector('[data-slot="page-header"]')).not.toBeNull();
    expect(document.querySelectorAll('[data-slot="card"]').length).toBeGreaterThanOrEqual(2);

    // The sandboxed iframe stays, and it sits on the preview's token Card.
    const frame = await waitFor(() => {
      const node = document.querySelector('.report-preview iframe.report-frame');
      expect(node).not.toBeNull();
      return node as HTMLIFrameElement;
    });
    expect(frame.closest('[data-slot="card"]')).not.toBeNull();
    // The toolbar names the report by version, never by its id.
    expect(document.querySelector('.report-sub')?.textContent).toContain('Version');
    expect(document.querySelector('.report-sub')?.textContent).not.toContain('r-1');
  });
});

const OTHER_REPORT: ReportArtifact = {
  ...REPORT,
  id: 'r-3',
  title: 'Ops Weekly Brief',
  owner: 'bob',
  version: 2,
  status: 'AMENDED',
};

describe('ReportsPage C migration (Task 15)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListReports.mockResolvedValue([REPORT, OTHER_REPORT]);
    mockGetReportHtml.mockResolvedValue('<html><body>brief</body></html>');
    mockRegenerateReport.mockResolvedValue(REPORT);
    mockArchiveReport.mockResolvedValue(undefined);
    mockAmendReport.mockResolvedValue(REPORT);
    mockGenerateReport.mockResolvedValue({ ...REPORT, id: 'r-9', title: 'New Brief' });
  });

  // RED: the decorative prefix changed the h1 accessible name and broke the C
  // page-matrix title contract. The exact text must survive without the emoji.
  it('keeps the exact C report workspace title without a decorative prefix', async () => {
    ui();

    const heading = screen.getByRole('heading', {
      level: 1,
      name: 'Agent Report Workspace',
    });
    expect(heading.textContent).toBe('Agent Report Workspace');
    expect(screen.queryByText(/Generative UI|dossier|sandboxed iframe/i)).not.toBeInTheDocument();
    // C3.3 page title 26/32 — characterization of the frozen PageHeader.
    expect(heading).toHaveClass('text-[26px]', 'leading-8');
  });

  it('selects the report the operator picks and renders only its body', async () => {
    mockGetReportHtml.mockImplementation(async (id: string) =>
      id === OTHER_REPORT.id
        ? '<html><body>ops body</body></html>'
        : '<html><body>q1 body</body></html>',
    );
    ui();

    await userEvent.click(await screen.findByRole('button', { name: /Ops Weekly Brief/ }));
    await waitFor(() => expect(toolbarTitle('Ops Weekly Brief')).toBeInTheDocument());
    await waitFor(() => expect(mockGetReportHtml).toHaveBeenCalledWith('r-3'));

    const frame = document.querySelector('.report-preview iframe.report-frame') as HTMLIFrameElement;
    expect(frame.getAttribute('srcdoc')).toContain('ops body');
    expect(frame.getAttribute('srcdoc')).not.toContain('q1 body');
    expect(screen.getByRole('region', { name: 'Report body (read-only)' })).toBeInTheDocument();
  });

  // C07: the list presents readable status labels, never the stored enum.
  it('migrates the report list to readable C status labels and selection state', async () => {
    ui();

    const q1 = await screen.findByRole('button', { name: /Q1 Agent Performance Brief/ });
    expect(within(q1).getByText('Generated')).toBeInTheDocument();
    expect(within(q1).queryByText('GENERATED')).not.toBeInTheDocument();
    await waitFor(() => expect(q1).toHaveAttribute('aria-pressed', 'true'));

    const ops = screen.getByRole('button', { name: /Ops Weekly Brief/ });
    expect(within(ops).getByText('Amended')).toBeInTheDocument();
    expect(ops).toHaveAttribute('aria-pressed', 'false');
  });

  // View-only result body: the reader owns the content; every mutation control
  // stays on the page around it.
  it('keeps the read-only report body distinct from the page mutation controls', async () => {
    ui();

    await waitFor(() =>
      expect(document.querySelector('[data-readonly="true"] iframe.report-frame')).not.toBeNull(),
    );
    const region = await screen.findByRole('region', { name: 'Report body (read-only)' });
    expect(region.querySelector('iframe.report-frame')).not.toBeNull();
    expect(region).not.toContainElement(screen.getByRole('button', { name: 'Delete' }));
    expect(region).not.toContainElement(screen.getByRole('button', { name: /Regenerate/ }));
    expect(region).not.toContainElement(screen.getByRole('button', { name: 'Copy Link' }));
    expect(region).not.toContainElement(
      screen.getByRole('button', { name: '+ Generate Report' }),
    );
  });

  // K pin: a failed amendment keeps the operator's draft; the typed instruction
  // is only cleared by a successful new version.
  it('retains the amend instruction after a failed amendment', async () => {
    mockAmendReport.mockRejectedValue({
      response: { status: 500, data: { message: 'amend engine unavailable' } },
    });
    ui();

    const box = await screen.findByLabelText('Ask the agent to amend this report');
    await waitFor(() => expect(box).toBeEnabled());
    await userEvent.type(box, 'add a risk section');
    await userEvent.click(screen.getByRole('button', { name: 'Ask Agent' }));

    expect(
      await screen.findByText(/amend engine unavailable/, {}, { timeout: 10000 }),
    ).toBeInTheDocument();
    expect(box).toHaveValue('add a risk section');
    expect(mockAmendReport).toHaveBeenCalledWith('r-1', { instruction: 'add a risk section' });
  });

  // RED: the pre-migration overlay was a bare uppercase div with a ⚠ glyph.
  // The C surface is the shared destructive Alert with a readable title.
  it('paints the incomplete-report overlay as a C alert surface', async () => {
    mockListReports.mockResolvedValue([{ ...REPORT, status: 'INCOMPLETE' }]);
    ui();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveAttribute('data-slot', 'alert');
    expect(within(alert).getByText('Report incomplete')).toBeInTheDocument();
    expect(alert.textContent).not.toContain('⚠');
    expect(within(alert).getByRole('button', { name: /Regenerate/ })).toBeInTheDocument();
    expect(alert.closest('.report-preview')).not.toBeNull();
  });

  // The generated report still becomes the selected dossier, with the typed
  // request body unchanged by the editor migration.
  it('still generates a report and selects the created dossier', async () => {
    const created: ReportArtifact = { ...REPORT, id: 'r-9', title: 'New Brief' };
    // First read: the existing archive. The mutation invalidates the list, so
    // the refetch carries the created dossier and selection can land on it.
    mockListReports.mockResolvedValueOnce([REPORT]).mockResolvedValue([REPORT, created]);
    mockGenerateReport.mockResolvedValue(created);
    ui();

    await screen.findByRole('button', { name: /Q1 Agent Performance Brief/ });
    await userEvent.click(screen.getByRole('button', { name: '+ Generate Report' }));
    await userEvent.type(screen.getByLabelText('Title *'), 'New Brief');
    await userEvent.type(screen.getByLabelText('Topic / Prompt *'), 'Summarise the quarter');
    await userEvent.type(screen.getByLabelText('Data scope'), 'runs:Q4');
    await userEvent.click(screen.getByRole('button', { name: '✦ Generate' }));

    await waitFor(() =>
      expect(mockGenerateReport).toHaveBeenCalledWith({
        title: 'New Brief',
        description: 'Summarise the quarter',
        dataScope: 'runs:Q4',
        owner: undefined,
        sensitivity: 'internal',
      }),
    );
    await waitFor(() => expect(toolbarTitle('New Brief')).toBeInTheDocument());
  });
});

const ARCHIVED_REPORT: ReportArtifact = {
  ...REPORT,
  id: 'r-2',
  title: 'Legacy Q4 Brief',
  status: 'ARCHIVED',
  createdAt: '2026-08-01T10:00:00Z',
};

const showArchivedToggle = () => screen.getByRole('checkbox', { name: 'Show archived' });

/** The toolbar's selected-report title (the preview iframe also carries the title attr). */
const toolbarTitle = (title: string) => screen.getByText(title, { selector: '.report-title' });
const queryToolbarTitle = (title: string) => screen.queryByText(title, { selector: '.report-title' });

describe('ReportsPage archived visibility (Delete soft-archive)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetReportHtml.mockResolvedValue('<html><body>brief</body></html>');
    mockArchiveReport.mockResolvedValue(undefined);
  });

  it('hides ARCHIVED reports by default and auto-selects from the visible list', async () => {
    // Archived first: selection must skip it, not land on the hidden row.
    mockListReports.mockResolvedValue([ARCHIVED_REPORT, REPORT]);
    ui();

    expect(await screen.findByRole('button', { name: /Q1 Agent Performance Brief/ })).toBeInTheDocument();
    expect(screen.queryByText('Legacy Q4 Brief')).not.toBeInTheDocument();

    // Auto-selection picked the first VISIBLE report, not the archived head.
    expect(toolbarTitle('Q1 Agent Performance Brief')).toBeInTheDocument();

    // The toggle exists and starts off, keeping the archived row hidden.
    expect(showArchivedToggle()).not.toBeChecked();
    expect(screen.queryByText('Legacy Q4 Brief')).not.toBeInTheDocument();
  });

  it('reveals archived reports via the toggle and hides them again when off', async () => {
    mockListReports.mockResolvedValue([REPORT, ARCHIVED_REPORT]);
    ui();

    await screen.findByRole('button', { name: /Q1 Agent Performance Brief/ });
    const toggle = showArchivedToggle();
    expect(toggle).not.toBeChecked();
    expect(screen.queryByText('Legacy Q4 Brief')).not.toBeInTheDocument();

    await userEvent.click(toggle);
    expect(toggle).toBeChecked();

    // The archived row now renders and keeps its readable Archived status chip.
    const archivedTab = await screen.findByRole('button', { name: /Legacy Q4 Brief/ });
    expect(within(archivedTab).getByText('Archived')).toBeInTheDocument();

    await userEvent.click(toggle);
    await waitFor(() => expect(screen.queryByText('Legacy Q4 Brief')).not.toBeInTheDocument());
  });

  it('falls back to the first visible report when the selection becomes hidden', async () => {
    mockListReports.mockResolvedValue([REPORT, ARCHIVED_REPORT]);
    ui();

    const toggle = await screen.findByRole('checkbox', { name: 'Show archived' });
    await userEvent.click(toggle);

    // Select the archived report while it is revealed.
    await userEvent.click(await screen.findByRole('button', { name: /Legacy Q4 Brief/ }));
    expect(toolbarTitle('Legacy Q4 Brief')).toBeInTheDocument();

    // Hiding it again cannot leave a hidden selection: fall back to the first visible.
    await userEvent.click(toggle);
    await waitFor(() => expect(toolbarTitle('Q1 Agent Performance Brief')).toBeInTheDocument());
    expect(queryToolbarTitle('Legacy Q4 Brief')).not.toBeInTheDocument();
  });

  it('removes the archived report from the list after a confirmed archive', async () => {
    const other: ReportArtifact = { ...REPORT, id: 'r-3', title: 'Ops Weekly Brief', owner: 'bob' };
    mockListReports
      .mockResolvedValueOnce([REPORT, other])
      .mockResolvedValue([{ ...REPORT, status: 'ARCHIVED' }, other]);
    ui();

    await clickDelete();
    await userEvent.click(within(confirmDialog() as HTMLElement).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(mockArchiveReport).toHaveBeenCalledWith('r-1'));
    expect(mockArchiveReport).toHaveBeenCalledTimes(1);

    // The refetched list hides the archived row; the remaining report takes over.
    await waitFor(() => expect(screen.queryByText('Q1 Agent Performance Brief')).not.toBeInTheDocument());
    await waitFor(() => expect(toolbarTitle('Ops Weekly Brief')).toBeInTheDocument());

    // Still hidden by default: the toggle is available, unchecked.
    expect(showArchivedToggle()).not.toBeChecked();
  });
});

describe('ReportsPage Generate Report dialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListReports.mockResolvedValue([REPORT]);
    mockGetReportHtml.mockResolvedValue('<html><body>brief</body></html>');
  });

  it('closes on Escape when no generation is pending', async () => {
    ui();
    await userEvent.click(await screen.findByRole('button', { name: '+ Generate Report' }));
    expect(screen.getByRole('dialog', { name: 'Generate New Report' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Generate New Report' })).not.toBeInTheDocument());
  });

  it('ignores Escape while generation is pending', async () => {
    mockGenerateReport.mockReturnValue(new Promise(() => {}));
    ui();
    await userEvent.click(await screen.findByRole('button', { name: '+ Generate Report' }));
    await userEvent.type(screen.getByLabelText('Title *'), 'New Brief');
    await userEvent.type(screen.getByLabelText('Topic / Prompt *'), 'Summarise the quarter');
    await userEvent.click(screen.getByRole('button', { name: '✦ Generate' }));
    expect(screen.getByRole('dialog', { name: 'Generate New Report' })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(screen.getByRole('dialog', { name: 'Generate New Report' })).toBeInTheDocument();
  });
});
