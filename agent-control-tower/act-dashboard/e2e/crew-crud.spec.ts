import { test, expect } from '@playwright/test';
import { apiCall, CREW_TEST_RAIL, expandTestStaleAgents, seedAgent, uniqueName } from './fixtures';

/**
 * Crew page E2E — replaces the planned agents-crud spec (the standalone
 * /agents route was removed; agents live on /crew).
 */
test.describe('Crew page', () => {
  test('renders roster, crew activity and hiring catalog', async ({ page }) => {
    await page.goto('/crew');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('h1').filter({ hasText: 'Crew' })).toBeVisible();
    // The section reports activity counts, not a spend figure.
    await expect(page.locator('h2').filter({ hasText: 'Crew Activity' })).toBeVisible();
    await expect(page.locator('h2').filter({ hasText: 'Roster Cost' })).toHaveCount(0);
    await expect(page.locator('h2').filter({ hasText: 'Agents on Crew' })).toBeVisible();
    await expect(page.locator('h2').filter({ hasText: 'Hire from Catalog' })).toBeVisible();
    await expect(page.locator('[data-testid="agent-catalog"]')).toBeVisible();
  });

  test('API-seeded agent appears in the active roster', async ({ page, request }) => {
    // D2: every seeded agent carries `origin: E2E`, so it folds into the Crew
    // page's collapsed Test / stale section regardless of its name. Follow the
    // operator's own path — expand the disclosure — instead of expecting a
    // harness fixture in the home grid.
    const agent = await seedAgent(request, uniqueName('crew-agent'));
    await page.goto('/crew');
    await page.waitForLoadState('networkidle');
    const rail = await expandTestStaleAgents(page);
    await expect(rail.locator(`.crew-card[data-agent="${agent.id}"]`)).toBeVisible({ timeout: 15_000 });
  });

  test('test/stale fixtures fold into one collapsed section and stay reachable', async ({ page, request }) => {
    // Default seed name is `e2e-agent-…`: harness material, not home crew.
    const fixture = await seedAgent(request);
    await page.goto('/crew');
    await page.waitForLoadState('networkidle');

    const rail = page.locator(CREW_TEST_RAIL);
    await expect(rail).toBeVisible({ timeout: 15_000 });
    await expect(rail.locator('summary')).toContainText(/Test \/ stale \(\d+\)/);
    // Collapsed by default, then reachable: the card is in the section, not the grid.
    await expect(rail.getByText(fixture.name)).toBeHidden();
    await rail.locator('summary').click();
    await expect(rail.getByText(fixture.name)).toBeVisible();
    await expect(page.locator('.crew-grid').getByText(fixture.name)).toHaveCount(0);
  });

  test('hire-from-catalog deploys a template agent into the roster', async ({ page, request }) => {
    const before = await apiCall(request, 'GET', '/agents');
    expect(before.status).toBe(200);

    await page.goto('/crew');
    await page.waitForLoadState('networkidle');
    const firstTile = page.locator('[data-testid="agent-catalog"] .tmpl').first();
    await expect(firstTile).toBeVisible();
    await firstTile.getByRole('button', { name: '+ Deploy' }).click();

    // Deployment goes through POST /agents/from-template/{id} → roster grows.
    await expect
      .poll(async () => (await apiCall(request, 'GET', '/agents')).data.length, { timeout: 20_000 })
      .toBeGreaterThan(before.data.length);

    const after = await apiCall(request, 'GET', '/agents');
    const beforeIds = new Set(before.data.map((a: { id: string }) => a.id));
    const created = after.data.find((a: { id: string }) => !beforeIds.has(a.id));
    expect(created).toBeTruthy();
    await expect(page.locator('.crew-grid').getByText(created.name).first()).toBeVisible({ timeout: 15_000 });
  });

  test('negative: blank agent name is rejected by the API', async ({ request }) => {
    const { status } = await apiCall(request, 'POST', '/agents', {
      name: '',
      agentType: 'ADK',
    });
    expect(status).toBeGreaterThanOrEqual(400);
  });
});
