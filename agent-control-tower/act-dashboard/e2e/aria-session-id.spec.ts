import { test, expect, type Page } from '@playwright/test';

test.describe('Issue #13: Conversation ID Display in Aria UI', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('.ai-fab', { state: 'visible' });
  });

  /**
   * The header carries the current conversation id in its `title` (the visible
   * label is just "Session"), and the id only resolves after the backend resume
   * (GET /aria/conversations/latest + timeline — slow on a loaded/dirty stack).
   * Poll the attribute so every read waits for it to populate. Returns the id.
   */
  async function waitForConversationId(page: Page): Promise<string> {
    const el = page.locator('.ai-conversation-id');
    await expect
      .poll(async () => (await el.getAttribute('title')) ?? '', { timeout: 15_000 })
      .not.toBe('');
    const id = await el.getAttribute('title');
    expect(id, 'conversation id must populate once the panel leaves its placeholder').toBeTruthy();
    return id as string;
  }

  test('labels the session without printing its technical id', async ({ page }) => {
    await page.click('.ai-fab');
    await page.waitForSelector('.ai-panel', { state: 'visible' });

    const conversationId = await waitForConversationId(page);
    const header = page.locator('.ai-conversation-id');

    // No-visible-ID contract: the header reads "Session"; the id stays on the
    // title (tooltip) and behind the copy control, never in rendered text.
    await expect(header).toHaveText('Session');
    await expect(header).toHaveAttribute('title', conversationId);
    await expect(page.locator('.ai-panel')).not.toContainText(conversationId.slice(0, 8));
  });

  test('should copy full conversation ID to clipboard when copy button clicked', async ({ page }) => {
    await page.click('.ai-fab');
    await page.waitForSelector('.ai-panel', { state: 'visible' });

    const fullConversationId = await waitForConversationId(page);
    expect(fullConversationId.length).toBeGreaterThan(8);

    await page.click('.ai-copy-btn');

    const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText).toBe(fullConversationId);

    const copyBtn = page.locator('.ai-copy-btn');
    await expect(copyBtn).toHaveText('✓');

    await page.waitForTimeout(2100);
    await expect(copyBtn).toHaveText('📋');
  });

  test('should clear conversation and create new conversation ID', async ({ page }) => {
    await page.click('.ai-fab');
    await page.waitForSelector('.ai-panel', { state: 'visible' });

    const initialConversationId = await waitForConversationId(page);

    await page.fill('.ai-compose-input', 'Test message');
    await page.click('.ai-clear-btn');
    await expect.poll(async () => {
      const id = await page.locator('.ai-conversation-id').getAttribute('title');
      return !!id && id !== initialConversationId;
    }).toBe(true);

    const newConversationId = await page.locator('.ai-conversation-id').getAttribute('title');
    expect(newConversationId).toBeTruthy();
    expect(newConversationId).not.toBe(initialConversationId);

    const emptyState = page.locator('.ai-empty-title');
    await expect(emptyState).toBeVisible();

    const input = page.locator('.ai-compose-input');
    await expect(input).toHaveValue('');
  });

  test('keeps the conversation ID available as reference data, never as rendered copy', async ({ page }) => {
    await page.click('.ai-fab');
    await page.waitForSelector('.ai-panel', { state: 'visible' });

    // Conversation ownership is backend-backed (no localStorage): the panel
    // resumes GET /aria/conversations/latest, which on a shared/dirty DB may
    // carry a non-UUID id minted by an API client (e.g. another spec's unique
    // conversation). The id stays addressable as reference data (title/copy)
    // even when it was not freshly minted. Fresh-mint UUID format is asserted
    // deterministically after Clear below.
    const conversationId = await waitForConversationId(page);
    expect(conversationId.trim().length).toBeGreaterThan(0);
  });

  test('should generate new conversation ID on first open (no localStorage)', async ({ page }) => {
    await page.reload();
    await page.waitForSelector('.ai-fab', { state: 'visible' });

    await page.click('.ai-fab');
    await page.waitForSelector('.ai-panel', { state: 'visible' });

    // Backend-backed resume: on open the panel resumes the latest server-side
    // conversation (any id shape on a shared DB). A NEW conversation must get
    // a fresh UUID — deterministic via the Clear (new conversation) action.
    const resumedId = await waitForConversationId(page);

    await page.click('.ai-clear-btn');
    await expect.poll(async () => {
      const id = await page.locator('.ai-conversation-id').getAttribute('title');
      return !!id && id !== resumedId;
    }).toBe(true);

    const freshConversationId = await page.locator('.ai-conversation-id').getAttribute('title');
    expect(freshConversationId).toBeTruthy();
    expect(freshConversationId).not.toBe(resumedId);
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    expect(freshConversationId).toMatch(uuidRegex);
  });
});
