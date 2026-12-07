import { test, expect, type Page } from '@playwright/test';

/**
 * C authority seams — cross-surface approval/review contracts (QA-owned file).
 *
 * The migration plan's `e2e/ui-c-governance-seams.spec.ts` row names the cases
 * this file must actually execute:
 *   native options vs boolean approval, clarification, external settlement,
 *   per-item busy states, correct selected record and read-only result boundary.
 *
 * Data model: deterministic route fixtures, the same `page.route('**\/api/v1/**')`
 * pattern `decision-first-overview.spec.ts` already uses. Every fixture below is
 * shaped from an existing producer DTO — the native permission reason from
 * `PermissionCoordinator.registrationReason`, the one-use grant/reject option set
 * from the recorded `deny-write` peer scenario (`permissionOptions`), and
 * `Approval`/`KanbanItem`/`Run` from `src/types` — so this is a UI-contract spec,
 * not a live-core acceptance: nothing here invents a backend endpoint or a field
 * the producers do not emit. Live approval lifecycle stays owned by
 * `core-permissions.spec.ts` / `review-decision-zone.spec.ts`.
 *
 * Execution: this file compiles and lists without a stack. It is executed by the
 * coordinator's `C authority seams` gate against an isolated frontend; the
 * implementation worktree has no stack, so the browser run is NOT RUN here.
 */

const LONG_TOOL = 'mcp__aria__instantiate_workflow_template';
// Exact backend correlation line (PermissionCoordinator.registrationReason): a
// single unbroken `mcp__…` tool token, which is also the long-name seam.
const NATIVE_REASON =
  `Native permission request req-42 from session sess-7 for tool ${LONG_TOOL} (NATIVE_TOOL)`;
const CLARIFICATION_QUESTION =
  'Which postgres version should I target for the migration?';

const STAMP = '2026-12-06T08:00:00Z';

type Json = Record<string, any>;

/** A REVIEW card. Shape mirrors KanbanItem. */
function reviewCard(over: Json = {}): Json {
  return {
    id: 'k-review',
    title: 'Ship the export',
    description: 'Review the export before sign-off.',
    status: 'REVIEW',
    priority: 'HIGH',
    assignee: null,
    labels: null,
    linkedRunId: 'run-linked',
    linkedAgentId: null,
    runOutcome: 'COMPLETED',
    createdAt: STAMP,
    updatedAt: STAMP,
    pendingAskCount: 0,
    ...over,
  };
}

/** A RUN whose final output is the evidence a reviewer reads. Shape mirrors Run. */
function run(id: string, finalOutput: string): Json {
  return {
    id,
    agentId: 'a-1',
    status: 'COMPLETED',
    promptSeed: 'Review the export',
    maxIterations: 1,
    totalTokensUsed: 0,
    iterationCount: 1,
    errorMessage: null,
    finalOutput,
    createdAt: STAMP,
    completedAt: STAMP,
  };
}

/** A normalized native permission ask (source ACP_PERMISSION, one-use grant set). */
function nativeAsk(over: Json = {}): Json {
  return {
    id: 'a-native',
    runId: 'run-linked',
    kanbanItemId: 'k-review',
    toolCallId: null,
    status: 'PENDING',
    reason: NATIVE_REASON,
    content: `Allow ${LONG_TOOL} once`,
    requestedAt: STAMP,
    decidedAt: null,
    expiresAt: '2026-12-06T09:00:00Z',
    approvalType: 'TOOL_CALL',
    askType: 'APPROVAL',
    source: 'ACP_PERMISSION',
    riskTier: 'WRITE_LOCAL',
    toolName: LONG_TOOL,
    // Recorded one-use grant + the reject option (deny-write scenario).
    optionsJson: JSON.stringify([
      { optionId: 'proceed_once', choice: 'ALLOW_ONCE' },
      { optionId: 'cancel', choice: 'DENY' },
    ]),
    ...over,
  };
}

/** A CLARIFICATION ask (WAITING_INPUT): answered/finalized, never approved/denied. */
function clarificationAsk(over: Json = {}): Json {
  return {
    id: 'a-clarify',
    runId: 'run-clar',
    kanbanItemId: 'k-clar',
    toolCallId: null,
    status: 'PENDING',
    reason: CLARIFICATION_QUESTION,
    content: CLARIFICATION_QUESTION,
    requestedAt: STAMP,
    decidedAt: null,
    expiresAt: '2026-12-06T09:00:00Z',
    askType: 'QUESTION',
    source: 'CLARIFICATION',
    ...over,
  };
}

/** A taskless, card-joined ask the decision queue decides in place. */
function tasklessAsk(id: string, toolName: string): Json {
  return {
    id,
    runId: `run-${id}`,
    kanbanItemId: null,
    toolCallId: null,
    status: 'PENDING',
    reason: `Native permission request 0 from session sess-1 for tool ${toolName} (NATIVE_TOOL)`,
    content: `Allow ${toolName} once`,
    requestedAt: STAMP,
    decidedAt: null,
    expiresAt: null,
    askType: 'APPROVAL',
    source: 'ACP_PERMISSION',
    riskTier: 'WRITE_LOCAL',
    toolName,
  };
}

interface Gate {
  promise: Promise<void>;
  release: () => void;
}

/** Mutable authoritative state the routes serve, with a per-id decide gate. */
class SeamServer {
  approvals: Json[] = [];
  kanban: Json[] = [];
  runs: Json[] = [];
  summary: Json = { activeAgents: 0, runningRuns: 0, pendingApprovals: 0, totalTokensBurned: 0 };
  private gates = new Map<string, Gate>();

  /** Hold the decide POST for `id` until the returned releaser runs (busy probe). */
  holdDecide(id: string): () => void {
    let release!: () => void;
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.gates.set(id, { promise, release: () => { this.gates.delete(id); release(); } });
    return () => this.gates.get(id)?.release();
  }

  gateFor(id: string): Gate | undefined {
    return this.gates.get(id);
  }

  /** Settle an ask OUTSIDE the browser (an external operator), never via a click. */
  settle(id: string, status: 'APPROVED' | 'DENIED' = 'APPROVED'): void {
    const ask = this.approvals.find((a) => a.id === id);
    if (ask) {
      ask.status = status;
      ask.decidedAt = STAMP;
    }
  }

  pending(): Json[] {
    return this.approvals.filter((a) => a.status === 'PENDING');
  }
}

/** Serve `/ws/events` (the shell opens it) so the page settles without a backend. */
async function stubWebSocket(page: Page) {
  await page.routeWebSocket(/\/ws\/events/, (ws) => {
    ws.onMessage((message) => {
      const frame = typeof message === 'string' ? message : message.toString();
      if (frame.startsWith('CONNECT')) ws.send('CONNECTED\nversion:1.2\n\n\0');
    });
  });
}

/** Install every `/api/v1/**` response from {@link SeamServer}. */
async function installSeams(page: Page, server: SeamServer) {
  await stubWebSocket(page);
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

    // Operator decisions (held when a busy probe asked for it).
    const decideMatch = path.match(/^\/api\/v1\/approvals\/([^/]+)\/(decide|answer)$/);
    if (decideMatch) {
      const id = decodeURIComponent(decideMatch[1]);
      const gate = server.gateFor(id);
      if (gate) await gate.promise;
      server.settle(id, 'APPROVED');
      return json({ approvalId: id, approved: true, status: 'processed' });
    }
    if (path === '/api/v1/approvals') {
      const cardId = url.searchParams.get('kanbanItemId');
      const list = cardId
        ? server.approvals.filter((a) => a.kanbanItemId === cardId)
        : server.pending();
      return json(list);
    }
    const askMatch = path.match(/^\/api\/v1\/approvals\/([^/]+)$/);
    if (askMatch) {
      const ask = server.approvals.find((a) => a.id === decodeURIComponent(askMatch[1]));
      return ask ? json(ask) : json({ message: 'not found' }, 404);
    }

    if (path === '/api/v1/kanban/items') return json(server.kanban);
    const cardMatch = path.match(/^\/api\/v1\/kanban\/items\/([^/]+)(\/transition)?$/);
    if (cardMatch) {
      const id = decodeURIComponent(cardMatch[1]);
      const card = server.kanban.find((c) => c.id === id);
      return card ? json(card) : json({ message: 'not found' }, 404);
    }

    if (path === '/api/v1/runs') return json(server.runs);
    const runMatch = path.match(/^\/api\/v1\/runs\/([^/]+)$/);
    if (runMatch) {
      const found = server.runs.find((r) => r.id === decodeURIComponent(runMatch[1]));
      return found ? json(found) : json({ message: 'not found' }, 404);
    }
    if (path.startsWith('/api/v1/runs/')) return json([]);
    if (path === '/api/v1/dashboard/summary') return json(server.summary);
    if (path.startsWith('/api/v1/dashboard/')) return json([]);
    if (path === '/api/v1/aria/notifications/count') return json({ unreadCount: 0 });
    if (path.startsWith('/api/v1/aria/')) return json([]);
    if (path === '/api/v1/agents') return json([]);
    if (path === '/api/v1/adk/providers') return json([]);
    return json([]);
  });
}

/** Open a REVIEW card's drawer through the card's own open affordance. */
async function openCard(page: Page, id: string) {
  // Ask-less REVIEW cards are results behind a disclosure; open it first.
  const closed = page.locator('details[data-testid="review-results"]:not([open]) > summary');
  if (await closed.count()) await closed.first().click();
  const opener = page.locator(`[data-col="REVIEW"] [data-card="${id}"] [data-card-open]`);
  await expect(opener).toBeVisible({ timeout: 15_000 });
  await opener.click();
}

test.describe('native options vs boolean approval', () => {
  test('a native permission ask keeps its offered options, is decided one row at a time and is bulk-excluded', async ({ page }) => {
    const server = new SeamServer();
    const ask = nativeAsk({ kanbanItemId: 'k-native', runId: 'run-native' });
    server.kanban = [reviewCard({ id: 'k-native', title: 'Approve the template call', linkedRunId: 'run-native', pendingAskCount: 1 })];
    server.runs = [run('run-native', 'template ready')];
    server.approvals = [ask];
    await installSeams(page, server);

    await page.goto('/');
    await openCard(page, 'k-native');

    const zone = page.getByRole('region', { name: 'Decision panel' });
    await expect(zone).toBeVisible();

    // The native correlation (option set) is surfaced, not flattened to a plain
    // boolean approval: the kind pill and the offered facts render.
    await expect(zone.getByText('Native permission · NATIVE_TOOL')).toBeVisible();
    await expect(zone.getByText(`tool ${LONG_TOOL}`)).toBeVisible();
    // Raw request correlation ids stay behind Copy reference; the facts row
    // already names the tool.
    await expect(zone.getByText(/req-42/)).toHaveCount(0);

    // The offered set is the recorded one-use grant + reject. This board panel
    // is a boolean seam, so it does not re-parse `optionsJson`: what must be
    // visible here is the offer as the ask's own allow-once text plus the two
    // actions it can actually post. The option-label buttons are asserted on
    // the card that does render them (`the Aria card...` case below).
    await expect(zone.getByText(`Approval: Allow ${LONG_TOOL} once`)).toBeVisible();
    // …and it never fabricates an option control it cannot post.
    await expect(zone.getByRole('button', { name: 'Proceed once' })).toHaveCount(0);
    await expect(zone.getByRole('button', { name: 'Cancel' })).toHaveCount(0);

    // A native ask can never be swept up: the batch is disabled (0 eligible) and
    // the disclosure names the per-row rule.
    await expect(zone.getByRole('button', { name: '✓ Approve all (0)' })).toBeDisabled();
    await expect(zone.getByText(/native permission ask.*not included in.*Approve all/i)).toBeVisible();

    // The ask is still decidable through its own boolean row control.
    await expect(zone.getByRole('button', { name: 'Approve', exact: true })).toBeVisible();
    await expect(zone.getByRole('button', { name: 'Deny', exact: true })).toBeVisible();
  });

  test('renders the C reading scale with 44px touch targets and no raw id in the primary name', async ({ page }) => {
    const server = new SeamServer();
    server.kanban = [reviewCard({ id: 'k-geom', title: 'Geometry task', linkedRunId: 'run-geom', pendingAskCount: 1 })];
    server.runs = [run('run-geom', 'done')];
    server.approvals = [nativeAsk({ kanbanItemId: 'k-geom', runId: 'run-geom' })];
    await installSeams(page, server);

    await page.goto('/');
    await openCard(page, 'k-geom');

    const zone = page.getByRole('region', { name: 'Decision panel' });
    await expect(zone).toBeVisible();

    // Major title 18/26, ask body 14px (C reading scale).
    const title = zone.locator('.dz-title');
    await expect(title).toHaveCSS('font-size', '18px');
    await expect(title).toHaveCSS('line-height', '26px');
    const question = zone.locator('.ask-q');
    await expect(question).toHaveCSS('font-size', '14px');

    // The card's primary accessible name is the title, never a raw id.
    const card = page.locator('[data-col="REVIEW"] [data-card="k-geom"] [data-card-open]');
    const accessibleName = await card.getAttribute('aria-label');
    expect(accessibleName).toBe('Open task Geometry task');
    expect(accessibleName).not.toContain('k-geom');

    // Narrow viewport fires the C touch rule (max-width: 640px) -> 44px targets.
    await page.setViewportSize({ width: 390, height: 844 });
    const approve = zone.getByRole('button', { name: 'Approve', exact: true });
    await expect(approve).toBeVisible();
    const box = await approve.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.width).toBeGreaterThanOrEqual(44);
  });

  test('the Aria decision card renders one action per offered native option', async ({ page }) => {
    const server = new SeamServer();
    const ask = nativeAsk();
    server.approvals = [ask];
    await installSeams(page, server);

    // The chat surface's own reads (the shape aria-main-chat.spec.ts stubs).
    await page.route(/\/api\/v1\/aria\/conversations\/latest$/, (route) => route.fulfill({
      json: { conversationId: 'conv-seam', title: 'Seam chat', lastMessageAt: STAMP, runCount: 0 },
    }));
    await page.route(/\/api\/v1\/aria\/conversations\/(?!latest$)[^/?]+$/, (route) =>
      route.fulfill({ json: [] }));
    await page.route(/\/api\/v1\/aria\/conversations(\?.*)?$/, (route) => route.fulfill({
      json: [{ conversationId: 'conv-seam', title: 'Seam chat', lastMessageAt: STAMP, runCount: 0 }],
    }));
    // The adopted conversation has no in-flight run: answer the active-run read
    // with an empty body instead of falling through to the generic [] payload.
    await page.route(/\/api\/v1\/aria\/conversations\/[^/]+\/active-run$/, (route) =>
      route.fulfill({ status: 204, body: '' }));

    // The turn parks on the same native ask: the `approval_required` frame
    // carries the offered `optionsJson` the backend registers for it.
    await page.route('**/api/v1/aria/chat/stream', (route) => route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
      body: [
        'event: approval_required',
        `data: ${JSON.stringify({
          runId: 'run-linked',
          approvalId: ask.id,
          toolName: ask.toolName,
          riskTier: ask.riskTier,
          expiresAt: ask.expiresAt,
          optionsJson: ask.optionsJson,
        })}`,
        '',
        'event: done',
        'data: {"runId":"run-linked","conversationId":"conv-seam","intent":"status"}',
        '',
        '',
      ].join('\n'),
    }));

    await page.goto('/aria');
    const composer = page.locator('.ai-compose-input');
    await expect(composer).toBeVisible({ timeout: 15_000 });
    // The seed read settles first: the conversation context is on screen.
    await expect(page.getByText('Seam chat').first()).toBeVisible({ timeout: 15_000 });
    await composer.fill('Approve the template call');
    await page.getByRole('button', { name: 'Send message' }).click();

    // One visible button per offered option — the recorded one-use grant and
    // its reject — instead of the card's Allow/Deny fallback.
    await expect(page.getByText(`Approve ${LONG_TOOL}?`)).toBeVisible();
    const proceed = page.getByRole('button', { name: 'Proceed once' });
    await expect(proceed).toBeVisible();
    await expect(page.getByRole('button', { name: 'Deny', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0);

    // The offered option is a real action: it posts the allow decision for it.
    await proceed.click();
    await expect(page.getByText(`Allowed · ${LONG_TOOL}`)).toBeVisible();
  });
});

test.describe('clarification', () => {
  test('a clarification ask offers Answer & continue / Finalize, never boolean Approve/Deny', async ({ page }) => {
    const server = new SeamServer();
    server.kanban = [reviewCard({ id: 'k-clar', title: 'Resolve the migration question', linkedRunId: 'run-clar', pendingAskCount: 1 })];
    server.runs = [run('run-clar', '')];
    server.approvals = [clarificationAsk({ kanbanItemId: 'k-clar', runId: 'run-clar' })];
    await installSeams(page, server);

    await page.goto('/');
    await openCard(page, 'k-clar');

    const zone = page.getByRole('region', { name: 'Decision panel' });
    await expect(zone).toBeVisible();
    await expect(zone.getByText(CLARIFICATION_QUESTION)).toBeVisible();

    // A clarification is answered and finalized — not approved/denied as a boolean.
    await expect(zone.getByRole('button', { name: 'Answer & continue' })).toBeVisible();
    await expect(zone.getByRole('button', { name: 'Finalize' })).toBeVisible();
    await expect(zone.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
    await expect(zone.getByRole('button', { name: 'Deny', exact: true })).toHaveCount(0);
  });
});

test.describe('external settlement', () => {
  test('an ask settled outside the browser drops from the queue on its authoritative read', async ({ page }) => {
    const server = new SeamServer();
    server.approvals = [tasklessAsk('a-ext-1', 'write_file'), tasklessAsk('a-ext-2', 'git_push')];
    await installSeams(page, server);

    await page.goto('/');
    const queue = page.getByTestId('decision-queue');
    await expect(queue.getByTestId('decision-row-a-ext-1')).toBeVisible();
    await expect(queue.getByTestId('decision-row-a-ext-2')).toBeVisible();

    // Settle one ask OUTSIDE the UA (an external operator authority) — no click.
    server.settle('a-ext-1', 'APPROVED');

    // The queue reflects the authoritative settlement (its own poll), and the
    // untouched row stays decidable.
    await expect(queue.getByTestId('decision-row-a-ext-1')).toHaveCount(0, { timeout: 20_000 });
    const remaining = queue.getByTestId('decision-row-a-ext-2');
    await expect(remaining).toBeVisible();
    await expect(remaining.getByRole('button', { name: 'Approve', exact: true })).toBeEnabled();
  });
});

test.describe('per-item busy', () => {
  test('a held decision marks only the acted row busy while the other row stays operable', async ({ page }) => {
    const server = new SeamServer();
    server.approvals = [tasklessAsk('a-busy-1', 'write_file'), tasklessAsk('a-busy-2', 'git_push')];
    await installSeams(page, server);
    // Hold the first row's decide so the busy interval is observable.
    const release = server.holdDecide('a-busy-1');

    await page.goto('/');
    const row1 = page.getByTestId('decision-row-a-busy-1');
    const row2 = page.getByTestId('decision-row-a-busy-2');
    await expect(row1).toBeVisible();
    await expect(row2).toBeVisible();

    await row1.getByRole('button', { name: 'Approve', exact: true }).click();

    // Only the acted row is busy; the unrelated row keeps its operable control.
    await expect(row1).toHaveAttribute('aria-busy', 'true');
    await expect(row1.getByRole('button', { name: 'Approve', exact: true })).toBeDisabled();
    await expect(row2).not.toHaveAttribute('aria-busy', 'true');
    await expect(row2.getByRole('button', { name: 'Approve', exact: true })).toBeEnabled();

    // Releasing the decision settles the row and drops it from the queue; the
    // other row is still there.
    release();
    await expect(row1).toHaveCount(0, { timeout: 15_000 });
    await expect(row2).toBeVisible();
  });
});

test.describe('correct selected record', () => {
  test('a second review card shows its own evidence and returns focus to its own trigger', async ({ page }) => {
    const server = new SeamServer();
    server.kanban = [
      reviewCard({ id: 'k-a', title: 'Alpha task', description: 'ALPHA-EVIDENCE', linkedRunId: 'run-a' }),
      reviewCard({ id: 'k-b', title: 'Beta task', description: 'BETA-EVIDENCE', linkedRunId: 'run-b' }),
    ];
    server.runs = [run('run-a', 'ALPHA-OUTPUT'), run('run-b', 'BETA-OUTPUT')];
    await installSeams(page, server);

    await page.goto('/');

    // First card: its own title, body and result — and no second-card leak.
    await openCard(page, 'k-a');
    const drawer = page.locator('.drawer.open');
    await expect(drawer.getByRole('heading', { name: 'Alpha task' })).toBeVisible();
    await expect(drawer).toContainText('ALPHA-EVIDENCE');
    await expect(drawer.locator('.run-result')).toContainText('ALPHA-OUTPUT');
    await expect(drawer).not.toContainText('BETA-EVIDENCE');
    await expect(drawer.locator('.run-result')).not.toContainText('BETA-OUTPUT');

    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();

    // Second card: its own evidence, still no cross-leak, and closing returns
    // focus to THIS card's trigger (not the first one).
    const openB = page.locator('[data-col="REVIEW"] [data-card="k-b"] [data-card-open]');
    await openB.click();
    await expect(drawer.getByRole('heading', { name: 'Beta task' })).toBeVisible();
    await expect(drawer).toContainText('BETA-EVIDENCE');
    await expect(drawer.locator('.run-result')).toContainText('BETA-OUTPUT');
    await expect(drawer).not.toContainText('ALPHA-EVIDENCE');

    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    await expect(openB).toBeFocused();
  });
});

test.describe('read-only result boundary', () => {
  test('the run result is read-only evidence while decisions stay in the authorized zone', async ({ page }) => {
    const server = new SeamServer();
    server.kanban = [reviewCard({ id: 'k-ro', title: 'Read-only result task', linkedRunId: 'run-ro' })];
    server.runs = [run('run-ro', 'READ-ONLY-OUTPUT')];
    await installSeams(page, server);

    await page.goto('/');
    await openCard(page, 'k-ro');

    const drawer = page.locator('.drawer.open');
    const result = drawer.locator('.run-result');
    await expect(result).toBeVisible();
    await expect(result).toContainText('READ-ONLY-OUTPUT');

    // Evidence is read-only: no decision affordance lives inside the result.
    await expect(result.locator('button, input, textarea, select, [role="button"]')).toHaveCount(0);

    // F24: a REVIEW result with no open ask renders no decision zone at all;
    // the drawer is evidence-only by design.
    await expect(drawer.getByRole('region', { name: 'Decision panel' })).toHaveCount(0);
  });
});
