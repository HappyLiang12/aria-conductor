import { test, expect } from '@playwright/test';

test.describe('Crew Telemetry Display', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/crew');
    // Wait for the crew view to be rendered
    await page.waitForSelector('[data-view="crew"]', { state: 'visible' });
  });

  test('should display agent cards with telemetry data', async ({ page }) => {
    // D2: real crew cards render in the grid; harness fixtures (e2e-*/Wf*) fold
    // into a collapsed Test / stale section. Open that section when a database
    // only holds fixtures, so the cards are reachable for this check.
    const grid = page.locator('.crew-grid');
    const rail = page.locator('[data-testid="crew-test-rail"]');
    await Promise.race([
      grid.waitFor({ state: 'visible', timeout: 15_000 }),
      rail.waitFor({ state: 'visible', timeout: 15_000 }),
    ]).catch(() => {});
    if (await rail.isVisible()) {
      // Expand (idempotently) so every card this test walks is visible.
      await rail.evaluate((el) => {
        (el as HTMLDetailsElement).open = true;
      });
    }

    // Verify agent cards are present
    const cards = page.locator('.crew-card');
    await expect(cards.first()).toBeVisible();
    const cardCount = await cards.count();
    expect(cardCount).toBeGreaterThan(0);

    // Cards with real usage expose Runs/Tokens; an idle day folds them away.
    for (let i = 0; i < cardCount; i++) {
      const card = cards.nth(i);
      const statsSection = card.locator('.stats');
      if (await statsSection.count()) {
        await expect(statsSection).toBeVisible();
        await expect(statsSection.locator('.v.tok')).toBeVisible();
        await expect(statsSection.locator('.v.run')).toBeVisible();
        await expect(statsSection.locator('.v.cost')).toHaveCount(0);
      } else {
        await expect(card.getByText('Quiet today')).toBeVisible();
      }
    }

    // Activity is always stated: six bars when the agent ran today, or the
    // explicit quiet state at zero (no fabricated 0/6 denominator).
    const firstCard = cards.first();
    await expect(firstCard.locator('.activity')).toBeVisible();
    const barsContainer = firstCard.locator('.bars');
    if (await barsContainer.count()) {
      await expect(barsContainer).toBeVisible();
      await expect(barsContainer.locator('i').first()).toBeVisible();
    } else {
      await expect(firstCard.getByText('Quiet today')).toBeVisible();
    }
  });

  test('should display the crew activity tiles with aggregated data', async ({ page }) => {
    // The section is titled for what it reports (activity counts, not spend)
    // and renders the shared StatTile anatomy.
    await expect(page.locator('h2').filter({ hasText: 'Crew Activity' })).toBeVisible();

    const costSection = page.locator('.crew-cost');
    await expect(costSection).toBeVisible();

    // Tokens · today — the tile is populated truthfully in either of two
    // states: a measured total (token number + "aggregate across crew"), or a
    // silent run set (exactly "not reported" + "<n> run(s) reported no usage").
    // The seeded E2E data hits the silent branch, so both are accepted here
    // while the value must never be blank.
    await expect(costSection.getByText('Tokens · today', { exact: true })).toBeVisible();
    const tokensTile = costSection
      .locator('[data-slot="stat-tile"]')
      .filter({ hasText: 'Tokens · today' });
    await expect(tokensTile).toHaveCount(1);
    await expect(tokensTile.locator('[data-slot="stat-value"]')).toHaveText(
      /^(?:not reported|\d+(?:\.\d+)?[kM]?)$/,
    );
    await expect(tokensTile.locator('[data-slot="stat-detail"]')).toHaveText(
      /^(?:aggregate across crew|\d+ runs? reported no usage)$/,
    );

    // Runs · today — the hardcoded dollar estimate is gone; the same tile
    // reports the run count and carries no warning-toned accent.
    await expect(costSection.getByText('Runs · today', { exact: true })).toBeVisible();
    await expect(costSection.getByText('started across crew')).toBeVisible();
    await expect(costSection.locator('.cell.spend')).toHaveCount(0);

    // Three neutral activity tiles: tokens, runs, and the quiet-agent count.
    await expect(costSection.locator('.cell')).toHaveCount(0);
    await expect(costSection.locator('[data-slot="stat-tile"]')).toHaveCount(3);
  });

  test('should return valid JSON array from agent telemetry API', async ({ page }) => {
    // Call the telemetry API directly from browser context (goes through Vite proxy)
    const response = await page.evaluate(async () => {
      const res = await fetch('/api/v1/dashboard/agent-telemetry');
      if (!res.ok) {
        throw new Error(`API responded with status ${res.status}: ${res.statusText}`);
      }
      return res.json();
    });

    // Verify response is an array
    expect(Array.isArray(response)).toBe(true);

    // Verify each item has the required telemetry fields
    if (response.length > 0) {
      for (const item of response) {
        expect(item).toHaveProperty('agentId');
        expect(typeof item.agentId).toBe('string');
        expect(item).toHaveProperty('totalTokensToday');
        expect(typeof item.totalTokensToday).toBe('number');
        expect(item).toHaveProperty('runCountToday');
        expect(typeof item.runCountToday).toBe('number');
      }
    }
  });

  test('should show zero values for agents with no activity', async ({ page }) => {
    // Wait for page to load — crew grid may or may not exist. D2: a database
    // holding only harness fixtures folds them into the Test / stale section.
    const crewGrid = page.locator('.crew-grid');
    const crewEmpty = page.locator('.crew-empty');
    const testRail = page.locator('[data-testid="crew-test-rail"]');

    await Promise.race([
      crewGrid.waitFor({ state: 'visible', timeout: 15_000 }),
      crewEmpty.waitFor({ state: 'visible', timeout: 15_000 }),
      testRail.waitFor({ state: 'visible', timeout: 15_000 }),
    ]).catch(() => {
      // If neither appears in time, the test handles it gracefully below
    });

    let hasGrid = await crewGrid.isVisible();
    if (await testRail.isVisible()) {
      await testRail.evaluate((el) => {
        (el as HTMLDetailsElement).open = true;
      });
      hasGrid = true;
    }
    // The "no home crew agents" notice shares .crew-empty; it is not the
    // zero-agents empty state when the folded section actually holds cards.
    const hasEmpty = !hasGrid && (await crewEmpty.isVisible());

    if (hasGrid) {
      // Agents exist — verify that telemetry is rendered (even if zero)
      const cards = page.locator('.crew-card');
      const cardCount = await cards.count();

      for (let i = 0; i < cardCount; i++) {
        const card = cards.nth(i);
        
        // Activity is explicit: six bars for real activity, or Quiet today at zero.
        const bars = card.locator('.bars');
        if (await bars.count()) {
          await expect(bars).toBeVisible();
          expect(await bars.locator('i').count()).toBe(6);
        } else {
          await expect(card.getByText('Quiet today')).toBeVisible();
        }

        // Zero-activity cards state Quiet today and omit the 0/0 tiles; a card
        // that does report usage still exposes numeric Runs/Tokens.
        const stats = card.locator('.stats');
        if (await stats.count()) {
          await expect(stats.locator('.v.tok')).toBeVisible();
          await expect(stats.locator('.v.run')).toBeVisible();
        } else {
          await expect(card.getByText('Quiet today')).toBeVisible();
        }
      }
    } else if (hasEmpty) {
      // No agents on crew — empty state is expected
      const emptyText = await crewEmpty.textContent();
      expect(emptyText).toBeTruthy();
      // The cost banner should still show zero aggregates
      const tokensCell = page.locator('.crew-cost .cell.tok .v');
      await expect(tokensCell).toBeVisible();
      const tokensValue = await tokensCell.textContent();
      expect(tokensValue).toBe('0');
    } else {
      // Neither grid nor empty state appeared within timeout
      expect(false, 'Neither crew-grid nor crew-empty became visible').toBe(true);
    }
  });
});
