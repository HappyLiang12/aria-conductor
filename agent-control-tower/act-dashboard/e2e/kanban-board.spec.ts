import { test, expect, type Locator, type Page } from '@playwright/test';
import { seedKanbanItem, uniqueName } from './fixtures';

/**
 * Kanban board E2E (HITL redesign board: Backlog / Todo / In Progress / Review / Done).
 *
 * ADAPTATION NOTE: KanbanPage.tsx exists in src/pages but is not wired into
 * the router (App.tsx has no /kanban route). The shipped Kanban surface is the
 * KanbanBoard panel on the Overview page ('/'), so this spec targets that.
 *
 * The dispatched-run fixture: a card's run is settled by its agent's declared
 * scenario, so the in-flight states below are only deterministic when the run is
 * HELD. 'deny-write' holds the prompt on its own permission gate (the same
 * fixture kanban-hitl.spec.ts uses), which keeps the card IN_PROGRESS until a
 * decision; the instant-completing default scenario would settle it into REVIEW
 * first, and REVIEW -> TODO is the redesign's request-changes move (it
 * re-dispatches) rather than a pause.
 */
const HOLDING_SCENARIO = 'deny-write';

test.describe('Kanban board (Overview governed flow)', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
  });

  const boardPanel = (page: import('@playwright/test').Page) =>
    page.getByTestId('kanban-board');

  // A seeded/created TODO card may be auto-dispatched and settle into REVIEW.
  // REVIEW results are folded into a disclosure; open it before asserting.
  async function revealResultIfHidden(page: Page, target: Locator) {
    if (await target.isVisible().catch(() => false)) return;
    const results = page.locator('[data-col="REVIEW"] [data-testid="review-results"]');
    if (await results.count()) {
      const summary = results.locator('summary').first();
      if (await summary.isVisible().catch(() => false)) await summary.click();
    }
  }

  test('board renders all governed-flow columns', async ({ page }) => {
    // Panels nest (outer wrapper is also section.panel), so assert the h2 at
    // page level and the columns via their unique data-col attributes.
    await expect(page.locator('h2').filter({ hasText: 'Kanban Board' }).first()).toBeVisible();
    for (const col of ['BACKLOG', 'TODO', 'IN_PROGRESS', 'REVIEW', 'DONE']) {
      await expect(page.locator(`.col-k[data-col="${col}"]`)).toBeVisible();
    }
    // HITL redesign: QA Gate and Archived columns are retired — cancel is an
    // action (✕) rather than a state column.
    await expect(page.locator('.col-k[data-col="qa_gate"]')).toHaveCount(0);
    await expect(page.locator('.col-k[data-col="archived"]')).toHaveCount(0);
    await expect(page.locator('.col-k[data-col="TODO"] header')).toContainText('Todo');
    await expect(page.locator('.col-k[data-col="REVIEW"] header')).toContainText('Review');
  });

  test('API-seeded item appears in the Todo column', async ({ page, request }) => {
    const item = await seedKanbanItem(request, { title: uniqueName('e2e-kanban-seeded') });
    await page.reload();
    await page.waitForLoadState('networkidle');
    // D1: card may be auto-dispatched (TODO→IN_PROGRESS) and D8 may complete
    // to REVIEW. Accept any governed column as valid.
    const card = page.locator(`[data-card="${item.id}"]`);
    await revealResultIfHidden(page, card);
    await expect(card).toBeVisible();
    await expect(card.locator('.t')).toHaveText(item.title);
  });

  test('create item via New Task modal (with empty-title validation)', async ({ page }) => {
    const title = uniqueName('e2e-kanban-ui');
    await boardPanel(page).getByRole('button', { name: '+ New Item' }).click();
    await expect(page.locator('.modal-dialog h3')).toHaveText('New Task');

    // Negative: empty title is rejected client-side.
    await page.locator('.modal-dialog').getByRole('button', { name: 'Create in Todo' }).click();
    await expect(page.locator('.kanban-form-error')).toHaveText('Title is required');

    await page.locator('.kanban-form-row').filter({ hasText: 'Title' }).locator('input').fill(title);
    await page.locator('.modal-dialog').getByRole('button', { name: 'Create in Todo' }).click();
    await expect(page.locator('.modal-dialog')).toBeHidden({ timeout: 15_000 });
    // D1: card may be auto-dispatched from TODO. Check card exists anywhere;
    // a REVIEW result sits inside the folded results disclosure.
    const created = page.locator('.card .t').filter({ hasText: title });
    await revealResultIfHidden(page, created);
    await expect(created).toBeVisible({ timeout: 20_000 });
  });

});
