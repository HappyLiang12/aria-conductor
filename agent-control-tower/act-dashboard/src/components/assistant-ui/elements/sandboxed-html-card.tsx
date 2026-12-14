import { useState } from 'react';
import { Code2, Eye } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface SandboxedHtmlCardProps {
  code: string;
}

/**
 * An inline AG-UI surface: an assistant reply that contains an HTML document is
 * rendered as a scripts-only sandbox (no same-origin, so the frame cannot reach
 * the dashboard's storage, cookies or DOM) instead of a wall of escaped source.
 * The source stays one click away behind the toggle.
 */
export function SandboxedHtmlCard({ code }: SandboxedHtmlCardProps) {
  const [showSource, setShowSource] = useState(false);

  return (
    <figure
      className="my-3 overflow-hidden rounded-lg border border-border bg-card"
      data-testid="sandboxed-html-card"
    >
      <figcaption className="flex flex-wrap items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-xs leading-[18px] text-muted-foreground">
        <Code2 aria-hidden="true" className="size-3.5" />
        <span className="font-medium text-foreground">HTML preview</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="ml-auto h-7 px-2"
          aria-expanded={showSource}
          onClick={() => setShowSource((current) => !current)}
        >
          {showSource ? <Eye aria-hidden="true" /> : <Code2 aria-hidden="true" />}
          {showSource ? 'Back to preview' : 'View HTML source'}
        </Button>
      </figcaption>
      {showSource ? (
        <pre
          className="m-0 max-h-64 overflow-auto p-3 font-mono text-xs leading-[18px] whitespace-pre-wrap break-words text-muted-foreground"
          data-testid="sandboxed-html-source"
        >
          {code}
        </pre>
      ) : (
        <iframe
          sandbox="allow-scripts"
          title="HTML preview"
          srcDoc={code}
          className="h-64 w-full border-0 bg-white"
          data-testid="sandboxed-html-frame"
        />
      )}
    </figure>
  );
}

const FENCED_BLOCK_RE = /```[^\n]*\n[\s\S]*?```/g;
// A bare HTML document in the prose (no fence). One alternation, so a doctype
// document is matched once and the replacement is not re-scanned.
const BARE_HTML_DOC_RE = /<!doctype html[\s\S]*?<\/html>|<html\b[\s\S]*?<\/html>/gi;

function wrapBareHtmlDocuments(segment: string): string {
  return segment.replace(
    BARE_HTML_DOC_RE,
    (document) => `\n\n\`\`\`html\n${document}\n\`\`\`\n\n`,
  );
}

/**
 * Fenced blocks are already handled by the markdown renderer (the `html`
 * language renders the preview card). This only lifts a bare
 * `<!DOCTYPE html>…</html>` document out of the prose into the same fenced
 * path, leaving fenced blocks untouched so they are never wrapped twice.
 */
export function preprocessAriaMarkdown(text: string): string {
  if (!text || !/<html[\s>]/i.test(text)) return text;
  const parts: { text: string; fenced: boolean }[] = [];
  let position = 0;
  FENCED_BLOCK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FENCED_BLOCK_RE.exec(text)) !== null) {
    if (match.index > position) {
      parts.push({ text: text.slice(position, match.index), fenced: false });
    }
    parts.push({ text: match[0], fenced: true });
    position = match.index + match[0].length;
  }
  if (position < text.length) parts.push({ text: text.slice(position), fenced: false });
  return parts
    .map((part) => (part.fenced ? part.text : wrapBareHtmlDocuments(part.text)))
    .join('');
}

export default SandboxedHtmlCard;
