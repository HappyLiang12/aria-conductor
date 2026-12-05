import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import KanbanBoard from '../KanbanBoard';
import { TaskDrawer } from '../TaskDrawer';
import { DrawerProvider } from '../DrawerContext';
import { createKanbanItem, getKanbanItem, updateKanbanItem } from '../../api/kanban';
import type { KanbanItem, Run } from '../../types';

let kanbanData: KanbanItem[] = [];
let detailItem: KanbanItem | undefined;
let linkedRun: Run | undefined;

vi.mock('../../api/kanban', () => ({
  listKanbanItems: vi.fn().mockImplementation(() => Promise.resolve(kanbanData)),
  createKanbanItem: vi.fn().mockResolvedValue({ id: 'k-1' }),
  getKanbanItem: vi.fn().mockImplementation(() => Promise.resolve(detailItem)),
  updateKanbanItem: vi.fn().mockImplementation(async (id: string, req: object) => ({
    ...(detailItem as KanbanItem),
    id,
    ...req,
  })),
  transitionKanbanItem: vi.fn().mockResolvedValue({ id: 'k-1' }),
}));
vi.mock('../../hooks/useMediaQuery', () => ({ useMediaQuery: vi.fn(() => false) }));
vi.mock('../../api/housekeeping', () => ({
  scanHousekeeping: vi.fn(),
  executeHousekeeping: vi.fn().mockResolvedValue({ categories: [], executedAt: 't' }),
}));
vi.mock('../../api/agents', () => ({
  listAgents: vi.fn().mockResolvedValue([
    {
      id: 'a-1',
      name: 'DEV Agent',
      role: 'dev',
      agentType: 'ADK',
      healthStatus: 'HEALTHY',
      description: '',
      model: '',
      provider: 'opencode',
      createdAt: '2026-01-01T00:00:00Z',
    },
  ]),
  listAgentTemplates: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../api/approvals', () => ({
  listAsksByKanbanItem: vi.fn().mockResolvedValue([]),
  answerAsk: vi.fn(),
  approveApproval: vi.fn(),
  rejectApproval: vi.fn(),
}));
vi.mock('../../api/runs', () => ({
  getRun: vi.fn().mockImplementation(() => Promise.resolve(linkedRun)),
}));
vi.mock('../Layout', () => ({
  useWebSocketContext: () => ({ lastMessage: null, isConnected: false }),
}));

const mockedCreateKanbanItem = vi.mocked(createKanbanItem);
const mockedUpdateKanbanItem = vi.mocked(updateKanbanItem);
const mockedGetKanbanItem = vi.mocked(getKanbanItem);

const baseItem = (overrides: Partial<KanbanItem> = {}): KanbanItem => ({
  id: 'k-1',
  title: 'Card',
  description: null,
  status: 'TODO',
  priority: 'MEDIUM',
  assignee: null,
  labels: null,
  linkedRunId: null,
  linkedAgentId: null,
  agentTemplateId: null,
  lastError: null,
  pendingAskCount: null,
  approvalMode: 'AUTO',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  ...overrides,
});

const mkRun = (overrides: Partial<Run> = {}): Run => ({
  id: 'run-1',
  agentId: 'a-1',
  status: 'RUNNING',
  promptSeed: 'do it',
  maxIterations: 10,
  totalTokensUsed: 0,
  iterationCount: 1,
  errorMessage: null,
  finalOutput: null,
  createdAt: '2026-01-01T00:00:00Z',
  completedAt: null,
  approvalMode: 'ASK',
  ...overrides,
});

function ui() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(
    <QueryClientProvider client={qc}>
      <DrawerProvider>
        <MemoryRouter initialEntries={['/']}>
          <KanbanBoard />
          <TaskDrawer />
        </MemoryRouter>
      </DrawerProvider>
    </QueryClientProvider>,
  );
  return { ...utils, qc };
}

async function createNewItem(title: string) {
  fireEvent.click(await screen.findByRole('button', { name: /\+ new item/i }));
  await userEvent.type(screen.getByLabelText('Title *'), title);
  await userEvent.click(screen.getByRole('button', { name: 'Create in Todo' }));
  await waitFor(() => expect(mockedCreateKanbanItem).toHaveBeenCalled());
}

async function openDrawer(title: string) {
  fireEvent.click(await screen.findByRole('button', { name: `Open task ${title}` }));
  const drawer = document.querySelector('.drawer.open') as HTMLElement;
  expect(drawer).not.toBeNull();
  return drawer;
}

beforeEach(() => {
  vi.clearAllMocks();
  kanbanData = [];
  detailItem = baseItem();
  linkedRun = undefined;
  // A previous test may have frozen this mock to pin a cache write; the
  // module-level factory only runs once, so restore the reader here.
  mockedGetKanbanItem.mockImplementation(() => Promise.resolve(detailItem as KanbanItem));
});

describe('KanbanBoard / TaskDrawer approval mode', () => {
  it('stores AUTO on a new item and edits it before dispatch', async () => {
    kanbanData = [baseItem({ id: 'k-1', title: 'Card', approvalMode: 'AUTO' })];
    detailItem = kanbanData[0];
    ui();

    // New Item modal: AUTO is the default the card is created with.
    fireEvent.click(await screen.findByRole('button', { name: /\+ new item/i }));
    const createGroup = screen.getByRole('radiogroup', { name: 'Approval mode' });
    expect(within(createGroup).getByRole('radio', { name: /auto/i })).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await createNewItem('Card');
    expect(mockedCreateKanbanItem).toHaveBeenCalledWith(
      expect.objectContaining({ approvalMode: 'AUTO' }),
    );

    // Drawer edit before dispatch: changing the card calls the update API.
    const drawer = await openDrawer('Card');
    const editGroup = await within(drawer).findByRole('radiogroup', { name: 'Approval mode' });
    expect(within(editGroup).getByRole('radio', { name: /auto/i })).toBeChecked();
    fireEvent.click(within(editGroup).getByRole('radio', { name: /ask/i }));

    await waitFor(() =>
      expect(mockedUpdateKanbanItem).toHaveBeenCalledWith('k-1', { approvalMode: 'ASK' }),
    );
  });

  it('confirms FULL in the New Item modal before storing it', async () => {
    ui();
    fireEvent.click(await screen.findByRole('button', { name: /\+ new item/i }));
    const group = screen.getByRole('radiogroup', { name: 'Approval mode' });

    fireEvent.click(within(group).getByRole('radio', { name: /full/i }));
    const dialog = await screen.findByRole('dialog', { name: /full approval mode/i });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(within(group).getByRole('radio', { name: /auto/i })).toBeChecked();

    fireEvent.click(within(group).getByRole('radio', { name: /full/i }));
    const again = await screen.findByRole('dialog', { name: /full approval mode/i });
    fireEvent.click(within(again).getByRole('button', { name: 'Confirm' }));
    expect(within(group).getByRole('radio', { name: /full/i })).toBeChecked();

    await userEvent.type(screen.getByLabelText('Title *'), 'Full card');
    await userEvent.click(screen.getByRole('button', { name: 'Create in Todo' }));
    await waitFor(() =>
      expect(mockedCreateKanbanItem).toHaveBeenCalledWith(
        expect.objectContaining({ approvalMode: 'FULL' }),
      ),
    );
  });

  it('keeps the enriched ask fields when saving a mode returns the bare card', async () => {
    // The PUT answers with the bare entity (no pendingAskCount/runOutcome).
    // Replacing the cached GET payload with it would erase the open-ask count
    // and re-enable Approve on a card whose run is still waiting on a decision.
    const reviewCard = baseItem({
      id: 'k-1',
      title: 'Ask card',
      status: 'REVIEW',
      approvalMode: 'AUTO',
      pendingAskCount: 2,
      runOutcome: 'ACTIVE',
    });
    kanbanData = [reviewCard];
    detailItem = reviewCard;
    const bare = baseItem({
      id: 'k-1',
      title: 'Ask card',
      status: 'REVIEW',
      approvalMode: 'ASK',
    });
    mockedUpdateKanbanItem.mockResolvedValueOnce(bare);
    const { qc } = ui();

    const drawer = await openDrawer('Ask card');
    expect(within(drawer).getByRole('button', { name: 'Approve' })).toBeDisabled();
    const askRadio = await within(drawer).findByRole('radio', { name: /ask/i });

    // Freeze the post-save refetch: this test pins the cache write itself, and
    // an enriched refetch would otherwise paper over a replace-with-bare bug.
    mockedGetKanbanItem.mockImplementation(() => new Promise<KanbanItem>(() => {}));
    fireEvent.click(askRadio);

    await waitFor(() =>
      expect(qc.getQueryData<KanbanItem>(['kanban', 'item', 'k-1'])?.approvalMode).toBe('ASK'),
    );
    const cached = qc.getQueryData<KanbanItem>(['kanban', 'item', 'k-1']);
    expect(cached?.pendingAskCount).toBe(2);
    expect(cached?.runOutcome).toBe('ACTIVE');
    // The ask lock survives the save: Approve is still refused.
    expect(within(drawer).getByRole('button', { name: 'Approve' })).toBeDisabled();
  });

  it('requires a fresh FULL confirmation after the New Item modal is cancelled', async () => {
    // A confirmed FULL belongs to the composer session that confirmed it. If a
    // cancelled composer kept it, reopening would show FULL already checked —
    // bypassing the confirmation the next dispatch is supposed to require.
    ui();
    fireEvent.click(await screen.findByRole('button', { name: /\+ new item/i }));
    fireEvent.click(
      within(screen.getByRole('radiogroup', { name: 'Approval mode' })).getByRole('radio', {
        name: /full/i,
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: /full approval mode/i });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm' }));
    expect(
      within(screen.getByRole('radiogroup', { name: 'Approval mode' })).getByRole('radio', {
        name: /full/i,
      }),
    ).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    fireEvent.click(await screen.findByRole('button', { name: /\+ new item/i }));
    const reopened = screen.getByRole('radiogroup', { name: 'Approval mode' });
    expect(within(reopened).getByRole('radio', { name: /auto/i })).toBeChecked();

    // FULL still needs a fresh confirmation on the reopened composer.
    fireEvent.click(within(reopened).getByRole('radio', { name: /full/i }));
    expect(await screen.findByRole('dialog', { name: /full approval mode/i })).toBeInTheDocument();
  });

  it('locks the card mode after dispatch and reads the linked run mode', async () => {
    const dispatched = baseItem({
      id: 'k-1',
      title: 'Locked card',
      approvalMode: 'AUTO',
      linkedRunId: 'run-1',
    });
    kanbanData = [dispatched];
    detailItem = dispatched;
    linkedRun = mkRun({ approvalMode: 'ASK' });
    ui();

    // The card face flags the frozen mode.
    const face = await screen.findByTestId('card-approval-mode');
    expect(face).toHaveAttribute('data-locked', 'true');

    const drawer = await openDrawer('Locked card');
    // No editable control once a run was dispatched…
    expect(within(drawer).queryByRole('radiogroup')).toBeNull();
    // …and the badge follows the linked run's mode, not a drifting card value.
    const badge = await within(drawer).findByTitle(/approval mode: ask/i);
    expect(badge).toHaveAttribute('data-approval-mode', 'ASK');
    expect(mockedUpdateKanbanItem).not.toHaveBeenCalled();
  });
});
