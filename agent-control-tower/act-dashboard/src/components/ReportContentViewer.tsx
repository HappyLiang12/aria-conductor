import { MarkdownViewer } from './MarkdownViewer';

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
  const body = content ?? '';

  return (
    <div
      className="report-body-reader min-w-0 max-w-full"
      data-readonly="true"
      role="region"
      aria-label="Report body (read-only)"
    >
      {looksLikeHtmlDocument(body) ? (
        <iframe
          className="report-frame block h-[560px] w-full max-w-full rounded-lg border-0 bg-background"
          title={title}
          sandbox=""
          srcDoc={body}
        />
      ) : (
        <div className="report-markdown-body h-[560px] max-w-full min-w-0 overflow-auto rounded-lg bg-card p-6 text-sm leading-relaxed text-card-foreground">
          <MarkdownViewer content={body || '_Loading report…_'} />
        </div>
      )}
    </div>
  );
}

export default ReportContentViewer;
