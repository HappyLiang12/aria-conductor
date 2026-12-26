import { HtmlViewer, MarkdownViewer, renderMarkdown } from './MarkdownViewer';

interface Props {
  content?: string;
  title?: string;
}

// Report bodies are persisted in one of two forms (R10-F2):
//  - LLM-authored full HTML documents (generate/amend/regenerate) -> keep the
//    sandboxed iframe for full isolation.
//  - Captured QA report markdown written verbatim by the QA agent -> render
//    through the shared MarkdownViewer (DOMPurify) so headings/lists are styled
//    instead of showing raw `##` / `-` symbols.
function looksLikeHtmlDocument(content: string): boolean {
  return /<!doctype\s+html|<\s*html[\s>]|<\s*body[\s>]/i.test(content);
}

/**
 * A workflow REPORT node's prompt is sanitized HTML written as a fragment
 * (`<h1>…</h1><p>…</p><div>…</div>`) with no document wrapper. Treat a leading
 * structural block tag as HTML so its markup renders instead of showing as
 * escaped markdown text; prose markdown stays on the markdown path.
 */
function looksLikeHtmlFragment(content: string): boolean {
  return /^<(?:h[1-6]|p|div|section|article|table|ul|ol|dl|blockquote|pre|header|footer|main|figure|hr)\b/i
    .test(content.trim());
}

const CHILD_BLOCK_HTML_TAG =
  /<(?:h[1-6]|p|div|section|article|table|ul|ol|dl|blockquote|pre|header|footer|main|figure|hr)\b/i;

/**
 * Workflow REPORT templates wrap a node's raw Markdown in a plain `<div>`. When
 * that div holds no child block HTML, convert its inner Markdown so headings,
 * bold text, lists and code blocks render as real elements; DOMPurify still
 * sanitizes the combined fragment in HtmlViewer.
 */
function renderMarkdownDivs(fragment: string): string {
  return fragment.replace(
    /<div\b([^>]*)>([\s\S]*?)<\/div>/gi,
    (match, attrs: string, inner: string) => {
      if (inner.trim() === '' || CHILD_BLOCK_HTML_TAG.test(inner)) return match;
      return `<div${attrs}>${renderMarkdown(inner)}</div>`;
    },
  );
}

/**
 * Defensive extraction for reports saved before the backend learned to strip a
 * model's prose preamble: a fenced block wins wherever it sits, then an HTML
 * document that starts after an introduction, and only then the trimmed text.
 * Without this, an old artifact would render its "Here is the report…" line as
 * body (or as raw markdown) instead of the document it embeds.
 */
export function extractCleanHtml(content: string): string {
  const raw = content ?? '';
  const trimmed = raw.trim();
  // A workflow HTML fragment may itself contain a Markdown code fence; never
  // mistake that inner fence for a report wrapper around the whole fragment.
  if (looksLikeHtmlFragment(trimmed)) return trimmed;
  const fenced = /```(?:html)?\s*([\s\S]*?)```/i.exec(raw);
  if (fenced) return fenced[1].trim();

  const open = /<!doctype\s+html|<html[\s>]/i.exec(raw);
  if (open) {
    const start = open.index;
    const close = raw.toLowerCase().lastIndexOf('</html>');
    const slice =
      close >= start ? raw.slice(start, close + '</html>'.length) : raw.slice(start);
    return slice.trim();
  }

  return raw.trim();
}

/**
 * The report body is a read-only result surface (C17): it renders the persisted
 * artifact and never owns generate/amend/regenerate/archive. The named region
 * keeps that boundary explicit in the accessibility tree and lets the page keep
 * its mutation controls outside the reader.
 *
 * C17 containment: the markdown column scrolls horizontally (`min-w-0` +
 * `overflow-auto`) and the frame is bounded to its container (`max-w-full`), so
 * wide report content cannot widen the page. Painted overflow is browser
 * evidence (`e2e/ui-c-report-boundary.spec.ts`); the unit tests pin structure
 * only.
 */
export function ReportContentViewer({ content, title }: Props) {
  const body = extractCleanHtml(content ?? '');
  const isDocument = looksLikeHtmlDocument(body);
  const isFragment = !isDocument && looksLikeHtmlFragment(body);

  return (
    <div
      className="report-body-reader min-w-0 max-w-full"
      data-readonly="true"
      role="region"
      aria-label="Report body (read-only)"
    >
      {isDocument ? (
        <iframe
          className="report-frame block h-[560px] w-full max-w-full rounded-lg border-0 bg-background"
          title={title}
          sandbox=""
          srcDoc={body}
        />
      ) : (
        <div className="report-markdown-body h-[560px] max-w-full min-w-0 overflow-auto rounded-lg bg-card p-6 text-sm leading-relaxed text-card-foreground">
          {isFragment ? (
            <HtmlViewer content={renderMarkdownDivs(body)} />
          ) : (
            <MarkdownViewer content={body || '_Loading report…_'} />
          )}
        </div>
      )}
    </div>
  );
}

export default ReportContentViewer;
