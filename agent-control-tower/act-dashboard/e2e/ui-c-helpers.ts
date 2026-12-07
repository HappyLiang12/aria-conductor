import { expect, type Locator, type Page } from '@playwright/test';

export async function setTheme(page: Page, light: boolean) {
  const current = await page.locator('body').evaluate(el => el.classList.contains('light'));
  if (current !== light) await page.getByRole('button', { name: 'Toggle theme', exact: true }).click();
  await expect.poll(() => page.locator('body').evaluate(el => el.classList.contains('light'))).toBe(light);
}

export async function expectPageTitle(page: Page, name: string) {
  const title = page.getByRole('heading', { level: 1, name, exact: true });
  await expect(title).toBeVisible();
  await expect(title).toHaveCSS('font-size', '26px');
  await expect(title).toHaveCSS('line-height', '32px');
}

export async function expectControl(control: Locator, touch = false) {
  await expect(control).toBeVisible();
  const box = await control.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.height).toBeGreaterThanOrEqual(touch ? 44 : 32);
  if (touch) expect(box!.width).toBeGreaterThanOrEqual(44);
  await expect(control).toHaveCSS('background-image', 'none');
}

export async function expectNoPageOverflow(page: Page) {
  await expect.poll(() => page.evaluate(() =>
    document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
  )).toBe(true);
}
