import { test, expect, type Page } from '@playwright/test';
import { expectNoPageOverflow } from './ui-c-helpers';

/**
 * C report boundary — QA-owned browser evidence (Task 15).
 *
 * The report reader is the one place the dashboard renders agent-authored
 * content. Unit tests can pin the `sandbox=""` attribute and the sanitised
 * Markdown path, but they cannot observe execution. This suite supplies the
 * harmless sentinel: a script inside the persisted HTML tries to set a
 * parent-only marker, and the parent asserts the marker is still unset — which
 * is only meaningful in a real browser.
 *
 * The API is stubbed on purpose: a report body normally requires an LLM, and
 * this spec must be deterministic. It never claims a live generation. The wide
 * cases assert a real painted overflow: the HTML body is 2400px wide inside a
 * 560px frame, while the document itself must not gain a horizontal scrollbar.
 */

const PARENT_SENTINEL = '__ariaReportParentMutation';

const HTML_REPORT_ID = 'report-html-boundary';
const MARKDOWN_REPORT_ID = 'report-markdown-boundary';

const columns = Array.from({ length: 12 }, (_, i) => `Metric ${i + 1}`);
const cells = columns.map((_, i) => `Value ${i + 1}`);

const WIDE_HTML_REPORT = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      html, body { margin: 0; padding: 0; }
      table { width: 2400px; border-collapse: collapse; font: 14px/22px sans-serif; }
      th, td { border: 1px solid #cbd5e1; padding: 8px; white-space: nowrap; text-align: left; }
      h1 { font: 600 22px/30px sans-serif; margin: 16px 8px; }
    </style>
  </head>
  <body>
    <h1>Quarterly evidence brief</h1>
    <table>
      <thead><tr>${columns.map((c) => `<th>${c}</th>`).join('')}</tr></thead>
      <tbody><tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr></tbody>
    </table>
    <script>
      // Harmless sentinel: if the sandbox ever lets this run, the host page is
      // mutated. Nothing else is attempted.
      (function () {
        try { window.parent.${PARENT_SENTINEL} = 'mutated'; } catch (error) { /* blocked */ }
        try { window.top.document.body.setAttribute('data-report-sentinel', 'mutated'); } catch (error) { /* blocked */ }
      })();
    </script>
  </body>
</html>`;

const WIDE_MARKDOWN_REPORT = [
  '# Markdown evidence brief',
  '',
  '| Token | Risk |',
  '| --- | --- |',
  `| ${'x'.repeat(240)} | High |`,
  '',
  '<img src=x onerror="window.parent.' + PARENT_SENTINEL + ' = \'mutated\'">',
  '',
  '<script>window.parent.' + PARENT_SENTINEL + " = 'mutated'</script>",
].join('\n');

const htmlArtifact = {
  id: HTML_REPORT_ID,
  title: 'Quarterly evidence brief',
  sourceRunId: null,
  owner: 'qa',
  sensitivity: 'internal',
  dataScope: 'runs:Q4',
  htmlPath: null,
  htmlUrl: `/api/v1/reports/${HTML_REPORT_ID}/html`,
  version: 1,
  status: 'GENERATED',
  createdAt: '2026-12-01T09:00:00Z',
  amendedAt: null,
  amendmentHistory: null,
};

const markdownArtifact = {
  ...htmlArtifact,
  id: MARKDOWN_REPORT_ID,
  title: 'Markdown evidence brief',
  version: 2,
  status: 'AMENDED',
  htmlUrl: `/api/v1/reports/${MARKDOWN_REPORT_ID}/html`,
};

/**
 * Serves the deterministic report pair. Reads are the only routes stubbed; the
 * page's mutations are never exercised here.
 */
async function stubReportApi(page: Page, bodies: Record<string, string>) {
  await page.route('**/api/v1/reports', (route) =>
    route.fulfill({ status: 200, json: [htmlArtifact, markdownArtifact] }),
  );
  await page.route('**/api/v1/reports/*/html', (route) => {
    const segments = new URL(route.request().url()).pathname.split('/');
    const id = decodeURIComponent(segments[segments.length - 2] ?? '');
    const body = bodies[id];
    if (body === undefined) {
      return route.fulfill({ status: 404, body: 'unknown report body' });
    }
    return route.fulfill({ status: 200, contentType: 'text/html', body });
  });
}

const reportFrame = (page: Page) => page.locator('.report-preview iframe.report-frame');

test.describe('C report boundary', () => {
  test('a sandboxed HTML report cannot mutate the host page', async ({ page }) => {
    await stubReportApi(page, {
      [HTML_REPORT_ID]: WIDE_HTML_REPORT,
      [MARKDOWN_REPORT_ID]: WIDE_MARKDOWN_REPORT,
    });
    await page.addInitScript((key) => {
      // Start unset; the in-frame sentinel would set it if scripts ran.
      delete (window as unknown as Record<string, unknown>)[key];
    }, PARENT_SENTINEL);
    await page.goto('/reports');
    await page.waitForLoadState('networkidle');

    const frame = reportFrame(page);
    await expect(frame).toBeVisible();
    // The full sandbox: no allow-scripts, no allow-same-origin, no allow-forms.
    await expect(frame).toHaveAttribute('sandbox', '');
    await expect(frame).toHaveAttribute('title', 'Quarterly evidence brief');

    // The authored document really rendered (the reader is not just a shell).
    const frameBody = page.frameLocator('.report-preview iframe.report-frame').locator('h1');
    await expect(frameBody).toHaveText('Quarterly evidence brief');

    // The parent cannot reach into the opaque-origin document, and the sentinel
    // never ran: the parent-only marker is still unset.
    const boundary = await page.evaluate((key) => {
      const el = document.querySelector<HTMLIFrameElement>('.report-preview iframe.report-frame');
      return {
        sandbox: el?.getAttribute('sandbox') ?? null,
        contentDocumentReachable: el?.contentDocument !== null,
        marker: (window as unknown as Record<string, unknown>)[key],
        sentinelAttribute: document.body.getAttribute('data-report-sentinel'),
      };
    }, PARENT_SENTINEL);
    expect(boundary.sandbox).toBe('');
    expect(boundary.contentDocumentReachable).toBe(false);
    expect(boundary.marker).toBeUndefined();
    expect(boundary.sentinelAttribute).toBeNull();
  });

  test('wide HTML report content stays inside the frame and the page does not overflow', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    await stubReportApi(page, {
      [HTML_REPORT_ID]: WIDE_HTML_REPORT,
      [MARKDOWN_REPORT_ID]: WIDE_MARKDOWN_REPORT,
    });
    await page.goto('/reports');
    await page.waitForLoadState('networkidle');

    const frame = reportFrame(page);
    await expect(frame).toBeVisible();
    await expect(
      page.frameLocator('.report-preview iframe.report-frame').locator('table'),
    ).toBeVisible();

    // The 2400px table really overflows its 560px-high frame's viewport...
    const handle = await frame.elementHandle();
    const contentFrame = await handle?.contentFrame();
    expect(contentFrame).not.toBeNull();
    const inner = await contentFrame!.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(inner.scrollWidth).toBeGreaterThan(inner.clientWidth);

    // ...while the report frame is bounded by its card and the document keeps no
    // horizontal scrollbar (contained wide content, not page growth).
    const cardBox = await page.locator('.report-preview').boundingBox();
    const frameBox = await frame.boundingBox();
    expect(cardBox).not.toBeNull();
    expect(frameBox).not.toBeNull();
    expect(frameBox!.width).toBeLessThanOrEqual(cardBox!.width + 1);
    await expectNoPageOverflow(page);
    await expect(page.locator('.report-preview'), 'report card stays in the viewport').toHaveCSS(
      'overflow',
      'hidden',
    );
  });

  test('markdown report bodies stay sanitised and wide content stays contained', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    await stubReportApi(page, {
      [HTML_REPORT_ID]: WIDE_HTML_REPORT,
      [MARKDOWN_REPORT_ID]: WIDE_MARKDOWN_REPORT,
    });
    await page.goto('/reports');
    await page.waitForLoadState('networkidle');

    await page.getByRole('button', { name: /Markdown evidence brief/ }).click();

    const reader = page.locator('.report-markdown-body');
    await expect(reader).toBeVisible();
    await expect(reader.locator('h1')).toHaveText('Markdown evidence brief');

    // Unsafe tags are inert text, never live elements.
    await expect(reader.locator('img')).toHaveCount(0);
    await expect(reader.locator('script')).toHaveCount(0);
    await expect(reader).toContainText('<img src=x');

    // The sentinel in the escaped Markdown must not have reached the host.
    await expect
      .poll(() =>
        page.evaluate(
          (key) => (window as unknown as Record<string, unknown>)[key],
          PARENT_SENTINEL,
        ),
      )
      .toBeUndefined();

    // Wide tables scroll inside the reader; the page itself stays contained.
    await expect(reader.locator('table')).toBeVisible();
    await expect(reader).toHaveCSS('overflow', 'auto');
    await expectNoPageOverflow(page);
  });
});
