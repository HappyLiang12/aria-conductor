import { test, expect } from '@playwright/test';
import { apiCall, seedAgent } from './fixtures';

/**
 * Overview dashboard E2E: executive summary + core panels render, rail nav
 * drives the SPA routes, and an API-seeded agent is reflected in the counts.
 */
test.describe('Overview dashboard', () => {
  test('renders executive summary stats and core panels', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    const exec = page.locator('#panel-exec');
    await expect(exec.locator('h2')).toContainText('Executive Summary');
    // Decision-first Overview (2026-10-27): the fabricated 'Waiting on you'
    // stat is gone; approvals now own the decision queue above the board.
    for (const label of ['Runtime', 'Draining Runs', 'Knowledge Items']) {
      const tile = exec.getByText(label, { exact: true }).locator('..');
      await expect(tile).toHaveAttribute('data-slot', 'stat-tile');
    }
    // The approval surface is the decision queue; the Review Queue panel now
    // lives inside the review workspace, not on the Overview.
    await expect(page.getByTestId('decision-queue')).toContainText('Needs your decision');
    await expect(page.getByTestId('attention-queue')).toBeVisible();
    // Panels nest, so the section.panel+hasText filter also matches the outer
    // wrapper; assert the board heading at page level instead.
    await expect(page.locator('h2').filter({ hasText: 'Kanban Board' }).first()).toBeVisible();
  });

  test('rail navigation drives the SPA routes', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');

    await page.locator('.rail-btn[data-view="runs"]').click();
    await expect(page).toHaveURL(/\/runs$/);
    await expect(page.locator('[data-slot="page-header"] h1')).toHaveText('Runs');

    await page.locator('.rail-btn[data-view="overview"]').click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('#panel-exec')).toBeVisible();
  });

  test('seeded agent is reflected in Active Agents count after reload', async ({ page, request }) => {
    await seedAgent(request);
    const summary = await apiCall(request, 'GET', '/dashboard/summary');
    expect(summary.status).toBe(200);
    expect(summary.data.activeAgents).toBeGreaterThanOrEqual(1);

    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('kpi-active-agents')).toContainText(String(summary.data.activeAgents));
  });
});
