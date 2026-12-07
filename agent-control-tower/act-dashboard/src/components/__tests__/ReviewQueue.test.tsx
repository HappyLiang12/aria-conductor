import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import ReviewQueue from '../ReviewQueue';
import client from '../../api/client';
import { OPERATOR_CSRF_HEADER, OPERATOR_SESSION_STORAGE_KEY } from '../../api/operatorSession';
import { formatTimestamp } from '../../utils/formatTime';
import { sanitizeTechnicalText, UUID_PATTERN } from '../../utils/reference';
import type { Approval } from '../../types';

vi.mock('../DiffPreview', () => ({ default: () => null }));

/** The 8-character mixed hex slice the pre-contract surfaces printed. */
const SHORT_ID_SLICE = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8}\b/i;

function stubClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  return writeText;
}

// ---------------------------------------------------------------------------
// Task 15 fix round 1 (I1): native permission asks reach this global pending
// surface too. It must render the normalized kind/expiry exactly like the
// Review panels, and its /decide calls must carry the operator session's CSRF
// header (the route is operator-only since Task 12).
// ---------------------------------------------------------------------------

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

/**
 * review-flow-ux Task 9: a card REVIEW_REQUEST carried its text in `content`
 * ("Run … completed (FAILED) - awaiting your review: …") while `reason` was
 * null. The backend no longer writes these rows (the default post-run sign-off
 * was removed); the shape stays pinned here so historical rows still render.
 */
const REVIEW_REQUEST_CONTENT =
  'Run 1234abcd completed (FAILED) - awaiting your review: Fix the flaky parser test';

function reviewRequestAsk(): Approval {
  return {
    id: 'a-review',
    runId: 'run-abc',
    toolCallId: null,
    status: 'PENDING',
    reason: null as unknown as string,
    requestedAt: '2026-09-22T11:55:00Z',
    decidedAt: null,
    expiresAt: NATIVE_ASK_EXPIRES_AT,
    askType: 'REVIEW_REQUEST',
    content: REVIEW_REQUEST_CONTENT,
  } as Approval;
}

/** A non-native ask with neither `content` nor `reason` (neutral-sentence corner). */
function bareAsk(): Approval {
  return {
    id: 'a-bare',
    runId: 'run-abc',
    toolCallId: null,
    status: 'PENDING',
    reason: null as unknown as string,
    requestedAt: '2026-09-22T11:55:00Z',
    decidedAt: null,
    expiresAt: NATIVE_ASK_EXPIRES_AT,
    askType: 'APPROVAL',
  } as Approval;
}

/** The shared axios adapter: serves the pending list and records every request. */
const originalAdapter = client.defaults.adapter;
const requests: InternalAxiosRequestConfig[] = [];

function serve(approvals: Approval[]) {
  requests.length = 0;
  client.defaults.adapter = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
    requests.push(config);
    if (config.method === 'get' && config.url === '/api/v1/approvals') {
      return { data: approvals, status: 200, statusText: 'OK', headers: {}, config };
    }
    if (config.method === 'post' && config.url?.startsWith('/api/v1/approvals/') && config.url.endsWith('/decide')) {
      const approvalId = config.url.split('/')[4];
      return {
        data: { approvalId, approved: true, status: 'processed' },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    }
    throw new Error(`unexpected request: ${config.method} ${config.url}`);
  };
}

function ui() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <ReviewQueue />
    </QueryClientProvider>,
  );
}

describe('ReviewQueue normalized native asks (Task 15 fix round 1)', () => {
  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();
    delete client.defaults.headers.common[OPERATOR_CSRF_HEADER];
  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();
    delete client.defaults.headers.common[OPERATOR_CSRF_HEADER];
  });

  it('renders the permission kind, tool, request and expiry of a native ask exactly as the panels do', async () => {
    serve([nativeAsk(), gateAsk()]);
    ui();

    expect(await screen.findByText('Native permission · NATIVE_TOOL')).toBeInTheDocument();
    expect(screen.getByText('tool write_file')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy request for permission request' })).toBeInTheDocument();
    expect(screen.queryByText('request req-42')).not.toBeInTheDocument();
    expect(
      screen.getByText(`expires ${formatTimestamp(NATIVE_ASK_EXPIRES_AT)}`),
    ).toBeInTheDocument();
    // A gate ask is non-native: review-flow-ux Task 9 labels such rows 'Review'.
    expect(screen.getByText('Review')).toBeInTheDocument();
  });

  it('carries the operator session CSRF header on the native ask decision', async () => {
    serve([nativeAsk()]);
    localStorage.setItem(
      OPERATOR_SESSION_STORAGE_KEY,
      JSON.stringify({
        csrfToken: 'csrf-fixture-token',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    );
    ui();
    await screen.findByText('Native permission · NATIVE_TOOL');

    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));

    await waitFor(() =>
      expect(requests.some((r) => r.url === '/api/v1/approvals/a-native/decide')).toBe(true),
    );
    const decide = requests.find((r) => r.url === '/api/v1/approvals/a-native/decide');
    expect(decide?.headers.get(OPERATOR_CSRF_HEADER)).toBe('csrf-fixture-token');
  });

  it('carries the operator session CSRF header on every decide, not only native asks', async () => {
    serve([gateAsk()]);
    localStorage.setItem(
      OPERATOR_SESSION_STORAGE_KEY,
      JSON.stringify({
        csrfToken: 'csrf-fixture-token',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    );
    ui();
    await screen.findByText('Review');

    await userEvent.click(screen.getByRole('button', { name: 'Deny' }));

    await waitFor(() =>
      expect(requests.some((r) => r.url === '/api/v1/approvals/a-gate/decide')).toBe(true),
    );
    const decide = requests.find((r) => r.url === '/api/v1/approvals/a-gate/decide');
    expect(decide?.headers.get(OPERATOR_CSRF_HEADER)).toBe('csrf-fixture-token');
  });
});

// ---------------------------------------------------------------------------
// review-flow-ux Task 9: non-native rows must tell the truth — an accurate
// 'Review' label and the ask content (a REVIEW_REQUEST's text lives in
// `content` with a null `reason`), never the generic null-reason fallback.
// Native permission rows keep their pill + facts rendering.
// ---------------------------------------------------------------------------

describe('ReviewQueue non-native rows (review-flow-ux Task 9)', () => {
  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();
    delete client.defaults.headers.common[OPERATOR_CSRF_HEADER];
  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();
    delete client.defaults.headers.common[OPERATOR_CSRF_HEADER];
  });

  it('renders a REVIEW_REQUEST row with its accurate label and ask content, not the stale fallback', async () => {
    serve([reviewRequestAsk()]);
    ui();

    expect(
      await screen.findByText(sanitizeTechnicalText(REVIEW_REQUEST_CONTENT)),
    ).toBeInTheDocument();
    // Main's sanitization contract plus the C warning-token chip.
    expect(screen.queryByText(/1234abcd/)).not.toBeInTheDocument();
    expect(screen.getByText('Review')).toHaveClass(
      'border-warning/40',
      'bg-warning/10',
      'text-warning',
    );
    expect(
      screen.queryByText('Awaiting human verification before tool execution proceeds.'),
    ).not.toBeInTheDocument();
  });

  it('keeps the native pill and facts but never prints the registration reason', async () => {
    serve([nativeAsk()]);
    ui();

    expect(await screen.findByText('Native permission · NATIVE_TOOL')).toBeInTheDocument();
    expect(screen.getByText('tool write_file')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy request for permission request' })).toBeInTheDocument();
    expect(screen.queryByText('request req-42')).not.toBeInTheDocument();
    expect(
      screen.getByText(`expires ${formatTimestamp(NATIVE_ASK_EXPIRES_AT)}`),
    ).toBeInTheDocument();
    // The correlation sentence (request + session) is diagnostics, not copy.
    expect(screen.queryByText(NATIVE_ASK_REASON)).not.toBeInTheDocument();
    expect(
      screen.getByText('Awaiting human verification before tool execution proceeds.'),
    ).toBeInTheDocument();
  });

  it('shows the neutral sentence when both content and reason are absent', async () => {
    serve([bareAsk()]);
    ui();

    expect(
      await screen.findByText('Review requested — open the run for context.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('Awaiting human verification before tool execution proceeds.'),
    ).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// No-id contract: production correlation is UUID-shaped. The queue must not
// print a request/session UUID or an 8-character id slice — the raw ids stay in
// the Copy request payload for debugging.
// ---------------------------------------------------------------------------

const REQUEST_UUID = '3f2a1b4c-5d6e-4f70-8a91-b2c3d4e5f607';
const SESSION_UUID = '9c8b7a65-4321-4def-8abc-0123456789ab';
const RUN_UUID = 'b4a1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c4d';

function nativeAskWithUuids(): Approval {
  return {
    ...nativeAsk(),
    reason:
      `Native permission request ${REQUEST_UUID} from session ${SESSION_UUID} for tool write_file (NATIVE_TOOL)`,
  } as Approval;
}

describe('ReviewQueue hides technical ids (no-id contract)', () => {
  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();
    delete client.defaults.headers.common[OPERATOR_CSRF_HEADER];
  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();
    delete client.defaults.headers.common[OPERATOR_CSRF_HEADER];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  });

  it('never renders the request or session UUID of a native permission ask', async () => {
    serve([nativeAskWithUuids()]);
    ui();

    expect(await screen.findByText('Native permission · NATIVE_TOOL')).toBeInTheDocument();
    expect(screen.getByText('tool write_file')).toBeInTheDocument();

    const visible = document.body.textContent ?? '';
    expect(visible).not.toMatch(UUID_PATTERN);
    expect(visible).not.toMatch(SHORT_ID_SLICE);
    expect(screen.queryByText(new RegExp(REQUEST_UUID))).not.toBeInTheDocument();
    expect(screen.queryByText(new RegExp(SESSION_UUID))).not.toBeInTheDocument();
    expect(screen.queryByText(/from session/)).not.toBeInTheDocument();
  });

  it('keeps the request UUID in the Copy request payload', async () => {
    const writeText = stubClipboard();
    serve([nativeAskWithUuids()]);
    ui();

    await userEvent.click(await screen.findByRole('button', { name: /copy request/i }));

    expect(writeText).toHaveBeenCalledTimes(1);
    const payload = writeText.mock.calls[0][0] as string;
    expect(payload).toContain(REQUEST_UUID);
    expect(screen.getByRole('button', { name: /copy request copied/i })).toBeInTheDocument();
    expect(document.body.textContent ?? '').not.toMatch(UUID_PATTERN);
  });

  it('strips a UUID run correlation from a REVIEW_REQUEST content', async () => {
    serve([
      {
        ...reviewRequestAsk(),
        content: `Run ${RUN_UUID} completed (FAILED) - awaiting your review: parser fix`,
      } as Approval,
    ]);
    ui();

    expect(
      await screen.findByText('Run completed (FAILED) - awaiting your review: parser fix'),
    ).toBeInTheDocument();
    const visible = document.body.textContent ?? '';
    expect(visible).not.toMatch(UUID_PATTERN);
    expect(visible).not.toMatch(SHORT_ID_SLICE);
    expect(screen.queryByText(/b4a1c2d3/)).not.toBeInTheDocument();
  });

  it('never prints a run id slice on a populated gate row', async () => {
    serve([{ ...gateAsk(), runId: RUN_UUID } as Approval]);
    ui();

    await screen.findByText('Review');
    expect(document.body.textContent ?? '').not.toMatch(UUID_PATTERN);
    expect(document.body.textContent ?? '').not.toMatch(SHORT_ID_SLICE);
  });
});

// ---------------------------------------------------------------------------
// Waiting-input (2026-10-05): a CLARIFICATION ask holds a run in WAITING_INPUT
// and is answered on the kanban card's decision panel (Answer & continue) or
// the run is finalized there — the backend refuses /decide on it with a 409.
// The queue row must point at that instead of rendering Approve/Deny buttons
// that can only fail; every other source keeps its decision buttons.
// ---------------------------------------------------------------------------

function clarificationAsk(): Approval {
  return {
    id: 'a-clarify',
    runId: 'run-abc',
    toolCallId: null,
    status: 'PENDING',
    reason: 'Which postgres version should I target for the migration?',
    requestedAt: '2026-09-22T11:55:00Z',
    decidedAt: null,
    expiresAt: NATIVE_ASK_EXPIRES_AT,
    askType: 'QUESTION',
    source: 'CLARIFICATION',
  } as Approval;
}

function legacyGateAsk(): Approval {
  return {
    id: 'a-legacy',
    runId: 'run-abc',
    toolCallId: 'tc-2',
    status: 'PENDING',
    reason: 'Task-level approval',
    requestedAt: '2026-09-22T11:55:00Z',
    decidedAt: null,
    expiresAt: NATIVE_ASK_EXPIRES_AT,
    askType: 'APPROVAL',
    source: 'LEGACY_GATE',
  } as Approval;
}

describe('ReviewQueue CLARIFICATION rows (waiting input)', () => {
  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();
    delete client.defaults.headers.common[OPERATOR_CSRF_HEADER];
  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();
    delete client.defaults.headers.common[OPERATOR_CSRF_HEADER];
  });

  it('replaces Approve/Deny with the answer-on-kanban hint for a CLARIFICATION ask', async () => {
    serve([clarificationAsk()]);
    ui();

    expect(await screen.findByText(/This ask is waiting on the run/)).toBeInTheDocument();
    expect(
      screen.getByText(/answer it on the kanban card \(Answer & continue\) or finalize the run from there\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('keeps Approve/Deny for a LEGACY_GATE ask', async () => {
    serve([legacyGateAsk()]);
    ui();

    expect(await screen.findByText('Review')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
  });

  it('still offers Approve/Deny next to the hint when a gate ask shares the queue', async () => {
    serve([clarificationAsk(), legacyGateAsk()]);
    ui();

    expect(await screen.findByText(/This ask is waiting on the run/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// F7 (SDD hardening): approval rows gain a nullable toolName + arguments from
// the bridge/api lanes. Render them when present (arguments redacted) and keep
// the row unchanged when they are null.
// ---------------------------------------------------------------------------

describe('ReviewQueue approval tool details (F7)', () => {
  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();
    delete client.defaults.headers.common[OPERATOR_CSRF_HEADER];
  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();
    delete client.defaults.headers.common[OPERATOR_CSRF_HEADER];
  });

  it('renders the tool name and the formatted, redacted arguments', async () => {
    serve([
      {
        ...gateAsk(),
        toolName: 'mcp__aria__instantiate_workflow_template',
        arguments: JSON.stringify({
          templateId: 'development-workflow',
          token: 'ghp_live_secret',
        }),
      } as Approval,
    ]);
    ui();

    expect(
      await screen.findByText('mcp__aria__instantiate_workflow_template'),
    ).toBeInTheDocument();
    const args = screen.getByTestId('approval-arguments');
    expect(args.textContent).toContain('"templateId": "development-workflow"');
    expect(args.textContent).toContain('"token": "***"');
    expect(screen.queryByText(/ghp_live_secret/)).not.toBeInTheDocument();
  });

  it('renders no arguments block for a row whose payload predates the fields', async () => {
    serve([gateAsk()]);
    ui();

    expect(await screen.findByText('Approval request')).toBeInTheDocument();
    // No run id is fabricated (or exposed) when the row carries none.
    expect(screen.queryByText(/run-abc/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('approval-arguments')).not.toBeInTheDocument();
    expect(screen.queryByText('Arguments (redacted)')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// T51: the API list is not guaranteed to carry every field. The release gate's
// minimal stub ({ id, status }) reached this render path, dereferenced the
// missing `runId` in `.slice()` inside the row `.map` and blanked the page.
// A missing run is shown as unknown — never a fabricated id, never a dropped row.
// ---------------------------------------------------------------------------

/** An approval exactly as a sparse API payload delivered it to the gate: id + status only. */
function sparseAsk(): Approval {
  return { id: 'a-sparse', status: 'PENDING' } as unknown as Approval;
}

describe('ReviewQueue sparse approval payloads (T51)', () => {
  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();
    delete client.defaults.headers.common[OPERATOR_CSRF_HEADER];
  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();
    delete client.defaults.headers.common[OPERATOR_CSRF_HEADER];
  });

  it('renders the row with an unknown run instead of throwing when runId is absent', async () => {
    serve([sparseAsk()]);
    ui();

    // The row must still render (counted, not silently dropped); no run id is
    // invented for the absent correlation.
    expect(await screen.findByText('Approval request')).toBeInTheDocument();
    expect(screen.getByText('· 1 pending')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
  });

  // Positive control: a fully populated approval renders without printing the run id.
  it('keeps the populated row identity human', async () => {
    serve([gateAsk()]);
    ui();

    expect(await screen.findByText('Approval request')).toBeInTheDocument();
    expect(screen.queryByText('run-abc')).not.toBeInTheDocument();
    expect(screen.queryByText('unknown')).not.toBeInTheDocument();
  });
});

// Wave 2 D2: the queue is a token Card surface; the `.panel`/`.qitem` hooks
// and the heading copy stay for the E2E specs and the operator.
describe('ReviewQueue token surface (Wave 2 D2)', () => {
  beforeEach(() => {
    requests.length = 0;
  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
  });

  it('renders the queue on a token card surface with its hooks intact', async () => {
    serve([gateAsk()]);
    ui();

    await screen.findByText('Review');
    const surface = document.querySelector('#panel-queue') as HTMLElement;
    expect(surface).not.toBeNull();
    expect(surface).toHaveClass('panel');
    expect(surface).toHaveAttribute('data-slot', 'card');
    expect(surface.querySelectorAll('.qitem')).toHaveLength(1);
    expect(screen.getByText('Review Queue')).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Task 37 / Item 6 (T35 audit row 13): approve and deny are operator-only, and a
// refusal used to render the api error message — the server's own text, or the
// generic "Approve failed." — with no notice and no remedy anywhere on the queue.
// ---------------------------------------------------------------------------

/** The shared adapter, with the decide route answering the given failure. */
function serveDecideFailure(approvals: Approval[], status: number, message: string) {
  requests.length = 0;
  client.defaults.adapter = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
    requests.push(config);
    if (config.method === 'get' && config.url === '/api/v1/approvals') {
      return { data: approvals, status: 200, statusText: 'OK', headers: {}, config };
    }
    throw Object.assign(new Error('request failed'), {
      response: { status, data: { message }, statusText: 'Refused', headers: {}, config },
    });
  };
}

describe('ReviewQueue operator refusals (Task 37)', () => {
  beforeEach(() => {
    requests.length = 0;
    localStorage.clear();
    delete client.defaults.headers.common[OPERATOR_CSRF_HEADER];
  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
    localStorage.clear();
    delete client.defaults.headers.common[OPERATOR_CSRF_HEADER];
  });

  it('renders the operator notice for a refused approve, not the server text', async () => {
    serveDecideFailure([gateAsk()], 403, 'REVIEW_RAW_SERVER_TEXT');
    ui();

    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    const notice = await screen.findByTestId('operator-session-notice');
    expect(notice).toHaveTextContent(/approving the ask is operator-only/i);
    expect(notice).toHaveTextContent(/loopback requests are the operator automatically/i);
    expect(screen.queryByText(/REVIEW_RAW_SERVER_TEXT/)).not.toBeInTheDocument();
    expect(screen.queryByText('Approve failed.')).not.toBeInTheDocument();
  });

  it('names denying for a refused deny', async () => {
    serveDecideFailure([gateAsk()], 401, 'REVIEW_RAW_SERVER_TEXT');
    ui();

    await userEvent.click(await screen.findByRole('button', { name: 'Deny' }));

    expect(await screen.findByTestId('operator-session-notice'))
      .toHaveTextContent(/denying the ask is operator-only/i);
  });

  // Positive control: a 500 is a fault, not an authority problem.
  it('keeps the server text and no notice for a 500 approve', async () => {
    serveDecideFailure([gateAsk()], 500, 'approval store unavailable');
    ui();

    await userEvent.click(await screen.findByRole('button', { name: 'Approve' }));

    expect(await screen.findByText('approval store unavailable')).toBeInTheDocument();
    expect(screen.queryByTestId('operator-session-notice')).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Task 07 (C migration): the queue at the C component scale. The `#panel-queue`,
// `.panel` and `.qitem` hooks stay (the queue is shared with Chat and the Ops
// page's stylesheet), but the surface itself must read at C: 14/22 heading,
// body-scale rows and wrapping long evidence.
// ---------------------------------------------------------------------------

describe('ReviewQueue C reading scale (Task 07)', () => {
  beforeEach(() => {
    requests.length = 0;
  });

  afterEach(() => {
    client.defaults.adapter = originalAdapter;
  });

  it('renders the queue heading at 14/22 sentence case and the rows at body scale', async () => {
    serve([gateAsk()]);
    ui();

    await screen.findByText('Review');
    const heading = screen.getByRole('heading', { name: /review queue/i });
    expect(heading).toHaveClass('text-[14px]', 'leading-[22px]', 'normal-case');

    const row = document.querySelector('.qitem') as HTMLElement;
    expect(row).toHaveClass('rounded-md', 'p-3');

    const title = document.querySelector('.qitem .ttl') as HTMLElement;
    expect(title).toHaveClass('text-sm', 'leading-[22px]', 'break-words');

    const reason = document.querySelector('.qitem .desc') as HTMLElement;
    expect(reason).toHaveClass('text-sm', 'leading-[22px]', 'break-words');
  });

  it('wraps long tool names and reasons instead of truncating them', async () => {
    const longTool = `mcp__aria__${'x'.repeat(120)}`;
    serve([
      {
        ...gateAsk(),
        toolName: longTool,
        content: `Investigate the ${'long-unbroken-token-'.repeat(16)}tail marker`,
      } as Approval,
    ]);
    ui();

    expect(await screen.findByText(/tail marker/)).toBeInTheDocument();
    const title = document.querySelector('.qitem .ttl') as HTMLElement;
    expect(title).toHaveClass('break-words');
    expect(title).not.toHaveClass('truncate');
    expect(title.textContent).toContain(longTool);
  });

  // Task 07 fix: a real native tool can be one unbroken `mcp__…` token. The
  // wrapping guarantee must live on the flex ITEM (the fact value), not only on
  // the parent `flex-wrap`: without `min-w-0` the item cannot shrink below its
  // content and without `overflow-wrap: anywhere` the token cannot break. jsdom
  // does no layout, so the painted overflow stays a browser-only check; here we
  // pin the class/structure that makes the browser wrap it.
  it('puts the wrapping guarantee on the native tool fact itself for an unbroken mcp__ name', async () => {
    const longTool = `mcp__aria__${'x'.repeat(90)}`;
    serve([
      {
        ...nativeAsk(),
        id: 'a-native-long',
        reason: `Native permission request req-77 from session sess-9 for tool ${longTool} (NATIVE_TOOL)`,
      } as Approval,
    ]);
    ui();

    const toolFact = await screen.findByText(new RegExp(`^tool ${longTool}$`));
    // The value is a flex item that can shrink and break anywhere…
    expect(toolFact).toHaveClass('min-w-0', 'wrap-anywhere');
    // …and it renders the full token in the DOM (never truncated).
    expect(toolFact.textContent).toBe(`tool ${longTool}`);
    expect(toolFact).not.toHaveClass('truncate');
    // Structure: the fact sits inside the wrapping facts row, so the shrink +
    // anywhere-break pair is what keeps an unbroken name inside the row.
    expect(toolFact.parentElement).toHaveClass('flex', 'flex-wrap');
  });

  it('keeps a native permission row individually decidable with no batch control', async () => {
    serve([nativeAsk()]);
    ui();

    await screen.findByText('Native permission · NATIVE_TOOL');
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /approve all/i })).toBeNull();
    expect(screen.queryByText(/allow all/i)).not.toBeInTheDocument();
  });
});
