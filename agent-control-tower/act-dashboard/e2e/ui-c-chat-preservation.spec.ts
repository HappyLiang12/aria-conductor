import { test, expect, type Page } from '@playwright/test';
import type { TimelineEntry } from '../src/api/ariaConversations';
import { expectNoPageOverflow, setTheme } from './ui-c-helpers';

/**
 * C chat preservation (Task 19, QA-owned).
 *
 * The assistant-ui element library is styled here, but the browser can only
 * prove branches a real producer reaches. `/aria` seeds its thread from
 * `GET /aria/conversations/{id}` (text rows only) and from the SSE turn
 * (`thinking`/`tool_call`/`tool_result`/`message`/`done`), so this suite drives
 * exactly those producers. Reasoning, attachment, image/file and media parts
 * have no producer on the reachable route; the last case pins that the page
 * does not pretend otherwise instead of fabricating a part to fill the
 * catalogue (Task 19 checkpoint).
 *
 * Both fixtures below are the existing wire shapes — `TimelineEntry` is the
 * exported page contract, and the frames mirror `src/api/aria.ts`'s event map.
 */

const CONVERSATION = {
  conversationId: 'conv-c19',
  title: 'Deploy the crew',
  lastMessageAt: '2026-11-20T10:00:00Z',
  runCount: 2,
};

const TIMELINE: TimelineEntry[] = [
  {
    role: 'user',
    content: 'Summarise the deploy',
    timestamp: '2026-11-20T09:59:00Z',
    runId: 'run-c19',
  },
  {
    role: 'assistant',
    content: '**Crew deployed.** The raft is healthy.',
    timestamp: '2026-11-20T10:00:00Z',
    runId: 'run-c19',
  },
];

async function stubAriaSurface(page: Page, timeline: TimelineEntry[] = TIMELINE) {
  await page.route(/\/api\/v1\/aria\/conversations\/latest$/, (route) =>
    route.fulfill({ json: CONVERSATION }));

  await page.route(/\/api\/v1\/aria\/conversations\/(?!latest$)[^/?]+$/, (route) =>
    route.fulfill({ json: timeline }));
  await page.route(/\/api\/v1\/aria\/conversations\/[^/]+\/active-run$/, (route) =>
    route.fulfill({ status: 204, body: '' }));

  await page.route(/\/api\/v1\/aria\/conversations(\?.*)?$/, (route) =>
    route.fulfill({ json: [CONVERSATION] }));

  await page.route(/\/api\/v1\/runs\/[^/]+\/progress(\?.*)?$/, (route) =>
    route.fulfill({ json: [] }));
}

/** One SSE response whose frames are the typed event map the adapter consumes. */
async function stubTurn(page: Page, frames: Array<[string, unknown]>) {
  await page.route('**/api/v1/aria/chat/stream', (route) => {
    const body = frames
      .flatMap(([event, data]) => [
        `event: ${event}`,
        `data: ${JSON.stringify(data)}`,
        '',
      ])
      .concat('')
      .join('\n');
    return route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
      body,
    });
  });
}

async function send(page: Page, text: string) {
  await page.getByPlaceholder(/Message Aria/).fill(text);
  await page.getByRole('button', { name: 'Send message' }).click();
}

test.describe.configure({ timeout: 120_000 });

test('renders persisted user and assistant turns on the C reading surfaces', async ({ page }) => {
  await stubAriaSurface(page);
  await page.goto('/aria');
  await setTheme(page, false);

  // The assistant message exposes a data-slot; the user bubble's stable hook is
  // its assistant-ui class (thread.aui.tsx), so both are the real rendered DOM.
  const user = page.locator('.aui-user-message-content');
  const assistant = page.locator('[data-slot="aui_assistant-message-content"]');

  await expect(user).toContainText('Summarise the deploy');
  await expect(assistant).toContainText('Crew deployed.');
  await expect(assistant.locator('strong', { hasText: 'Crew deployed.' })).toHaveCSS(
    'font-weight',
    '600',
  );

  // C3.3 reading text is 14/22; the bubble is the muted surface, the transcript
  // is foreground. Literal dark-theme values, not class-name probes.
  await expect(user).toHaveCSS('font-size', '14px');
  await expect(user).toHaveCSS('background-color', 'rgb(38, 42, 51)');
  await expect(user).toHaveCSS('color', 'rgb(240, 241, 245)');
  await expect(assistant).toHaveCSS('font-size', '14px');
  await expect(assistant).toHaveCSS('color', 'rgb(240, 241, 245)');

  // The same turns keep their C paint in light mode.
  await setTheme(page, true);
  await expect(user).toHaveCSS('background-color', 'rgb(241, 243, 246)');
  await expect(user).toHaveCSS('color', 'rgb(32, 35, 43)');
  await expect(assistant).toHaveCSS('color', 'rgb(32, 35, 43)');

  await expectNoPageOverflow(page);
});

test('renders a completed tool call truthfully and keeps its evidence disclosure', async ({ page }) => {
  await stubAriaSurface(page);
  await stubTurn(page, [
    ['thinking', { status: 'processing', runId: 'run-c19', mode: 'core' }],
    ['tool_call', { name: 'read_file', args: '{"path":"NOTES.md"}', toolCallId: 'call-1' }],
    ['tool_result', { name: 'read_file', result: 'release notes', ok: true, toolCallId: 'call-1' }],
    ['message', { content: 'Read the notes.' }],
    ['done', { runId: 'run-c19', conversationId: 'conv-c19', intent: 'status' }],
  ]);
  await page.goto('/aria');
  await setTheme(page, false);
  await expect(page.locator('.aui-user-message-content')).toContainText('Summarise the deploy');

  await send(page, 'Inspect NOTES.md');
  // The terminal frame settles the run before the tool record can read "Used".
  await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();

  // The thread groups tool activity behind one disclosure; open it before
  // asserting the per-call record.
  await page.locator('[data-slot="tool-group-trigger"]').click();

  const trigger = page.locator('[data-slot="tool-fallback-trigger"]');
  await expect(trigger).toContainText('Used tool:');
  await expect(trigger).toContainText('read_file');
  await expect(trigger).not.toContainText('Failed tool');
  // The trigger is a quiet control: muted reading, not the primary action colour.
  await expect(trigger).toHaveCSS('color', 'rgb(166, 173, 188)');
  await expect(trigger.locator('[data-slot="tool-fallback-trigger-icon"]')).toHaveCSS(
    'color',
    'rgb(143, 211, 172)',
  );

  await trigger.click();
  // The payload is a second-level expansion: open Result, then Arguments.
  await page.getByRole('button', { name: 'Result', exact: true }).click();
  await expect(page.locator('.aui-tool-fallback-result-content')).toContainText(
    'release notes',
  );
  await expect(page.locator('.aui-tool-fallback-result-header')).toHaveText('Result:');
  await page.getByRole('button', { name: 'Arguments', exact: true }).click();
  await expect(page.locator('.aui-tool-fallback-args-value')).toContainText('NOTES.md');

  await expect(
    page.locator('[data-slot="aui_assistant-message-content"]', { hasText: 'Read the notes.' }),
  ).toBeVisible();
  await expectNoPageOverflow(page);
});

test('renders a failed tool as failed with its reason, never as success', async ({ page }) => {
  await stubAriaSurface(page);
  await stubTurn(page, [
    ['thinking', { status: 'processing', runId: 'run-c19', mode: 'core' }],
    ['tool_call', { name: 'read_file', args: '{"path":"secret"}', toolCallId: 'call-2' }],
    ['tool_result', { name: 'read_file', result: 'permission denied', ok: false, toolCallId: 'call-2' }],
    ['message', { content: 'I could not read that file.' }],
    ['done', { runId: 'run-c19', conversationId: 'conv-c19', intent: 'status' }],
  ]);
  await page.goto('/aria');
  await setTheme(page, false);
  await expect(page.locator('.aui-user-message-content')).toContainText('Summarise the deploy');

  await send(page, 'Inspect the secret file');
  await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();

  await page.locator('[data-slot="tool-group-trigger"]').click();

  const trigger = page.locator('[data-slot="tool-fallback-trigger"]');
  await expect(trigger).toContainText('Failed tool:');
  await expect(trigger).not.toContainText('Used tool:');
  await expect(trigger.locator('[data-slot="tool-fallback-trigger-icon"]')).toHaveCSS(
    'color',
    'rgb(243, 165, 174)',
  );

  await trigger.click();
  // The failure maps to a named cause; its raw payload is one click further.
  await page.getByRole('button', { name: 'Raw error', exact: true }).click();
  await expect(page.locator('.aui-tool-fallback-error-raw')).toContainText(
    'permission denied',
  );
  await expectNoPageOverflow(page);
});

test('does not mount composer-owned or producer-less element surfaces on /aria', async ({ page }) => {
  await stubAriaSurface(page);
  await page.goto('/aria');
  await setTheme(page, false);
  await expect(page.locator('.aui-user-message-content')).toContainText('Summarise the deploy');

  // `/aria` mounts the transcript with `NoComposer` (src/chat/AriaThread.tsx:5,17),
  // so the thread's composer slot renders nothing. The voice and add-attachment
  // checks below therefore prove non-mount, not that a capability gate is
  // exercised: the composer that would own them is absent, never disabled.
  await expect(page.locator('.aui-composer-root')).toHaveCount(0);
  await expect(page.locator('[data-slot="aui_composer-shell"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Start voice input' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add Attachment' })).toHaveCount(0);

  // The remaining families have no producer on the reachable route: the
  // persisted timeline is text rows and the SSE turn is the adapter's
  // tool-call/text projection (src/chat/ariaAdapter.ts:66-93), so no reasoning,
  // message-attachment or media part can render. The attachment family exposes
  // no data-slot, so pin its real rendered class.
  await expect(page.locator('[data-slot="reasoning-root"]')).toHaveCount(0);
  await expect(page.locator('.aui-attachment-root')).toHaveCount(0);
  await expect(page.locator('[data-slot="audio-player"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="video-player"]')).toHaveCount(0);

  // The page still owns its composer and draft, and Send stays gated by text.
  const composer = page.getByPlaceholder(/Message Aria/);
  await expect(page.getByRole('button', { name: 'Send message' })).toBeDisabled();
  await composer.fill('Keep this draft');
  await expect(page.getByRole('button', { name: 'Send message' })).toBeEnabled();
  await expect(composer).toHaveValue('Keep this draft');
  await expectNoPageOverflow(page);
});
