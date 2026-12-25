import { test, expect, type Page } from '@playwright/test';

/**
 * Lightweight E2E: ADK providers surface (no LLM key required).
 *
 * Does NOT depend on DEEPSEEK_API_KEY or LLM configuration:
 * 1. Providers page renders the single production core (Orca) and the
 *    Per-Agent Backends block.
 * 2. Crew create form renders the dynamic agent-core dropdown with the Orca
 *    option (no submission), via the current control id `#add-agent-core`.
 *
 * Aria 3.0 W1 single-core contract: GET /api/v1/adk/providers returns exactly
 * orca, marked as default; legacy opencode/qoder rows are gone.
 */

/** Navigate to a view by clicking the rail button. */
async function navigateTo(page: Page, view: string) {
  await page.locator(`.rail-btn[data-view="${view}"]`).click();
  await page.waitForLoadState('networkidle');
}

test.describe.configure({ mode: 'serial', timeout: 120_000 });

// ─────────────────────────────────────────────────────────────────────
test('ADK providers: /providers redirects cleanly to Overview and leaves the nav', async ({ page }) => {
  await page.goto('/providers');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.rail')).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Overview');
  await expect(page.locator('.rail-btn[data-view="providers"]')).toHaveCount(0);
});

// ─────────────────────────────────────────────────────────────────────
test('ADK providers: Crew create form renders the Orca core option', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.rail')).toBeVisible({ timeout: 15_000 });

  await navigateTo(page, 'crew');

  // Open the add-agent mini dialog
  await page.getByRole('button', { name: '+ Add Agent' }).click();
  await expect(page.locator('.mini-dialog.open')).toBeVisible({ timeout: 5_000 });

  // Agent core dropdown lives inside the Advanced settings disclosure
  await page.getByRole('button', { name: 'Advanced settings' }).click();
  const coreSelect = page.locator('#add-agent-core');
  await expect(coreSelect).toBeVisible({ timeout: 10_000 });

  const optionTexts = await coreSelect.locator('option').allTextContents();
  const optionValues = await coreSelect
    .locator('option')
    .evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value));

  expect(optionTexts.some((t) => t.includes('Orca')), 'dropdown should include Orca option').toBeTruthy();
  expect(optionValues).toContain('orca');
  expect(optionValues).not.toContain('qoder');
  expect(optionValues).not.toContain('opencode');
  expect(optionValues).not.toContain('langchain');

  await page.screenshot({ path: 'e2e/screenshots/ap-02-crew-adk-dropdown.png' });

  // Do not submit — close the dialog via Cancel (exact match: on a dirty DB the
  // crew grid holds cards like "Open details for e2e-wf-cancel-agent-…" whose
  // accessible name substring-matches a non-exact 'Cancel' lookup).
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('.mini-dialog.open')).toHaveCount(0, { timeout: 5_000 });
});
