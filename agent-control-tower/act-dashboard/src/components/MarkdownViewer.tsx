import DOMPurify from 'dompurify';

interface Props {
  content?: string;
  className?: string;
}

// Bounded, dependency-free markdown renderer. NOT a full markdown engine:
// it handles the constructs spec reviews actually emit — fenced code blocks,
// pipe tables, headings, unordered/ordered lists, bold, inline code, links,
// and paragraphs. Blocks are split first (code fences isolated BEFORE any
// inline parsing so their content is never interpreted), then each block is
// rendered. All text is HTML-escaped up front; output is sanitised by
// DOMPurify at the call site.
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Inline spans. Inline-code spans are lifted out first (placeholder swap) so
// their content is never touched by the other rules, then restored as <code>.
function renderInline(md: string): string {
  const codes: string[] = [];
  let out = md.replace(/`([^`]+)`/g, (_m, code: string) => `\u0000${codes.push(code) - 1}\u0000`);
  out = out
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(
      /\[([^\]]+)\]\(([^)\s]+)\)/g,
      (_m, text: string, url: string) =>
        `<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`,
    );
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => `<code>${codes[Number(i)]}</code>`);
}

const FENCE_RE = /^```/;
const TABLE_SEP_RE = /^\s*\|[\s:|-]+\|\s*$/;
const TABLE_ROW_RE = /^\s*\|.+\|\s*$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const UL_ITEM_RE = /^-\s+(.*)$/;
const OL_ITEM_RE = /^\s*\d+\.\s+(.*)$/;
// Lines that start a new block while a paragraph is being gathered.
const BLOCK_START_RE = /^(#{1,6})\s+|```|^-\s+|^\s*\d+\.\s+/;

function parseRow(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function renderTable(lines: string[], startIndex: number): { html: string; next: number } {
  const header = parseRow(lines[startIndex]);
  let i = startIndex + 2; // skip header + separator
  const body: string[][] = [];
  while (i < lines.length && /^\s*\|/.test(lines[i]) && lines[i].trim() !== '') {
    body.push(parseRow(lines[i]));
    i++;
  }
  const thead = `<thead><tr>${header.map((c) => `<th>${renderInline(escapeHtml(c))}</th>`).join('')}</tr></thead>`;
  const tbody = `<tbody>${body
    .map((row) => `<tr>${row.map((c) => `<td>${renderInline(escapeHtml(c))}</td>`).join('')}</tr>`)
    .join('')}</tbody>`;
  return { html: `<table>${thead}${tbody}</table>`, next: i };
}

function toHtml(md: string): string {
  // Normalize CRLF/CR to LF first: a trailing \r would otherwise ride along on
  // every line and break the heading/list/table regex matches below.
  const normalized = md.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const blocks: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // Fenced code FIRST — content is escaped verbatim, never inline-parsed.
    if (FENCE_RE.test(line.trim())) {
      const lang = line.trim().slice(3).trim();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !FENCE_RE.test(lines[i].trim())) {
        buf.push(lines[i]);
        i++;
      }
      i++; // consume closing fence (or run off the end of an unclosed block)
      const cls = lang ? ` class="language-${lang}"` : '';
      blocks.push(`<pre><code${cls}>${escapeHtml(buf.join('\n'))}</code></pre>`);
      continue;
    }

    // Pipe table: header row + --- separator + body rows.
    if (TABLE_ROW_RE.test(line) && i + 1 < lines.length && TABLE_SEP_RE.test(lines[i + 1])) {
      const t = renderTable(lines, i);
      blocks.push(t.html);
      i = t.next;
      continue;
    }

    // Headings.
    const h = HEADING_RE.exec(line);
    if (h) {
      const level = h[1].length;
      blocks.push(`<h${level}>${renderInline(escapeHtml(h[2]))}</h${level}>`);
      i++;
      continue;
    }

    // Unordered list.
    if (UL_ITEM_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && UL_ITEM_RE.test(lines[i])) {
        items.push(UL_ITEM_RE.exec(lines[i])![1]);
        i++;
      }
      blocks.push(`<ul>${items.map((it) => `<li>${renderInline(escapeHtml(it))}</li>`).join('')}</ul>`);
      continue;
    }

    // Ordered list.
    if (OL_ITEM_RE.test(line)) {
      const items: string[] = [];
      while (i < lines.length && OL_ITEM_RE.test(lines[i])) {
        items.push(OL_ITEM_RE.exec(lines[i])![1]);
        i++;
      }
      blocks.push(`<ol>${items.map((it) => `<li>${renderInline(escapeHtml(it))}</li>`).join('')}</ol>`);
      continue;
    }

    // Blank lines separate blocks.
    if (line.trim() === '') {
      i++;
      continue;
    }

    // Paragraph: consecutive non-blank lines that don't start another block.
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() !== '' && !BLOCK_START_RE.test(lines[i])) {
      para.push(lines[i]);
      i++;
    }
    if (para.length === 0) {
      // Line starts with something block-like we don't handle (e.g. a lone
      // "|" row without a separator) — keep it as literal paragraph text.
      para.push(line);
      i++;
    }
    blocks.push(`<p>${renderInline(escapeHtml(para.join('\n'))).replace(/\n/g, '<br/>')}</p>`);
  }
  return blocks.join('\n');
}

// The legacy unlayered `.spec-review-markdown` rules are retired (Task 05);
// the reader now declares the C hierarchy itself so utilities stay authoritative
// in both themes. `spec-review-markdown` remains the stable test/consumer hook.
// C17 containment: the retired block carried `word-break: break-word`; the
// reader replaces it with `break-words` (overflow-wrap) on the column plus a
// `table-fixed`/per-cell break so long unbroken tokens and wide tables wrap
// instead of forcing document-level horizontal scroll. Painted overflow is a
// browser concern; jsdom can only assert the classes and structure below.
const READER_CLASSES = [
  'min-w-0 break-words text-sm leading-[22px] text-muted-foreground',
  '[&>*:first-child]:mt-0',
  '[&_h1]:mt-4 [&_h1]:mb-2 [&_h1]:text-[18px] [&_h1]:leading-[26px] [&_h1]:font-semibold [&_h1]:text-foreground',
  '[&_h2]:mt-4 [&_h2]:mb-2 [&_h2]:text-[14px] [&_h2]:leading-[22px] [&_h2]:font-semibold [&_h2]:text-foreground',
  '[&_h3]:mt-3 [&_h3]:mb-1.5 [&_h3]:text-[14px] [&_h3]:leading-[22px] [&_h3]:font-semibold [&_h3]:text-foreground',
  '[&_h4]:mt-3 [&_h4]:mb-1.5 [&_h4]:text-[14px] [&_h4]:leading-[22px] [&_h4]:font-semibold [&_h4]:text-foreground',
  '[&_h5]:mt-3 [&_h5]:mb-1.5 [&_h5]:text-[14px] [&_h5]:leading-[22px] [&_h5]:font-semibold [&_h5]:text-foreground',
  '[&_h6]:mt-3 [&_h6]:mb-1.5 [&_h6]:text-[14px] [&_h6]:leading-[22px] [&_h6]:font-semibold [&_h6]:text-foreground',
  '[&_p]:my-1.5',
  '[&_ul]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5',
  '[&_code]:rounded-sm [&_code]:border [&_code]:border-border [&_code]:bg-muted [&_code]:px-1 [&_code]:text-xs',
  '[&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:border [&_pre]:border-border [&_pre]:bg-muted [&_pre]:p-2.5',
  '[&_pre_code]:border-0 [&_pre_code]:bg-transparent [&_pre_code]:p-0',
  '[&_a]:text-link [&_a]:underline [&_a]:underline-offset-2',
  '[&_table]:my-2 [&_table]:w-full [&_table]:table-fixed [&_table]:border-collapse [&_table]:text-xs',
  '[&_th]:border [&_th]:border-border [&_th]:bg-muted [&_th]:break-words [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:text-foreground',
  '[&_td]:border [&_td]:border-border [&_td]:break-words [&_td]:px-2 [&_td]:py-1 [&_td]:text-left',
].join(' ');

export function renderMarkdown(md: string): string {
  return toHtml(md);
}

export function MarkdownViewer({ content, className }: Props) {
  // ADD_ATTR keeps target/rel on self-generated safe anchors (DOMPurify's
  // default allowlist drops them). C17/C3.3: the reader keeps the sanitised
  // contract class and declares the 14/22 reading scale + contained overflow.
  const html = DOMPurify.sanitize(toHtml(content ?? ''), { ADD_ATTR: ['target', 'rel'] });
  return (
    <div
      className={`spec-review-markdown ${READER_CLASSES} ${className ?? ''}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

// A sanitized HTML fragment (e.g. a workflow REPORT prompt) rendered through the
// same reader surface and containment contract as markdown.
export function HtmlViewer({ content, className }: Props) {
  const html = DOMPurify.sanitize(content ?? '');
  return (
    <div
      className={`spec-review-markdown ${READER_CLASSES} ${className ?? ''}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export default MarkdownViewer;
