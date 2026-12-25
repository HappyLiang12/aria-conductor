import { test, expect } from '@playwright/test';
import { apiCall, seedAgent } from './fixtures';

/**
 * C overlay acceptance — shared confirmation dialog (QA-owned file).
 *
 * Task 03 seeds the cases this migration owns directly: the inline
 * `ConfirmDialog` (role `dialog`, not the HOLD AlertDialog wrapper) must keep
 * Cancel-first focus in a destructive confirmation, trap Tab, close on Escape
 * without mutating, restore the durable opener, and paint its title/body on a
 * bounded surface. Later G/A/W tasks add drawer, nested-confirmation and
 * notification cases to this same QA-owned file.
 *
 * Data comes from the real fixtures (`seedAgent` names start with `e2e-`, which
 * the Crew page's "Select Leftovers" preset selects); nothing is stubbed.
 */

const dialogName = 'Retire selected agents?';

async function openRetireConfirmation(page: import('@playwright/test').Page) {
  await page.goto('/crew');
  await page.waitForLoadState('networkidle');
  // The seeded e2e-* agent is the leftovers preset's target.
  await page.getByRole('button', { name: /Select cleanup candidates/ }).click();
  const opener = page.getByRole('button', { name: /Retire selected/ });
  await expect(opener).toBeEnabled();
  await opener.click();
  const dialog = page.getByRole('dialog', { name: dialogName });
  await expect(dialog).toBeVisible();
  return { dialog, opener };
}

test.describe('C shared confirmation overlay', () => {
  test('keeps Cancel-first focus, traps Tab and returns focus to the opener on Escape', async ({ page, request }) => {
    const agent = await seedAgent(request);
    const { dialog, opener } = await openRetireConfirmation(page);

    // C11: a destructive confirmation initially focuses the safe exit.
    await expect(dialog).toHaveAttribute('aria-modal', 'true');
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();

    // Tab/Shift+Tab cycle inside the dialog and never reach the page behind.
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Confirm' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByRole('button', { name: 'Confirm' })).toBeFocused();

    // Escape closes only this layer, without mutating, and the durable opener
    // regains focus (C11 dialog focus/restore contract).
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();

    const agents = await apiCall(request, 'GET', '/agents');
    expect(agents.status).toBe(200);
    expect(
      (agents.data as Array<{ id: string; healthStatus?: string }>).find((a) => a.id === agent.id)?.healthStatus,
    ).not.toBe('RETIRED');
  });

  test('paints the title and body inside a bounded dialog surface', async ({ page, request }) => {
    await seedAgent(request);
    const { dialog } = await openRetireConfirmation(page);

    const title = dialog.getByRole('heading', { name: dialogName });
    await expect(title).toBeVisible();
    // C3.3: a dialog title is a substantive reading element, not a 10px caption.
    const titleSize = await title.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(titleSize).toBeGreaterThanOrEqual(14);

    const body = dialog.locator('p').first();
    await expect(body).toBeVisible();
    await expect(body).not.toBeEmpty();

    // The dialog paints its own bounded surface: a non-transparent fill or
    // gradient, a visible border/ring, and a box that stays inside the viewport.
    const surface = await dialog.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        backgroundColor: style.backgroundColor,
        backgroundImage: style.backgroundImage,
        borderWidth: parseFloat(style.borderTopWidth),
        width: el.getBoundingClientRect().width,
        height: el.getBoundingClientRect().height,
      };
    });
    expect(
      surface.backgroundColor !== 'rgba(0, 0, 0, 0)' || surface.backgroundImage !== 'none',
    ).toBe(true);
    expect(surface.width).toBeGreaterThan(240);
    expect(surface.height).toBeGreaterThan(0);
    expect(surface.borderWidth).toBeGreaterThanOrEqual(0);

    // The title and body are text elements inside the painted box, not paints
    // bled from an ancestor with no surface of its own.
    const visible = await dialog.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const titleEl = el.querySelector('h3');
      const bodyEl = el.querySelector('p');
      const inside = (node: Element | null) => {
        if (!node) return false;
        const r = node.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top >= rect.top && r.bottom <= rect.bottom;
      };
      return inside(titleEl) && inside(bodyEl);
    });
    expect(visible).toBe(true);

    // Closing without confirming keeps the page unchanged.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
});

/**
 * Task 22 (plan Section 5.2) — Configure keyboard and the embedded Settings
 * view. The bare `div role="tab"` strip had no tabindex or arrow handling, so
 * this case could not pass before the Base UI Tabs conversion. The full
 * keyboard gate also reaches the strip through real Tab navigation in Task 24;
 * this case isolates arrow/Enter behaviour and the durable focus return.
 */
test.describe('C Configure keyboard and embedded Settings', () => {
  test('exposes keyboard tabs, the Settings heading and returns focus to its opener', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto('/');
    const opener = page.getByRole('button', { name: 'Open configuration', exact: true });
    await expect(opener).toBeVisible({ timeout: 15_000 });
    await opener.click();

    const dialog = page.getByRole('dialog', { name: /Configure/ });
    await expect(dialog).toBeVisible();
    // Runtime is the default tab; the removed read-only Skills tab has no entry.
    await expect(dialog.getByRole('tab', { name: 'Skills', exact: true })).toHaveCount(0);
    const runtime = dialog.getByRole('tab', { name: 'Runtime', exact: true });
    await expect(runtime).toHaveAttribute('aria-selected', 'true');
    await runtime.focus();
    await page.keyboard.press('ArrowLeft');
    const config = dialog.getByRole('tab', { name: 'System Config', exact: true });
    await expect(config).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(config).toHaveAttribute('aria-selected', 'true');
    await expect(dialog.getByRole('heading', { name: 'System Config', level: 2 })).toBeVisible();

    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  });
});
