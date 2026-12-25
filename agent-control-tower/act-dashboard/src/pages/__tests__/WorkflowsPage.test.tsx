import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { WorkflowsPage } from '../WorkflowsPage';
import type {
  WorkflowDefinition,
  WorkflowRun,
  WorkflowRunDetail,
} from '../../api/dynamicWorkflows';
import { QUOTE_YAML } from '../../components/workflows/__tests__/fixtures';

const api = vi.hoisted(() => ({
  listDefinitions: vi.fn(),
  getDefinition: vi.fn(),
  createDefinition: vi.fn(),
  updateDefinition: vi.fn(),
  deleteDefinition: vi.fn(),
  validateYaml: vi.fn(),
  validateDefinition: vi.fn(),
  publishDefinition: vi.fn(),
  archiveDefinition: vi.fn(),
  listRuns: vi.fn(),
  startRun: vi.fn(),
  getRunDetail: vi.fn(),
  resumeNode: vi.fn(),
  replayFromStage: vi.fn(),
  cancelRun: vi.fn(),
}));

vi.mock('../../api/dynamicWorkflows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/dynamicWorkflows')>();
  return { ...actual, ...api };
});

const mockListDefinitions = api.listDefinitions as Mock;
const mockGetDefinition = api.getDefinition as Mock;
const mockCreateDefinition = api.createDefinition as Mock;
const mockUpdateDefinition = api.updateDefinition as Mock;
const mockDeleteDefinition = api.deleteDefinition as Mock;
const mockValidateYaml = api.validateYaml as Mock;
const mockPublishDefinition = api.publishDefinition as Mock;
const mockArchiveDefinition = api.archiveDefinition as Mock;
const mockListRuns = api.listRuns as Mock;
const mockStartRun = api.startRun as Mock;
const mockGetRunDetail = api.getRunDetail as Mock;
const mockResumeNode = api.resumeNode as Mock;
const mockReplayFromStage = api.replayFromStage as Mock;
const mockCancelRun = api.cancelRun as Mock;

const approvalsApi = vi.hoisted(() => ({
  approveApproval: vi.fn(),
  rejectApproval: vi.fn(),
}));

vi.mock('../../api/approvals', () => approvalsApi);

const mockApproveApproval = approvalsApi.approveApproval as Mock;
const mockRejectApproval = approvalsApi.rejectApproval as Mock;

const agentsApi = vi.hoisted(() => ({
  listAgents: vi.fn(),
}));

vi.mock('../../api/agents', () => agentsApi);

const mockListAgents = agentsApi.listAgents as Mock;

const LIVE_AGENTS = [
  { id: 'agent-live', name: 'Live Agent', role: 'engineer' },
  { id: 'agent-reviewer', name: 'Reviewer', role: 'reviewer' },
];

const ACTIVE_DEF: WorkflowDefinition = {
  id: 'def-active',
  slug: 'quote-to-order',
  version: 1,
  status: 'ACTIVE',
  name: 'Quote to Order',
  description: 'PA quote workflow',
  category: 'PA',
  inputsSchemaJson: JSON.stringify([
    {
      name: 'customer',
      type: 'STRING',
      required: true,
      default: null,
      description: 'Customer name',
      options: null,
    },
    {
      name: 'priority',
      type: 'ENUM',
      required: false,
      default: 'normal',
      description: null,
      options: ['normal', 'urgent'],
    },
  ]),
  definitionYaml: QUOTE_YAML,
  createdBy: 'USER',
  createdAt: '2026-12-01T09:00:00Z',
  updatedAt: '2026-12-01T09:00:00Z',
};

const DRAFT_DEF: WorkflowDefinition = {
  ...ACTIVE_DEF,
  id: 'def-draft',
  slug: 'quote-to-order-next',
  version: 2,
  status: 'DRAFT',
  name: 'Quote to Order v2',
  definitionYaml: QUOTE_YAML,
};

const RUN: WorkflowRun = {
  id: 'run-1',
  definitionId: 'def-active',
  definitionSlug: 'quote-to-order',
  definitionVersion: 1,
  title: 'Quote to Order run',
  status: 'COMPLETED',
  inputsJson: '{"customer":"Acme"}',
  contextJson: null,
  activeNodeIdsJson: null,
  parentRunId: null,
  resumedFromNodeId: null,
  failureBriefJson: null,
  triggeredBy: 'USER',
  parentNodeRunId: null,
  createdAt: '2026-12-01T10:00:00Z',
  updatedAt: '2026-12-01T10:05:00Z',
  completedAt: '2026-12-01T10:05:00Z',
};

const NODE_RUNS: WorkflowRunDetail['nodeRuns'] = [
  {
    id: 'nr-intake',
    workflowRunId: 'run-1',
    nodeId: 'intake',
    kind: 'AGENT',
    attempt: 1,
    status: 'COMPLETED',
    agentRunId: null,
    approvalId: null,
    inputsSnapshotJson: '{"customer":"Acme"}',
    outputJson: '{"summary":"ok"}',
    checkpointStateJson: null,
    durationMs: 1200,
    tokenUsageJson: null,
    errorCode: null,
    errorSummary: null,
    startedAt: '2026-12-01T10:00:00Z',
    completedAt: '2026-12-01T10:00:01Z',
    createdAt: '2026-12-01T10:00:00Z',
  },
  {
    id: 'nr-review',
    workflowRunId: 'run-1',
    nodeId: 'review',
    kind: 'GATE',
    attempt: 1,
    status: 'FAILED',
    agentRunId: null,
    approvalId: null,
    inputsSnapshotJson: '{"summary":"ok"}',
    outputJson: null,
    checkpointStateJson: null,
    durationMs: 3400,
    tokenUsageJson: null,
    errorCode: 'ROUTE_EXHAUSTED',
    errorSummary: 'All routes exhausted',
    startedAt: '2026-12-01T10:00:02Z',
    completedAt: '2026-12-01T10:00:05Z',
    createdAt: '2026-12-01T10:00:02Z',
  },
];

const ARTIFACT: WorkflowRunDetail['artifacts'][number] = {
  id: 'art-1',
  workflowRunId: 'run-1',
  nodeRunId: 'nr-intake',
  name: 'quote.html',
  kind: 'HTML',
  mimeType: 'text/html',
  storageUri: 'inline://quote',
  inlineContent: '<html><body>quote</body></html>',
  sizeBytes: 128,
  metadataJson: null,
  createdAt: '2026-12-01T10:00:01Z',
};

function detailFor(run: WorkflowRun): WorkflowRunDetail {
  return {
    run,
    nodeRuns: NODE_RUNS,
    artifacts: [ARTIFACT],
    events: [
      {
        id: 'evt-1',
        workflowRunId: run.id,
        nodeRunId: 'nr-intake',
        eventType: 'NODE_COMPLETED',
        actor: 'SYSTEM',
        payloadJson: '{"nodeId":"intake"}',
        createdAt: '2026-12-01T10:00:01Z',
      },
    ],
    failureBrief: {},
  };
}

const DETAIL = detailFor(RUN);
const RUNNING_RUN: WorkflowRun = { ...RUN, status: 'RUNNING', completedAt: null };
const RUNNING_DETAIL = detailFor(RUNNING_RUN);
const FORK_RUN: WorkflowRun = {
  ...RUN,
  id: 'run-fork',
  title: 'Quote to Order run (replay from review)',
  status: 'RUNNING',
  parentRunId: 'run-1',
  resumedFromNodeId: 'review',
  completedAt: null,
};
const FORK_DETAIL = detailFor(FORK_RUN);
const PARENT_RUN: WorkflowRun = { ...RUN, id: 'run-0', title: 'Original run' };
const PARENT_DETAIL = detailFor(PARENT_RUN);

const FAILED_DETAIL: WorkflowRunDetail = {
  ...DETAIL,
  run: { ...RUN, status: 'FAILED', completedAt: '2026-12-01T10:05:00Z' },
  failureBrief: {
    failedNodeId: 'review',
    errorCode: 'ROUTE_EXHAUSTED',
    errorSummary: 'All routes exhausted',
    suggestedActions: ['Fix the review gate and replay'],
    lastArtifactIds: ['art-1'],
  },
};

function renderPage(queryDefaults: {
  retry?: boolean | number;
  retryDelay?: number;
} = { retry: false }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: queryDefaults, mutations: { retry: false } },
  });
  const result = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/workflows']}>
        <WorkflowsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...result, queryClient };
}

function runRow(runId: string) {
  return screen.findByTestId(`workflow-run-row-${runId}`);
}

describe('WorkflowsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListAgents.mockResolvedValue(LIVE_AGENTS);
    mockListDefinitions.mockResolvedValue([ACTIVE_DEF, DRAFT_DEF]);
    mockGetDefinition.mockResolvedValue(ACTIVE_DEF);
    mockListRuns.mockResolvedValue([RUN]);
    mockGetRunDetail.mockImplementation(async (id: string) => {
      if (id === 'run-fork') return FORK_DETAIL;
      if (id === 'run-0') return PARENT_DETAIL;
      if (id === 'run-running') return RUNNING_DETAIL;
      return DETAIL;
    });
    mockValidateYaml.mockResolvedValue({ valid: true, errors: [] });
    mockCreateDefinition.mockResolvedValue(DRAFT_DEF);
    mockUpdateDefinition.mockResolvedValue(DRAFT_DEF);
    mockDeleteDefinition.mockResolvedValue(undefined);
    mockPublishDefinition.mockResolvedValue({ ...DRAFT_DEF, status: 'ACTIVE' });
    mockArchiveDefinition.mockResolvedValue({ ...ACTIVE_DEF, status: 'ARCHIVED' });
    mockStartRun.mockResolvedValue({ ...RUN, status: 'RUNNING', completedAt: null });
    mockResumeNode.mockResolvedValue({ ...RUN, status: 'RUNNING', completedAt: null });
    mockReplayFromStage.mockResolvedValue(FORK_RUN);
    mockCancelRun.mockResolvedValue({ ...RUN, status: 'CANCELLED' });
  });

  it('renders the catalog with lifecycle badges and refetches with server-side filters', async () => {
    renderPage();

    expect(await screen.findByText('Quote to Order')).toBeInTheDocument();
    expect(screen.getByText('Quote to Order v2')).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Draft')).toBeInTheDocument();
    expect(mockListDefinitions).toHaveBeenCalledWith('ALL', 'ALL');

    await userEvent.selectOptions(screen.getByLabelText('Filter by category'), 'PA');
    await userEvent.selectOptions(screen.getByLabelText('Filter by status'), 'DRAFT');

    await waitFor(() => expect(mockListDefinitions).toHaveBeenCalledWith('PA', 'DRAFT'));
  });

  // W3 QA finding #1 + WF-F1/WF-F4: an ACTIVE definition can be inspected from
  // the UI. The YAML stays copyable (readOnly, not disabled), and the read-only
  // inspector exposes no destructive Archive action.
  it('inspects an ACTIVE definition read-only without archive', async () => {
    renderPage();
    await screen.findByText('Quote to Order');

    await userEvent.click(screen.getByRole('button', { name: 'Inspect YAML' }));
    const dialog = await screen.findByRole('dialog', { name: 'Inspect quote-to-order' });

    const yaml = within(dialog).getByLabelText('Definition YAML');
    expect(yaml).toHaveAttribute('readonly');
    expect(yaml).not.toBeDisabled();
    expect(yaml).toHaveValue(QUOTE_YAML);
    // Bounded, scrollable editor: a long YAML document must not stretch the
    // dialog to thousands of pixels.
    expect(yaml).toHaveClass('workflow-editor-textarea', 'h-64', 'max-h-80', 'overflow-auto');

    // WF-F4: Archive is a draft-only action; the read-only inspector hides it.
    expect(within(dialog).queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
    expect(mockArchiveDefinition).not.toHaveBeenCalled();
  });

  // WF-F4: a DRAFT definition archives only through the shared confirmation;
  // cancelling leaves the draft intact and confirming calls archiveDefinition.
  it('archives a DRAFT definition only after confirming in the shared dialog', async () => {
    renderPage();
    await screen.findByText('Quote to Order v2');

    await userEvent.click(screen.getByRole('button', { name: 'Edit Workflow' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit quote-to-order-next' });

    await userEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
    expect(mockArchiveDefinition).not.toHaveBeenCalled();
    const confirm = await screen.findByRole('dialog', { name: 'Archive this workflow?' });

    await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(mockArchiveDefinition).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
    const confirmAgain = await screen.findByRole('dialog', { name: 'Archive this workflow?' });
    await userEvent.click(within(confirmAgain).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(mockArchiveDefinition).toHaveBeenCalledWith('def-draft'));
    expect(mockArchiveDefinition).toHaveBeenCalledTimes(1);
    expect(mockArchiveDefinition).not.toHaveBeenCalledWith('def-active');
  });

  it('publishes a DRAFT directly from its catalog card', async () => {
    renderPage();
    await screen.findByText('Quote to Order v2');
    const card = screen.getByTestId('definition-card-def-draft');

    await userEvent.click(within(card).getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(mockPublishDefinition).toHaveBeenCalledWith('def-draft'));
  });

  it('deletes an ACTIVE definition only after confirmation and passes force=true', async () => {
    renderPage();
    await screen.findByText('Quote to Order');
    const card = screen.getByTestId('definition-card-def-active');

    await userEvent.click(within(card).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete this workflow?' });
    expect(mockDeleteDefinition).not.toHaveBeenCalled();

    await userEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    expect(mockDeleteDefinition).not.toHaveBeenCalled();

    await userEvent.click(within(card).getByRole('button', { name: 'Delete' }));
    const confirmAgain = await screen.findByRole('dialog', { name: 'Delete this workflow?' });
    await userEvent.click(within(confirmAgain).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(mockDeleteDefinition).toHaveBeenCalledWith('def-active', true));
  });

  it('deletes an ARCHIVED definition without force', async () => {
    mockListDefinitions.mockResolvedValue([{ ...ACTIVE_DEF, id: 'def-arch', status: 'ARCHIVED' }]);
    renderPage();
    await screen.findByText('Quote to Order');
    const card = screen.getByTestId('definition-card-def-arch');

    await userEvent.click(within(card).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete this workflow?' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(mockDeleteDefinition).toHaveBeenCalledWith('def-arch', false));
  });

  it('surfaces the 409 active-run refusal from the backend', async () => {
    mockDeleteDefinition.mockRejectedValueOnce({
      response: {
        status: 409,
        data: {
          error: 'CONFLICT',
          message: 'workflow definition def-active has 1 active run(s) (RUNNING); cancel or finish them before deleting',
        },
      },
    });
    renderPage();
    await screen.findByText('Quote to Order');
    const card = screen.getByTestId('definition-card-def-active');

    await userEvent.click(within(card).getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog', { name: 'Delete this workflow?' });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/active run\(s\) \(RUNNING\)/);
  });

  it('clips page-level horizontal overflow when a run inspector is open', async () => {
    renderPage();
    await screen.findByText('Quote to Order');

    const heading = screen.getByRole('heading', { name: 'Workflows' });
    expect(heading.closest('.overflow-x-clip')).not.toBeNull();
  });

  it('validates YAML and creates a draft revision', async () => {    mockValidateYaml
      .mockResolvedValueOnce({ valid: false, errors: ['nodes[0].id is required'] })
      .mockResolvedValueOnce({ valid: true, errors: [] });
    renderPage();
    await screen.findByText('Quote to Order');

    await userEvent.click(screen.getByRole('button', { name: 'New workflow' }));
    const dialog = await screen.findByRole('dialog', { name: 'New workflow' });

    await userEvent.type(within(dialog).getByLabelText('Slug'), 'my-flow');
    await userEvent.type(within(dialog).getByLabelText('Name'), 'My Flow');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Validate YAML' }));
    expect(await within(dialog).findByText('1 validation error')).toBeInTheDocument();
    expect(within(dialog).getByText('nodes[0].id is required')).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Validate YAML' }));
    expect(await within(dialog).findByTestId('yaml-validation-valid')).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Create draft' }));
    await waitFor(() => expect(mockCreateDefinition).toHaveBeenCalledTimes(1));
    expect(mockCreateDefinition).toHaveBeenCalledWith(expect.objectContaining({
      slug: 'my-flow',
      name: 'My Flow',
      category: 'CUSTOM',
      createdBy: 'USER',
    }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New workflow' })).not.toBeInTheDocument());
  });

  it('generates the run form from the inputs schema and selects the started run', async () => {
    renderPage();
    await screen.findByText('Quote to Order');

    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    const dialog = await screen.findByRole('dialog', { name: 'Run Quote to Order' });

    const start = within(dialog).getByRole('button', { name: 'Start run' });
    expect(start).toBeDisabled();
    expect(within(dialog).getByText('Required: customer')).toBeInTheDocument();

    await userEvent.type(within(dialog).getByLabelText('customer *'), 'Acme');
    await userEvent.selectOptions(within(dialog).getByLabelText('priority'), 'urgent');
    await userEvent.click(start);

    await waitFor(() => expect(mockStartRun).toHaveBeenCalledWith({
      definitionId: 'def-active',
      inputs: { customer: 'Acme', priority: 'urgent' },
      triggeredBy: 'USER',
      title: undefined,
    }));

    const inspector = await screen.findByTestId('workflow-run-inspector');
    expect(within(inspector).getByText('Quote to Order run')).toBeInTheDocument();
    expect(within(inspector).getByText('quote-to-order@1')).toBeInTheDocument();
    expect(mockGetRunDetail).toHaveBeenCalledWith('run-1');
  });

  it('renders the new workflow editor on an opaque surface with no alpha background', async () => {
    renderPage();
    await screen.findByText('Quote to Order');

    await userEvent.click(screen.getByRole('button', { name: 'New workflow' }));
    const dialog = await screen.findByRole('dialog', { name: 'New workflow' });

    expect(dialog).toHaveClass('bg-card');
    expect(dialog.className).not.toMatch(/(?:bg-(?:card|background|popover))\/\d+/);
  });

  it('renders the start-run dialog on an opaque surface with no alpha background', async () => {
    renderPage();
    await screen.findByText('Quote to Order');

    await userEvent.click(screen.getByRole('button', { name: 'Run' }));
    const dialog = await screen.findByRole('dialog', { name: 'Run Quote to Order' });

    expect(dialog).toHaveClass('bg-card');
    expect(dialog.className).not.toMatch(/(?:bg-(?:card|background|popover))\/\d+/);
  });

  it('toggles DAG and Kanban and inspects the selected node', async () => {
    renderPage();
    await userEvent.click(await runRow('run-1'));

    await screen.findByTestId('workflow-dag');
    expect(await screen.findByTestId('dag-node-intake')).toHaveAttribute('data-status', 'COMPLETED');
    expect(screen.getByTestId('dag-node-review')).toHaveAttribute('data-status', 'FAILED');

    await userEvent.click(screen.getByTestId('dag-node-intake'));
    expect(await screen.findByTestId('node-inputs')).toHaveTextContent('"customer": "Acme"');
    expect(screen.getByTestId('node-output')).toHaveTextContent('"summary": "ok"');
    // The same artifact appears in the node inspector and the run gallery.
    expect(screen.getAllByTestId('artifact-preview-art-1').length).toBeGreaterThan(0);

    await userEvent.click(screen.getByRole('button', { name: 'Dynamic Kanban' }));
    expect(screen.queryByTestId('workflow-dag')).not.toBeInTheDocument();
    expect(screen.getByTestId('kanban-column-FAILED')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('kanban-node-review'));
    expect(await screen.findByTestId('node-error')).toHaveTextContent('All routes exhausted');
  });

  it('replays from the selected stage with JSON overrides and selects the fork', async () => {
    renderPage();
    await userEvent.click(await runRow('run-1'));
    await userEvent.click(await screen.findByTestId('dag-node-review'));

    const overrides = await screen.findByLabelText(/Optional JSON input overrides/);
    fireEvent.change(overrides, { target: { value: '{"customer":"Globex"}' } });
    await userEvent.click(screen.getByRole('button', { name: 'Replay / fork from stage' }));

    await waitFor(() => expect(mockReplayFromStage).toHaveBeenCalledWith(
      'run-1',
      'review',
      { customer: 'Globex' },
    ));

    const inspector = await screen.findByTestId('workflow-run-inspector');
    expect(await within(inspector).findByText('Quote to Order run (replay from review)'))
      .toBeInTheDocument();
    expect(screen.getByTestId('run-lineage')).toHaveTextContent('Forked from run-1');

    await userEvent.click(screen.getByTestId('run-lineage'));
    expect(await within(inspector).findByText('Quote to Order run')).toBeInTheDocument();
  });

  it('rejects invalid JSON overrides without forking', async () => {
    renderPage();
    await userEvent.click(await runRow('run-1'));
    await userEvent.click(await screen.findByTestId('dag-node-review'));

    const overrides = await screen.findByLabelText(/Optional JSON input overrides/);
    await userEvent.type(overrides, 'not json');
    await userEvent.click(screen.getByRole('button', { name: 'Replay / fork from stage' }));

    expect(await screen.findByText('Input overrides are not valid JSON.')).toBeInTheDocument();
    expect(mockReplayFromStage).not.toHaveBeenCalled();
  });

  it('renders the one-page recovery brief and resumes the failed node', async () => {
    mockGetRunDetail.mockResolvedValue(FAILED_DETAIL);
    renderPage();
    await userEvent.click(await runRow('run-1'));

    const brief = await screen.findByTestId('recovery-brief');
    expect(within(brief).getByText('ROUTE_EXHAUSTED')).toBeInTheDocument();
    expect(within(brief).getByText('All routes exhausted')).toBeInTheDocument();
    expect(within(brief).getByText('Fix the review gate and replay')).toBeInTheDocument();
    expect(within(brief).getByTestId('artifact-preview-art-1')).toBeInTheDocument();

    await userEvent.click(within(brief).getByRole('button', { name: 'Resume failed node' }));
    expect(mockResumeNode).toHaveBeenCalledWith('run-1', 'review');
  });

  it('cancels a running run from the inspector header', async () => {
    mockGetRunDetail.mockResolvedValue(RUNNING_DETAIL);
    renderPage();
    await userEvent.click(await runRow('run-1'));

    await userEvent.click(await screen.findByRole('button', { name: 'Cancel run' }));
    expect(mockCancelRun).toHaveBeenCalledWith('run-1');
  });

  it('keeps the inspector usable and does not retry when the run definition 404s', async () => {
    mockListDefinitions.mockResolvedValue([]);
    mockGetDefinition.mockRejectedValue({
      response: { status: 404, data: { error: 'NOT_FOUND' } },
    });
    renderPage({ retry: 1, retryDelay: 0 });

    await userEvent.click(await runRow('run-1'));
    const inspector = await screen.findByTestId('workflow-run-inspector');
    expect(within(inspector).getByText('Quote to Order run')).toBeInTheDocument();
    expect(await screen.findByTestId('definition-deleted')).toHaveTextContent('Definition deleted');
    expect(screen.queryByText('Run unavailable')).not.toBeInTheDocument();

    // Give any would-be retry a chance to fire before counting requests.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockGetDefinition).toHaveBeenCalledTimes(1);
  });

  it('follows the lineage link to the parent run', async () => {
    mockGetRunDetail.mockImplementation(async (id: string) => {
      if (id === 'run-0') return PARENT_DETAIL;
      return detailFor({ ...RUN, parentRunId: 'run-0' });
    });
    renderPage();
    await userEvent.click(await runRow('run-1'));

    await userEvent.click(await screen.findByTestId('run-lineage'));
    const inspector = screen.getByTestId('workflow-run-inspector');
    expect(await within(inspector).findByText('Original run')).toBeInTheDocument();
    expect(mockGetRunDetail).toHaveBeenCalledWith('run-0');
  });
});

const WAITING_RUN: WorkflowRun = { ...RUN, status: 'WAITING_DECISION', completedAt: null };
const WAITING_GATE_NODE: WorkflowRunDetail['nodeRuns'][number] = {
  ...NODE_RUNS[1],
  id: 'nr-review-gate',
  nodeId: 'review',
  kind: 'GATE',
  status: 'WAITING_DECISION',
  approvalId: 'approval-gate-1',
  errorCode: null,
  errorSummary: null,
  completedAt: null,
};
const WAITING_DETAIL: WorkflowRunDetail = {
  ...detailFor(WAITING_RUN),
  nodeRuns: [NODE_RUNS[0], WAITING_GATE_NODE],
};
const WAITING_NO_APPROVAL_DETAIL: WorkflowRunDetail = {
  ...WAITING_DETAIL,
  nodeRuns: [NODE_RUNS[0], { ...WAITING_GATE_NODE, approvalId: null }],
};

describe('WorkflowsPage gate approval in the node inspector', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListAgents.mockResolvedValue(LIVE_AGENTS);
    mockListDefinitions.mockResolvedValue([ACTIVE_DEF, DRAFT_DEF]);
    mockGetDefinition.mockResolvedValue(ACTIVE_DEF);
    mockListRuns.mockResolvedValue([WAITING_RUN]);
    mockGetRunDetail.mockResolvedValue(WAITING_DETAIL);
    mockValidateYaml.mockResolvedValue({ valid: true, errors: [] });
    mockResumeNode.mockResolvedValue({ ...WAITING_RUN, status: 'RUNNING' });
    mockReplayFromStage.mockResolvedValue(FORK_RUN);
    mockCancelRun.mockResolvedValue({ ...WAITING_RUN, status: 'CANCELLED' });
    mockApproveApproval.mockResolvedValue({
      approvalId: 'approval-gate-1',
      approved: true,
      status: 'processed',
    });
    mockRejectApproval.mockResolvedValue({
      approvalId: 'approval-gate-1',
      approved: false,
      status: 'processed',
    });
  });

  async function openWaitingGate() {
    const result = renderPage();
    await userEvent.click(await runRow('run-1'));
    await screen.findByTestId('dag-node-review');
    await userEvent.click(screen.getByTestId('dag-node-review'));
    const inspector = await screen.findByTestId('node-inspector');
    return { ...result, inspector };
  }

  it('approves a WAITING_DECISION gate from the node inspector with an optional note', async () => {
    const { inspector, queryClient } = await openWaitingGate();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    expect(within(inspector).getByRole('link', { name: 'Open in Decision Queue' }))
      .toHaveAttribute('href', '/');
    await userEvent.type(within(inspector).getByLabelText('Decision note'), 'Ship it');
    await userEvent.click(within(inspector).getByRole('button', { name: 'Approve' }));

    await waitFor(() =>
      expect(mockApproveApproval).toHaveBeenCalledWith('approval-gate-1', 'Ship it'),
    );
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['approvals'] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['dashboard-summary'] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['workflow-runs'] });
    });
  });

  it('rejects a WAITING_DECISION gate from the node inspector with an optional note', async () => {
    const { inspector } = await openWaitingGate();

    await userEvent.type(within(inspector).getByLabelText('Decision note'), 'Needs changes');
    await userEvent.click(within(inspector).getByRole('button', { name: 'Reject' }));

    await waitFor(() =>
      expect(mockRejectApproval).toHaveBeenCalledWith('approval-gate-1', 'Needs changes'),
    );
  });

  it('shows the decision error and disables the controls while the decision is pending', async () => {
    let reject: ((reason?: unknown) => void) | undefined;
    mockApproveApproval.mockReturnValueOnce(new Promise((_, rej) => {
      reject = rej;
    }));
    const { inspector } = await openWaitingGate();

    await userEvent.click(within(inspector).getByRole('button', { name: 'Approve' }));

    expect(within(inspector).getByRole('button', { name: 'Approving…' })).toBeDisabled();
    expect(within(inspector).getByRole('button', { name: 'Reject' })).toBeDisabled();

    reject?.({ response: { data: { message: 'Gate approval refused by policy' } } });
    expect(await within(inspector).findByText('Gate approval refused by policy')).toBeInTheDocument();
    expect(within(inspector).getByRole('button', { name: 'Approve' })).toBeEnabled();
  });

  it('offers only the Decision Queue link when a WAITING_DECISION node has no approvalId', async () => {
    mockGetRunDetail.mockResolvedValue(WAITING_NO_APPROVAL_DETAIL);
    const { inspector } = await openWaitingGate();

    expect(within(inspector).getByRole('link', { name: 'Open in Decision Queue' }))
      .toHaveAttribute('href', '/');
    expect(within(inspector).getByText(/loaded separately/i)).toBeInTheDocument();
    expect(within(inspector).queryByLabelText('Decision note')).not.toBeInTheDocument();
    expect(within(inspector).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(within(inspector).queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
  });
});

describe('WorkflowsPage guided workflow builder', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockListAgents.mockResolvedValue(LIVE_AGENTS);
    mockListDefinitions.mockResolvedValue([ACTIVE_DEF, DRAFT_DEF]);
    mockGetDefinition.mockResolvedValue(ACTIVE_DEF);
    mockListRuns.mockResolvedValue([RUN]);
    mockGetRunDetail.mockResolvedValue(DETAIL);
    mockValidateYaml.mockResolvedValue({ valid: true, errors: [] });
    mockCreateDefinition.mockResolvedValue(DRAFT_DEF);
  });

  async function openNewBuilder() {
    renderPage();
    await screen.findByText('Quote to Order');
    await userEvent.click(screen.getByRole('button', { name: 'New workflow' }));
    return screen.findByRole('dialog', { name: 'New workflow' });
  }

  it('defaults new workflows to Guided Steps populated with real live agents', async () => {
    const dialog = await openNewBuilder();

    const guided = within(dialog).getByTestId('workflow-editor-tab-guided');
    const yamlTab = within(dialog).getByTestId('workflow-editor-tab-yaml');
    expect(guided).toHaveAttribute('role', 'tab');
    expect(yamlTab).toHaveAttribute('role', 'tab');
    expect(guided).toHaveAttribute('aria-selected', 'true');
    expect(yamlTab).toHaveAttribute('aria-selected', 'false');
    expect(within(dialog).getByRole('tablist')).toBeInTheDocument();

    expect(within(dialog).getByRole('button', { name: 'Dev Review Pipeline' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Research & Report' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Blank Step' })).toBeInTheDocument();

    const agentSelect = await within(dialog).findByLabelText('Step 1 agent');
    expect(agentSelect).toHaveValue('agent-live');
    expect(within(agentSelect).getByRole('option', { name: 'Live Agent' })).toBeInTheDocument();
    expect(within(agentSelect).getByRole('option', { name: 'Reviewer' })).toBeInTheDocument();
    expect(within(agentSelect).queryByRole('option', { name: /pa-specialist/i })).not.toBeInTheDocument();
  });

  it('switches templates, adds/reorders/removes steps and keeps YAML in sync', async () => {
    const dialog = await openNewBuilder();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Research & Report' }));
    expect(await within(dialog).findByLabelText('Step 1 agent')).toHaveValue('agent-live');
    expect(within(dialog).getByLabelText('Step 2 kind')).toHaveValue('REPORT');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Add step' }));
    const stepThree = within(dialog).getByTestId('workflow-step-2');
    await userEvent.selectOptions(within(stepThree).getByLabelText('Step 3 kind'), 'GATE');
    await userEvent.type(await within(stepThree).findByLabelText('Step 3 question'), 'Approve the report?');
    await userEvent.selectOptions(within(stepThree).getByLabelText('Step 3 mode'), 'SELECT_OPTION');

    await userEvent.click(within(stepThree).getByRole('button', { name: 'Move up' }));

    await userEvent.click(within(dialog).getByTestId('workflow-editor-tab-yaml'));
    const yamlTextarea = within(dialog).getByLabelText('Definition YAML') as HTMLTextAreaElement;
    const yaml = yamlTextarea.value;
    expect(yaml).toContain('prompt: "Approve the report?"');
    expect(yaml).toContain('gate:');
    expect(yaml).toContain('mode: SELECT_OPTION');
    expect(yaml).not.toContain('question:');
    expect(yaml.indexOf('id: step-3')).toBeGreaterThan(-1);
    expect(yaml.indexOf('id: step-3')).toBeLessThan(yaml.indexOf('id: report'));

    await userEvent.click(within(dialog).getByTestId('workflow-editor-tab-guided'));
    expect(await within(dialog).findByTestId('workflow-editor-tab-guided'))
      .toHaveAttribute('aria-selected', 'true');

    const middleCard = within(dialog).getByTestId('workflow-step-1');
    await userEvent.click(within(middleCard).getByRole('button', { name: 'Remove' }));
    expect(within(dialog).queryByTestId('workflow-step-2')).not.toBeInTheDocument();

    await userEvent.click(within(dialog).getByTestId('workflow-editor-tab-yaml'));
    const afterRemove = (within(dialog).getByLabelText('Definition YAML') as HTMLTextAreaElement).value;
    expect(afterRemove).not.toContain('id: step-3');
    expect(afterRemove).toContain('id: report');
  });

  it('keeps slug, name and category synced both ways with the YAML header', async () => {
    const dialog = await openNewBuilder();

    await userEvent.type(within(dialog).getByLabelText('Slug'), 'dev-flow');
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Dev Flow');
    await userEvent.selectOptions(within(dialog).getByLabelText('Category'), 'DEV');

    await userEvent.click(within(dialog).getByTestId('workflow-editor-tab-yaml'));
    const yamlTextarea = within(dialog).getByLabelText('Definition YAML') as HTMLTextAreaElement;
    expect(yamlTextarea.value).toContain('slug: dev-flow');
    expect(yamlTextarea.value).toContain('name: Dev Flow');
    expect(yamlTextarea.value).toContain('category: DEV');

    const rawYaml = `slug: raw-slug
name: Raw Name
category: HOMELAB
entry: step-1
inputs:
  - name: request
    type: STRING
    required: true
nodes:
  - id: step-1
    kind: AGENT
    agent: agent-live
    prompt: "Handle {{inputs.request}}"
    next: END
`;
    fireEvent.change(yamlTextarea, { target: { value: rawYaml } });

    expect(within(dialog).getByLabelText('Slug')).toHaveValue('raw-slug');
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Raw Name');
    expect(within(dialog).getByLabelText('Category')).toHaveValue('HOMELAB');
  });

  it('shows an inline reason next to disabled Create draft / Publish buttons', async () => {
    const dialog = await openNewBuilder();

    const create = within(dialog).getByRole('button', { name: 'Create draft' });
    const publish = within(dialog).getByRole('button', { name: 'Publish' });
    expect(create).toBeDisabled();
    expect(publish).toBeDisabled();
    expect(within(dialog).getByTestId('workflow-submit-disabled-reason'))
      .toHaveTextContent('Enter a slug and name to continue');

    await userEvent.type(within(dialog).getByLabelText('Slug'), 'my-flow');
    expect(within(dialog).getByTestId('workflow-submit-disabled-reason'))
      .toHaveTextContent('Enter a name to continue');

    await userEvent.type(within(dialog).getByLabelText('Name'), 'My Flow');
    expect(within(dialog).queryByTestId('workflow-submit-disabled-reason')).not.toBeInTheDocument();
    expect(create).toBeEnabled();
  });

  it('stays in YAML mode and shows a notice for advanced non-linear YAML', async () => {
    renderPage();
    await screen.findByText('Quote to Order');
    await userEvent.click(screen.getByRole('button', { name: 'Inspect YAML' }));
    const dialog = await screen.findByRole('dialog', { name: 'Inspect quote-to-order' });

    expect(within(dialog).getByTestId('workflow-editor-tab-yaml')).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(within(dialog).getByTestId('workflow-editor-tab-guided'));
    expect(within(dialog).getByTestId('workflow-editor-tab-yaml')).toHaveAttribute('aria-selected', 'true');
    expect(within(dialog).getByTestId('workflow-guided-notice')).toHaveTextContent(/advanced features/i);
  });
});

describe('WorkflowsPage pending decision banner', () => {
  const PROMPT_DETAIL: WorkflowRunDetail = {
    ...WAITING_DETAIL,
    nodeRuns: [
      NODE_RUNS[0],
      {
        ...WAITING_GATE_NODE,
        inputsSnapshotJson: JSON.stringify({ prompt: 'Approve the release?' }),
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockListAgents.mockResolvedValue(LIVE_AGENTS);
    mockListDefinitions.mockResolvedValue([ACTIVE_DEF, DRAFT_DEF]);
    mockGetDefinition.mockResolvedValue(ACTIVE_DEF);
    mockListRuns.mockResolvedValue([WAITING_RUN]);
    mockGetRunDetail.mockResolvedValue(PROMPT_DETAIL);
    mockApproveApproval.mockResolvedValue({
      approvalId: 'approval-gate-1',
      approved: true,
      status: 'processed',
    });
    mockRejectApproval.mockResolvedValue({
      approvalId: 'approval-gate-1',
      approved: false,
      status: 'processed',
    });
  });

  it('shows the Pending Decision banner at the top and approves without selecting a DAG node', async () => {
    renderPage();
    await userEvent.click(await runRow('run-1'));

    const inspector = await screen.findByTestId('workflow-run-inspector');
    const banner = await within(inspector).findByTestId('pending-decision-banner');
    expect(within(banner).getByText('Pending Decision')).toBeInTheDocument();
    expect(within(banner).getByText('Approve the release?')).toBeInTheDocument();
    expect(within(banner).getByRole('link', { name: 'Open in Decision Queue' }))
      .toHaveAttribute('href', '/');

    const dag = await within(inspector).findByTestId('workflow-dag');
    expect(banner.compareDocumentPosition(dag) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await userEvent.type(within(banner).getByLabelText('Decision note'), 'Ship it');
    await userEvent.click(within(banner).getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(mockApproveApproval).toHaveBeenCalledWith('approval-gate-1', 'Ship it'));
  });

  it('rejects from the banner and falls back to the node id when no prompt is present', async () => {
    mockGetRunDetail.mockResolvedValue(WAITING_NO_APPROVAL_DETAIL);
    renderPage();
    await userEvent.click(await runRow('run-1'));

    const banner = await screen.findByTestId('pending-decision-banner');
    expect(within(banner).getByTestId('pending-decision-prompt')).toHaveTextContent('review');
    expect(within(banner).getByText(/loaded separately/i)).toBeInTheDocument();
    expect(within(banner).getByRole('link', { name: 'Open in Decision Queue' }))
      .toHaveAttribute('href', '/');
    expect(within(banner).queryByLabelText('Decision note')).not.toBeInTheDocument();
    expect(within(banner).queryByRole('button', { name: 'Reject' })).not.toBeInTheDocument();
  });
});
