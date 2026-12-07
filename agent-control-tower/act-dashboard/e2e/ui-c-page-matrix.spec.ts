import { test, expect } from '@playwright/test';
import { expectNoPageOverflow, expectPageTitle, setTheme } from './ui-c-helpers';

const routes = [
  ['/', 'Overview'], ['/crew', 'Crew'], ['/providers', 'Agent Providers'],
  ['/runs', 'Runs'], ['/ops', 'Operations'], ['/knowledge', 'Knowledge Governance'],
  ['/memory', 'Memory'], ['/reports', 'Generative UI · Agent Report Workspace'],
  ['/aria', 'Aria Assistant'], ['/chat', 'Run conversations'], ['/workflows', 'Workflows'],
  ['/scheduled-jobs', 'Scheduled Jobs'], ['/ui-c-route-not-found', 'Page not found'],
] as const;

for (const [route, title] of routes) {
  for (const light of [false, true]) {
    test(`C route ${route} ${light ? 'light' : 'dark'}`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.goto(route);
      await setTheme(page, light);
      await expectPageTitle(page, title);
      await expectNoPageOverflow(page);
    });
  }
}

// The fallback is a route like any other: one level-one heading, a real return
// link into the shell, and no document-level horizontal overflow.
for (const light of [false, true]) {
  test(`C 404 fallback keeps its h1 and return link (${light ? 'light' : 'dark'})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto('/ui-c-route-not-found');
    await setTheme(page, light);

    await expectPageTitle(page, 'Page not found');
    await expect(page.getByRole('link', { name: 'Back to Overview' })).toHaveAttribute('href', '/');
    await expectNoPageOverflow(page);
  });
}
