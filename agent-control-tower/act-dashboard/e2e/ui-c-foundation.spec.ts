import { test, expect } from '@playwright/test';
import { expectControl, expectNoPageOverflow, setTheme } from './ui-c-helpers';

// A touch-capable context is the one reliable way to make `(pointer: coarse)`
// true in headless Chromium; CDP media-feature overrides no longer flip it.
test.use({ hasTouch: true });

test('C foundation separates rem root from reading text', async ({ page }) => {
  await page.goto('/providers');
  await expect(page.locator('html')).toHaveCSS('font-size', '16px');
  await expect(page.locator('body')).toHaveCSS('font-size', '14px');
  await expect(page.locator('body')).toHaveCSS('line-height', '22px');
  await expect(page.locator('body')).toHaveCSS('background-image', 'none');
});

for (const light of [false, true]) {
  test(`C foundation paints the ${light ? 'light' : 'dark'} semantic surfaces`, async ({ page }) => {
    await page.goto('/providers');
    await setTheme(page, light);
    await expect(page.locator('body')).toHaveCSS('background-color', light ? 'rgb(247, 248, 250)' : 'rgb(21, 23, 28)');
    await expect(page.locator('body')).toHaveCSS('background-image', 'none');
    const radius = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.borderRadius = 'var(--radius-lg)';
      document.body.append(probe);
      const value = getComputedStyle(probe).borderRadius;
      probe.remove();
      return value;
    });
    expect(radius).toBe('6px');
  });
}

for (const light of [false, true]) {
  test(`C shell theme control is a 44px touch target on a coarse pointer (${light ? 'light' : 'dark'})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto('/');
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);

    await setTheme(page, light);
    await expectControl(page.getByRole('button', { name: 'Toggle theme', exact: true }), true);
    await expectNoPageOverflow(page);
  });

  test(`C shell keeps the desktop rail and hides the mobile strip at 1024 and 1440 (${light ? 'light' : 'dark'})`, async ({ page }) => {
    await page.goto('/');
    await setTheme(page, light);

    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(page.locator('.rail')).toBeVisible();
      await expect(page.getByTestId('mobile-nav')).toHaveCount(0);
      await expectControl(page.getByRole('button', { name: 'Toggle theme', exact: true }), false);
      await expectNoPageOverflow(page);
    }
  });

  test(`C shell keeps the mobile strip and hides the rail below 768 (${light ? 'light' : 'dark'})`, async ({ page }) => {
    await page.goto('/');
    await setTheme(page, light);

    for (const width of [767, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(page.getByTestId('mobile-nav')).toBeVisible();
      await expect(page.locator('.rail')).toHaveCount(0);
      await expectNoPageOverflow(page);
    }
  });

  test(`C shell header keeps a reachable theme control and no overflow at 768 and 1099 (${light ? 'light' : 'dark'})`, async ({ page }) => {
    await page.setViewportSize({ width: 1099, height: 900 });
    await page.goto('/');
    await setTheme(page, light);

    for (const width of [768, 1099]) {
      await page.setViewportSize({ width, height: 900 });
      // The 768–1099 collapsed-rail band is the tightest desktop header: the
      // KPI counters come online at md but must wrap, not widen the document.
      await expectControl(page.getByRole('button', { name: 'Toggle theme', exact: true }), false);
      await expectNoPageOverflow(page);
    }
  });
}
