import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { ReportContentViewer } from '../ReportContentViewer';

describe('ReportContentViewer', () => {
  it('renders captured markdown report content as HTML headings and lists', () => {
    const markdown = '## Summary\n\n- passed\n- failed\n- skipped';
    const { container } = render(
      <ReportContentViewer content={markdown} title="SDD QA Report" />,
    );

    // Styled elements, not raw markdown symbols.
    expect(container.querySelector('h2')?.textContent).toBe('Summary');
    expect(container.querySelector('ul')).not.toBeNull();
    expect(container.querySelectorAll('li').length).toBe(3);
    // No raw markdown markers leak into the output.
    expect(container.textContent).not.toContain('##');
    expect(container.textContent).not.toContain('- passed');
    // Markdown is rendered inline (no iframe needed for already-sanitised text).
    expect(container.querySelector('iframe')).toBeNull();
  });

  it('keeps the sandboxed iframe for full HTML report documents', () => {
    const html =
      '<!DOCTYPE html><html><head><style>body{color:#111}</style></head>' +
      '<body><h1>Weekly Report</h1><p>hello world</p></body></html>';
    const { container } = render(<ReportContentViewer content={html} title="Weekly" />);

    const frame = container.querySelector('iframe');
    expect(frame).not.toBeNull();
    expect(frame?.getAttribute('srcDoc')).toContain('Weekly Report');
  });

  it('renders a sanitized HTML fragment as real headings and paragraphs', () => {
    const fragment =
      '<h1>Research Report</h1><p>Key findings from the research step.</p>' +
      '<div><script>window.__reportX = 1</script><p>Detail</p></div>';
    const { container } = render(
      <ReportContentViewer content={fragment} title="Research Report" />,
    );

    expect(container.querySelector('h1')?.textContent).toBe('Research Report');
    expect(container.querySelectorAll('p')).toHaveLength(2);
    expect(container.querySelector('.spec-review-markdown div p')?.textContent).toBe('Detail');
    // Real elements, not escaped angle-bracket text.
    expect(container.textContent).not.toContain('<h1>');
    expect(container.textContent).not.toContain('<p>');
    expect(container.textContent).not.toContain('<div>');
    expect(container.querySelector('script')).toBeNull();
  });

  it('renders markdown wrapped inside a fragment div as real elements', () => {
    const fragment =
      '<h1>Research Report</h1><div>## Summary\n\n**bold** claim\n\n- one\n- two\n\n```js\nconst x = 1;\n```</div>';
    const { container } = render(
      <ReportContentViewer content={fragment} title="Research Report" />,
    );

    expect(container.querySelector('h1')?.textContent).toBe('Research Report');
    expect(container.querySelector('.spec-review-markdown div h2')?.textContent).toBe('Summary');
    expect(container.querySelector('.spec-review-markdown div strong')?.textContent).toBe('bold');
    expect(container.querySelectorAll('.spec-review-markdown div li')).toHaveLength(2);
    expect(container.querySelector('.spec-review-markdown div pre code')?.textContent)
      .toBe('const x = 1;');
    expect(container.textContent).not.toContain('## Summary');
  });

  it('strips a prose preamble and fence, rendering only the embedded HTML document', () => {
    const content =
      'Sure, here is the report you asked for:\n\n```html\n' +
      '<!DOCTYPE html><html><body><h1>Weekly Report</h1><p>hello world</p></body></html>\n' +
      '```\n\nLet me know if you would like any changes.';
    const { container } = render(<ReportContentViewer content={content} title="Weekly" />);

    const frame = container.querySelector('iframe');
    expect(frame).not.toBeNull();
    const srcDoc = frame?.getAttribute('srcDoc') ?? '';
    expect(srcDoc).toContain('Weekly Report');
    expect(srcDoc).not.toContain('Sure, here is the report');
    expect(srcDoc).not.toContain('Let me know');
    expect(srcDoc).not.toContain('```');
  });

  it('renders a raw HTML document that follows a prose preamble', () => {
    const content =
      'Here you go:\n\n<!doctype html><html><body><h1>Summary</h1></body></html>\n\nHope that helps.';
    const { container } = render(<ReportContentViewer content={content} title="Summary" />);

    const frame = container.querySelector('iframe');
    expect(frame).not.toBeNull();
    const srcDoc = frame?.getAttribute('srcDoc') ?? '';
    expect(srcDoc).toContain('Summary');
    expect(srcDoc).not.toContain('Here you go');
    expect(srcDoc).not.toContain('Hope that helps');
  });

  // Task 15 characterization, NOT RED: `sandbox=""` already existed. This pins
  // the structural boundary only. Actual iframe execution isolation belongs to
  // the browser case in e2e/ui-c-report-boundary.spec.ts; jsdom cannot claim it.
  it('retains a fully sandboxed HTML report boundary', () => {
    const { container } = render(
      <ReportContentViewer content="<!doctype html><html><body>Report</body></html>" title="Report" />,
    );
    const frame = container.querySelector('iframe');
    expect(frame).not.toBeNull();
    expect(frame).toHaveAttribute('sandbox', '');
  });

  // Task 15 RED: the reader must declare itself as the read-only report body,
  // so page mutation controls (generate/amend/regenerate/archive) stay outside
  // the content boundary the operator is reading.
  it('exposes the report body as a declared read-only region', () => {
    const { container } = render(<ReportContentViewer content="## Summary" title="Report" />);

    const region = container.querySelector('[data-readonly="true"]');
    expect(region).not.toBeNull();
    expect(region).toHaveAttribute('aria-label', 'Report body (read-only)');
    expect(region).toContainElement(container.querySelector('.report-markdown-body'));
  });

  // Task 15 RED (structure only): C17 containment. jsdom has no layout engine,
  // so this pins the classes the browser applies; the painted wide-content
  // overflow is asserted in e2e/ui-c-report-boundary.spec.ts.
  it('declares contained reading for wide markdown and HTML report bodies', () => {
    const markdown = '| Token | Risk |\n| --- | --- |\n| ' + 'x'.repeat(240) + ' | High |';
    const markdownRender = render(<ReportContentViewer content={markdown} title="Wide" />);
    const body = markdownRender.container.querySelector('.report-markdown-body') as HTMLElement;
    expect(body).toHaveClass('min-w-0', 'max-w-full', 'overflow-auto');
    expect(body.querySelector('table')).not.toBeNull();
    markdownRender.unmount();

    const htmlRender = render(
      <ReportContentViewer content="<!doctype html><html><body>Report</body></html>" title="Wide" />,
    );
    const frame = htmlRender.container.querySelector('iframe');
    expect(frame).toHaveClass('w-full', 'max-w-full');
  });

  // Task 15 K pin: Markdown report bodies keep the sanitised path. Unsafe tags
  // remain inert text; nothing is promoted to a live element.
  it('sanitises unsafe markdown report content', () => {
    const markdown =
      '# Safe\n\n<script>window.__reportX = 1</script>\n\n' +
      '<img src=x onerror="window.__reportX = 1">';
    const { container } = render(<ReportContentViewer content={markdown} title="Safe" />);

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<script>');
  });
});
