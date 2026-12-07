import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DecisionPanel, ReviewResultView, ShortApprovalView } from '../ReviewPanels';
import { formatTimestamp } from '../../utils/formatTime';
import type { Approval, KanbanItem } from '../../types';

vi.mock('../../api/kanban', () => ({
  transitionKanbanItem: vi.fn(),
}));
vi.mock('../../api/approvals', () => ({
  answerAsk: vi.fn(),
  approveApproval: vi.fn(),
  rejectApproval: vi.fn(),
  finalizeRun: vi.fn(),
}));

import { transitionKanbanItem } from '../../api/kanban';
import { approveApproval, rejectApproval, answerAsk, finalizeRun } from '../../api/approvals';

const mockedTransition = vi.mocked(transitionKanbanItem);
const mockedApprove = vi.mocked(approveApproval);
const mockedReject = vi.mocked(rejectApproval);
const mockedAnswer = vi.mocked(answerAsk);
const mockedFinalize = vi.mocked(finalizeRun);

const item = { id: 'k-1', title: 'add CSV export', status: 'REVIEW', assignee: 'dev-agent', linkedRunId: 'run-abc', runOutcome: 'COMPLETED' } as KanbanItem;

beforeEach(() => vi.clearAllMocks());

// The panels own their mutations, so they need a QueryClient context — same
// provider pattern as the component test suites.
function makeClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

function renderPanel(ui: ReactElement, qc: QueryClient = makeClient()) {
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe('DecisionPanel', () => {
  it('renders the decision zone on a token surface while keeping the region name', () => {
    renderPanel(<DecisionPanel item={item} pendingAsks={[gateAsk()]} />);
    const zone = screen.getByRole('region', { name: 'Decision panel' });
    expect(zone).toHaveClass('decision-zone');
    expect(zone.querySelector('[data-slot="card"]')).not.toBeNull();
  });

  it('names the answer box without the ask id when no question text exists', () => {
    const askId = '9f8e7d6c-5b4a-4938-a271-0f1e2d3c4b5a';
    renderPanel(<DecisionPanel item={item} pendingAsks={[
      { id: askId, askType: 'APPROVAL', status: 'PENDING' } as Approval,
    ]} />);

    expect(screen.getByLabelText('Answer decision')).toBeInTheDocument();
    expect(screen.queryByLabelText(new RegExp(askId))).toBeNull();
    expect(screen.queryByLabelText(new RegExp(askId.slice(0, 8)))).toBeNull();
  });

  it('renders each pending ask and routes gate asks to /decide endpoints', async () => {
    mockedApprove.mockResolvedValue({ approvalId: 'a1', approved: true, status: 'processed' });
    renderPanel(<DecisionPanel item={item} pendingAsks={[
      { id: 'a1', askType: 'APPROVAL', content: 'spec v2', status: 'PENDING' } as Approval,
      { id: 'a2', askType: 'QUESTION', content: 'BOM?', status: 'PENDING' } as Approval,
    ]} />);
    await userEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]);
    await waitFor(() => expect(mockedApprove).toHaveBeenCalledWith('a1', undefined));
    await userEvent.click(screen.getAllByRole('button', { name: 'Approve' })[1]);
    await waitFor(() => expect(mockedAnswer).toHaveBeenCalledWith('a2', expect.objectContaining({ approved: true })));
    expect(mockedReject).not.toHaveBeenCalled();
  });

  it('exposes the zone as a decision region for assistive tech', () => {
    renderPanel(<DecisionPanel item={item} pendingAsks={[]} />);
    expect(screen.getByRole('region', { name: 'Decision panel' })).toBeInTheDocument();
  });

  it('Request changes sends the card back to TODO with the typed feedback', async () => {
    mockedTransition.mockResolvedValue({ ...item, status: 'TODO' });
    renderPanel(<DecisionPanel item={item} pendingAsks={[
      { id: 'a1', askType: 'APPROVAL', content: 'spec v2', status: 'PENDING' } as Approval,
    ]} />);
    await userEvent.type(screen.getByLabelText('Request-changes feedback'), 'redo the export');
    await userEvent.click(screen.getByRole('button', { name: /request changes/i }));
    await waitFor(() =>
      expect(mockedTransition).toHaveBeenCalledWith('k-1', { status: 'TODO', feedback: 'redo the export' }),
    );
  });

  it('disables mutation buttons while a resolution is pending', async () => {
    mockedApprove.mockReturnValue(new Promise(() => {}));
    renderPanel(<DecisionPanel item={item} pendingAsks={[
      { id: 'a1', askType: 'APPROVAL', content: 'spec v2', status: 'PENDING' } as Approval,
    ]} />);
    const approve = screen.getAllByRole('button', { name: 'Approve' })[0];
    await userEvent.click(approve);
    expect(approve).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /approve all/i })).toBeDisabled();
    // The card-level request-changes mutation is independent of ask resolution.
    expect(screen.getByRole('button', { name: /request changes/i })).toBeEnabled();
  });

  it('shows an error message when an approval is rejected', async () => {
    mockedApprove.mockRejectedValue(new Error('boom'));
    renderPanel(<DecisionPanel item={item} pendingAsks={[
      { id: 'a1', askType: 'APPROVAL', content: 'spec v2', status: 'PENDING' } as Approval,
    ]} />);
    await userEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]);
    expect(await screen.findByText('Action rejected — please retry.')).toBeInTheDocument();
  });

  // Task 35: a refused decision names the one remedy that can work. The panel
  // keeps its own sentence structure (the server's wording, "nothing was
  // decided") but the remedy clause is the shared constant, not a reload.
  it('names the remedy that can work when the operator session is refused', async () => {
    mockedApprove.mockRejectedValue({
      response: { status: 403, data: { message: 'Operator session required' } },
    });
    renderPanel(<DecisionPanel item={item} pendingAsks={[
      { id: 'a1', askType: 'APPROVAL', content: 'spec v2', status: 'PENDING' } as Approval,
    ]} />);

    await userEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]);

    const refusal = await screen.findByText(/Approvals are operator-only/i);
    expect(refusal).toHaveTextContent(/open the dashboard on the machine that runs the backend/i);
    expect(refusal).toHaveTextContent(/nothing was decided by the refused call/i);
    expect(refusal).not.toHaveTextContent(/reload the page and retry/i);
    expect(refusal).not.toHaveTextContent(/reload and try again/i);
  });

  it('resolving an ask also invalidates the kanban-items cache', async () => {
    mockedApprove.mockResolvedValue({ approvalId: 'a1', approved: true, status: 'processed' });
    const qc = makeClient();
    const invalidateSpy = vi.spyOn(qc, 'invalidateQueries');
    renderPanel(<DecisionPanel item={item} pendingAsks={[
      { id: 'a1', askType: 'APPROVAL', content: 'spec v2', status: 'PENDING' } as Approval,
    ]} />, qc);
    await userEvent.click(screen.getAllByRole('button', { name: 'Approve' })[0]);
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['kanban'] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['kanban-items'] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['approvals'] });
      // Resolving changes run state too (approve resumes, an answer wakes a
      // WAITING_INPUT run) — symmetry with the finalize mutation.
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['runs'] });
    });
  });
});

// ---------------------------------------------------------------------------
// Task 15: normalized native permission asks (kind + expiry) and batch safety.
// ---------------------------------------------------------------------------

/** The normalized correlation the backend registers for a native ask
 *  (PermissionCoordinator.registrationReason: target = NATIVE_TOOL). */
const NATIVE_ASK_REASON =
  'Native permission request req-42 from session sess-7 for tool write_file (NATIVE_TOOL)';
const NATIVE_ASK_EXPIRES_AT = '2026-09-22T12:05:00Z';

function nativeAsk(): Approval {
  return {
    id: 'a-native',
    runId: 'run-abc',
    toolCallId: null,
    status: 'PENDING',
    reason: NATIVE_ASK_REASON,
    requestedAt: '2026-09-22T11:55:00Z',
    decidedAt: null,
    expiresAt: NATIVE_ASK_EXPIRES_AT,
    askType: 'APPROVAL',
  } as Approval;
}

function gateAsk(): Approval {
  return {
    id: 'a-gate',
    runId: 'run-abc',
    toolCallId: 'tc-1',
    status: 'PENDING',
    reason: 'Task-level approval',
    requestedAt: '2026-09-22T11:55:00Z',
    decidedAt: null,
    expiresAt: NATIVE_ASK_EXPIRES_AT,
    askType: 'APPROVAL',
  } as Approval;
}

describe('DecisionPanel normalized asks (Task 15)', () => {
  it('renders the permission kind and the expiry of a normalized native ask', () => {
    renderPanel(<DecisionPanel item={item} pendingAsks={[nativeAsk()]} />);
    expect(screen.getByText('Native permission · NATIVE_TOOL')).toBeInTheDocument();
    expect(screen.getByText('tool write_file')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy request for permission request' })).toBeInTheDocument();
    expect(screen.queryByText('request req-42')).not.toBeInTheDocument();
    expect(screen.getByText(`expires ${formatTimestamp(NATIVE_ASK_EXPIRES_AT)}`)).toBeInTheDocument();
  });

  it('never routes a native permission ask through the batch approval', async () => {
    mockedApprove.mockResolvedValue({ approvalId: 'a-gate', approved: true, status: 'processed' });
    renderPanel(<DecisionPanel item={item} pendingAsks={[gateAsk(), nativeAsk()]} />);

    expect(
      screen.getByText(
        '1 native permission ask not included in Approve all: each is an allow-once decision and must be resolved individually.',
      ),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /approve all/i }));
    await waitFor(() => expect(mockedApprove).toHaveBeenCalledTimes(1));
    expect(mockedApprove).toHaveBeenCalledWith('a-gate', undefined);
    expect(mockedApprove).not.toHaveBeenCalledWith('a-native', undefined);

    // The native ask stays individually decidable (allow-once through /decide).
    await userEvent.click(screen.getAllByRole('button', { name: 'Approve' })[1]);
    await waitFor(() => expect(mockedApprove).toHaveBeenCalledTimes(2));
    expect(mockedApprove).toHaveBeenLastCalledWith('a-native', undefined);
  });

  it('leaves a shared reason that is not a normalized correlation as a gate approval', () => {
    renderPanel(<DecisionPanel item={item} pendingAsks={[
      { ...gateAsk(), reason: 'Native permission request text without the correlation' } as Approval,
    ]} />);
    expect(screen.getByText('TOOL_CALL')).toBeInTheDocument();
    expect(screen.queryByText('Native permission · NATIVE_TOOL')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Task 6: batch copy states the count and what each action does.
// ---------------------------------------------------------------------------

describe('DecisionPanel batch copy (Task 6)', () => {
  it('states the batch count in the Approve-all label', () => {
    renderPanel(<DecisionPanel item={item} pendingAsks={[gateAsk(), { ...gateAsk(), id: 'a-gate-2' } as Approval]} />);
    const approveAll = screen.getByRole('button', { name: '✓ Approve all (2)' });
    expect(approveAll).toBeInTheDocument();
    expect(approveAll).toHaveAttribute('title', 'Approve 2 eligible asks at once');
  });

  it('counts only gate asks and still discloses the excluded native permission ask', () => {
    renderPanel(<DecisionPanel item={item} pendingAsks={[gateAsk(), nativeAsk()]} />);
    expect(screen.getByRole('button', { name: '✓ Approve all (1)' })).toBeInTheDocument();
    expect(
      screen.getByText(/1 native permission ask not included in Approve all/),
    ).toBeInTheDocument();
  });

  it('states that Request changes starts one fresh run', () => {
    renderPanel(<DecisionPanel item={item} pendingAsks={[gateAsk()]} />);
    expect(screen.getByRole('button', { name: /request changes \(starts 1 fresh run\)/i })).toBeInTheDocument();
  });
});

describe('ReviewResultView (result cards carry no decision controls)', () => {
  it('renders no Approve/Deny/Request-changes controls', () => {
    renderPanel(<ReviewResultView item={item} />);
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deny' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /request changes/i })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Request-changes feedback')).not.toBeInTheDocument();
  });
});

describe('ReviewResultView', () => {
  it('shows the run summary as a result region, never a decision region', () => {
    renderPanel(<ReviewResultView item={item} />);
    expect(screen.getByText(/Run completed/i)).toBeInTheDocument();
    expect(screen.getByText(/dev-agent/)).toBeInTheDocument();
    // The run id stays behind Copy reference.
    expect(screen.queryByText(/run-abc/)).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Result summary' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Decision panel' })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Task 7: the REVIEW card's linked-run outcome — chip + honest copy.
// ---------------------------------------------------------------------------

describe('ReviewResultView run outcome (Task 7)', () => {
  it('renders the red failed chip and the rework copy — never the completion claim', () => {
    renderPanel(<ReviewResultView item={{ ...item, runOutcome: 'FAILED' }} />);
    expect(screen.getByText('FAILED')).toHaveClass('pill', 'risk');
    expect(screen.getByText('Run failed — rework or accept')).toBeInTheDocument();
    expect(screen.queryByText(/Run completed/i)).not.toBeInTheDocument();
  });

  it('renders the green completed chip with the result copy', () => {
    renderPanel(<ReviewResultView item={{ ...item, runOutcome: 'COMPLETED' }} />);
    expect(screen.getByText('COMPLETED')).toHaveClass('pill', 'ok');
    expect(screen.getByText('Run completed — result')).toBeInTheDocument();
  });

  it('renders the active chip and in-progress copy while the run is still going', () => {
    renderPanel(<ReviewResultView item={{ ...item, runOutcome: 'ACTIVE' }} />);
    expect(screen.getByText('ACTIVE')).toHaveClass('pill');
    expect(screen.getByText('Run still in progress')).toBeInTheDocument();
    expect(screen.queryByText(/Run completed/i)).not.toBeInTheDocument();
  });

  it('renders the dim cancelled chip and the cancelled copy', () => {
    renderPanel(<ReviewResultView item={{ ...item, runOutcome: 'CANCELLED' }} />);
    expect(screen.getByText('CANCELLED')).toHaveClass('pill', 'dim');
    expect(screen.getByText('Run cancelled')).toBeInTheDocument();
    expect(screen.queryByText(/Run completed/i)).not.toBeInTheDocument();
  });

  it('claims nothing for a null outcome: no chip, no completion copy', () => {
    renderPanel(<ReviewResultView item={{ ...item, runOutcome: null }} />);
    expect(screen.queryByText(/Run completed/i)).not.toBeInTheDocument();
    expect(screen.queryByText('COMPLETED')).not.toBeInTheDocument();
    expect(screen.queryByText('FAILED')).not.toBeInTheDocument();
    expect(screen.getByText('Result')).toBeInTheDocument();
  });

  it('claims nothing for an UNKNOWN outcome: no chip, no completion copy', () => {
    renderPanel(<ReviewResultView item={{ ...item, runOutcome: 'UNKNOWN' }} />);
    expect(screen.queryByText(/Run completed/i)).not.toBeInTheDocument();
    expect(screen.queryByText('UNKNOWN')).not.toBeInTheDocument();
    expect(screen.getByText('Result')).toBeInTheDocument();
  });

  // D3: manual sign-off is gone, and a result with no run has no agent claim to
  // make either. The surface states the neutral facts ("Result", "No linked
  // run") instead of "Unknown agent" and never implies a sign-off step.
  it('states neutral Result / No linked run for a result with no linked run', () => {
    renderPanel(
      <ReviewResultView
        item={{ ...item, linkedRunId: null, assignee: null, runOutcome: null } as KanbanItem}
      />,
    );

    expect(screen.getByText('Result')).toBeInTheDocument();
    expect(screen.getByText(/No linked run/)).toBeInTheDocument();
    expect(screen.queryByText(/Unknown agent/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Awaiting sign-off/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deny' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /request changes/i })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Waiting-input (2026-10-05): a CLARIFICATION ask holds a run in WAITING_INPUT
// and is answered, never approved/denied — Answer & continue (routes through
// /answer, the Task 7 contract) + Finalize (POST /runs/{id}/finalize), and it
// is excluded from the Approve-all batch like native permission asks.
// ---------------------------------------------------------------------------

function clarificationAsk(overrides: Partial<Approval> = {}): Approval {
  return {
    id: 'a1',
    runId: 'r1',
    toolCallId: null,
    status: 'PENDING',
    reason: 'Which database should the migration target?',
    requestedAt: '2026-10-05T10:00:00Z',
    decidedAt: null,
    expiresAt: null,
    askType: 'QUESTION',
    content: 'Which database should the migration target?',
    source: 'CLARIFICATION',
    ...overrides,
  } as Approval;
}

// ---------------------------------------------------------------------------
// F7 (SDD hardening): the bridge/api lanes add a nullable `toolName` and
// `arguments` to an approval. The drawer's decision panel must render both when
// present (arguments pretty-printed and redacted) and claim nothing when absent.
// ---------------------------------------------------------------------------

describe('DecisionPanel approval tool details (F7)', () => {
  it('renders the tool name and the formatted, redacted arguments when present', () => {
    renderPanel(
      <DecisionPanel
        item={item}
        pendingAsks={[
          {
            ...gateAsk(),
            toolName: 'mcp__aria__instantiate_workflow_template',
            arguments: JSON.stringify({
              templateId: 'development-workflow',
              token: 'ghp_live_secret',
            }),
          } as Approval,
        ]}
      />,
    );

    expect(screen.getByText('tool mcp__aria__instantiate_workflow_template')).toBeInTheDocument();
    const args = screen.getByTestId('approval-arguments');
    expect(args.textContent).toContain('"templateId": "development-workflow"');
    expect(args.textContent).toContain('"token": "***"');
    expect(args.textContent).not.toContain('ghp_live_secret');
  });

  it('renders no tool-details block for an approval without them (null-safe)', () => {
    renderPanel(<DecisionPanel item={item} pendingAsks={[gateAsk()]} />);

    expect(screen.queryByTestId('approval-arguments')).not.toBeInTheDocument();
    expect(screen.queryByText(/^tool /)).not.toBeInTheDocument();
    expect(screen.queryByText('Arguments (redacted)')).not.toBeInTheDocument();
  });
});

describe('DecisionPanel CLARIFICATION asks (waiting input)', () => {
  it('renders Answer & continue + Finalize instead of Approve/Deny', () => {
    renderPanel(<DecisionPanel item={{ id: 'c1' } as KanbanItem} pendingAsks={[clarificationAsk()]} />);
    expect(screen.getByRole('button', { name: /answer & continue/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /finalize/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('Answer & continue stays disabled until the answer is non-blank, then routes through answerAsk', async () => {
    mockedAnswer.mockResolvedValue(clarificationAsk({ status: 'APPROVED' }));
    renderPanel(<DecisionPanel item={{ id: 'c1' } as KanbanItem} pendingAsks={[clarificationAsk()]} />);
    const answerButton = screen.getByRole('button', { name: /answer & continue/i });
    expect(answerButton).toBeDisabled();
    // Finalize never requires an answer.
    expect(screen.getByRole('button', { name: /finalize/i })).toBeEnabled();
    await userEvent.type(
      screen.getByLabelText('Answer: Which database should the migration target?'),
      'postgres',
    );
    // The answer box names the question, never the ask id.
    expect(screen.queryByLabelText(/a1/)).toBeNull();
    expect(answerButton).toBeEnabled();
    await userEvent.click(answerButton);
    await waitFor(() =>
      expect(mockedAnswer).toHaveBeenCalledWith('a1', { approved: true, answer: 'postgres' }),
    );
    expect(mockedApprove).not.toHaveBeenCalled();
  });

  it('Finalize never requires an answer and calls finalizeRun with the ask runId', async () => {
    mockedFinalize.mockResolvedValue(undefined);
    renderPanel(<DecisionPanel item={{ id: 'c1' } as KanbanItem} pendingAsks={[clarificationAsk()]} />);
    await userEvent.click(screen.getByRole('button', { name: /finalize/i }));
    await waitFor(() => expect(mockedFinalize).toHaveBeenCalledWith('r1'));
    expect(mockedAnswer).not.toHaveBeenCalled();
  });

  it('excludes CLARIFICATION asks from the Approve-all batch', async () => {
    mockedApprove.mockResolvedValue({ approvalId: 'a-gate', approved: true, status: 'processed' });
    renderPanel(
      <DecisionPanel item={{ id: 'c1' } as KanbanItem} pendingAsks={[gateAsk(), clarificationAsk()]} />,
    );
    await userEvent.click(screen.getByRole('button', { name: /approve all/i }));
    await waitFor(() => expect(mockedApprove).toHaveBeenCalledTimes(1));
    expect(mockedApprove).toHaveBeenCalledWith('a-gate', undefined);
    expect(mockedAnswer).not.toHaveBeenCalled();
  });

  it('surfaces a retry error when finalize is rejected', async () => {
    mockedFinalize.mockRejectedValue(new Error('boom'));
    renderPanel(<DecisionPanel item={{ id: 'c1' } as KanbanItem} pendingAsks={[clarificationAsk()]} />);
    await userEvent.click(screen.getByRole('button', { name: /finalize/i }));
    expect(await screen.findByText('Finalize rejected — please retry.')).toBeInTheDocument();
  });

  // Task 41 m4: Finalize is not operator-gated, so the only refusal it can
  // receive is RunController's cross-site 403 `{error: <marker>}` — the panel
  // used to print the bare marker with no remedy. The cross-site notice names
  // the action that was actually refused (finalizing, not approving).
  it('gives the cross-site remedy when finalize is refused for its origin', async () => {
    mockedFinalize.mockRejectedValue({
      response: { status: 403, data: { error: 'Cross-origin operator mutation rejected' } },
    });
    renderPanel(<DecisionPanel item={{ id: 'c1' } as KanbanItem} pendingAsks={[clarificationAsk()]} />);

    await userEvent.click(screen.getByRole('button', { name: /finalize/i }));

    const refusal = await screen.findByText(/refused as a cross-site request/i);
    expect(refusal).toHaveTextContent(/finalizing this run/i);
    expect(refusal).toHaveTextContent(/origin the backend trusts/i);
    expect(refusal).toHaveTextContent(/not a missing operator session/i);
    // Neither the bare server marker nor the generic retry line survives.
    expect(screen.queryByText(/Cross-origin operator mutation rejected/)).not.toBeInTheDocument();
    expect(screen.queryByText('Finalize rejected — please retry.')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Task 07 (C migration): the decision zone body at the C reading scale, with
// draft-safe mutations. Geometry is asserted as emitted class names because
// vitest runs jsdom without the global stylesheet; the computed paint is a
// browser/coordinator gate.
// ---------------------------------------------------------------------------

describe('DecisionPanel C decision scale (Task 07)', () => {
  it('renders the major decision title at 18/26 and the ask body at 14/22', () => {
    renderPanel(<DecisionPanel item={item} pendingAsks={[gateAsk()]} />);
    const zone = screen.getByRole('region', { name: 'Decision panel' });

    const title = zone.querySelector('.dz-title') as HTMLElement;
    expect(title).toHaveClass('text-[18px]!', 'leading-[26px]!');

    const question = zone.querySelector('.ask-q') as HTMLElement;
    expect(question).toHaveClass('text-sm', 'leading-[22px]', 'break-words');
    expect(question).not.toHaveClass('truncate');

    const surface = zone.querySelector('.ask-card') as HTMLElement;
    expect(surface).toHaveClass('rounded-md', 'p-3');
  });

  it('keeps every decision control a native button so the 44px touch rule applies', () => {
    renderPanel(
      <DecisionPanel item={item} pendingAsks={[gateAsk(), clarificationAsk()]} />,
    );
    const zone = screen.getByRole('region', { name: 'Decision panel' });
    const native = zone.querySelectorAll('button');
    const anyRole = zone.querySelectorAll('button, [role="button"]');
    expect(native.length).toBeGreaterThan(0);
    expect(anyRole).toHaveLength(native.length);
  });

  it('wraps long ask text instead of clipping it', () => {
    const long = `Investigate the ${'x'.repeat(100)} tail marker`;
    renderPanel(
      <DecisionPanel
        item={item}
        pendingAsks={[{ ...gateAsk(), content: long, reason: long } as Approval]}
      />,
    );
    const question = document.querySelector('.ask-card .ask-q') as HTMLElement;
    expect(question.textContent).toContain('tail marker');
    expect(question).toHaveClass('break-words');
    expect(question).not.toHaveClass('truncate');
  });

  it('disables the batch entirely when only native asks remain', () => {
    renderPanel(<DecisionPanel item={item} pendingAsks={[nativeAsk()]} />);
    expect(screen.getByRole('button', { name: '✓ Approve all (0)' })).toBeDisabled();
  });
});

describe('DecisionPanel declined mutations (Task 07)', () => {
  it('dispatches the request-changes move but keeps the reason and re-enables it when refused', async () => {
    mockedTransition.mockRejectedValue(new Error('boom'));
    renderPanel(<DecisionPanel item={item} pendingAsks={[gateAsk()]} />);

    const box = screen.getByLabelText('Request-changes feedback') as HTMLTextAreaElement;
    await userEvent.type(box, 'redo the export');
    await userEvent.click(screen.getByRole('button', { name: /request changes/i }));

    expect(
      await screen.findByText('Request changes failed — the card is unchanged.'),
    ).toBeInTheDocument();
    // The move was genuinely attempted (the action transition fired, so a
    // success path is reachable) but the refusal kept the draft and the error;
    // the draft is the observable success/decline discriminator — it survives a
    // refusal and only clears in onSuccess.
    expect(mockedTransition).toHaveBeenCalledWith('k-1', {
      status: 'TODO',
      feedback: 'redo the export',
    });
    expect(box).toHaveValue('redo the export');
    // The action is retryable rather than stuck pending.
    expect(screen.getByRole('button', { name: /request changes/i })).toBeEnabled();
  });
});

describe('ShortApprovalView declined mutations (Task 07)', () => {
  it('keeps the reason after a declined move and clears it only after success', async () => {
    mockedTransition
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue({ ...item, status: 'TODO' });
    renderPanel(<ShortApprovalView item={item} />);

    const box = screen.getByLabelText('Request-changes feedback') as HTMLTextAreaElement;
    await userEvent.type(box, 'use streaming');
    await userEvent.click(screen.getByRole('button', { name: /request changes/i }));

    expect(await screen.findByText('Move failed — the card is unchanged.')).toBeInTheDocument();
    expect(box).toHaveValue('use streaming');

    await userEvent.click(screen.getByRole('button', { name: /request changes/i }));
    await waitFor(() => expect(box).toHaveValue(''));
    expect(mockedTransition).toHaveBeenLastCalledWith('k-1', {
      status: 'TODO',
      feedback: 'use streaming',
    });
  });

  it('does not offer a second move while one is pending', async () => {
    let resolveMove!: (value: KanbanItem) => void;
    mockedTransition.mockReturnValue(
      new Promise<KanbanItem>((resolve) => {
        resolveMove = resolve;
      }),
    );
    renderPanel(<ShortApprovalView item={item} />);

    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));

    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /request changes/i })).toBeDisabled();

    await act(async () => {
      resolveMove(item);
    });
  });

  it('renders the quick-decision title at 18/26', () => {
    renderPanel(<ShortApprovalView item={item} />);
    const title = document.querySelector('.short-view .dz-title') as HTMLElement;
    expect(title).toHaveClass('text-[18px]!', 'leading-[26px]!');
  });
});
