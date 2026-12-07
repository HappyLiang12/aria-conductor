import { useState } from 'react';
import type { PanelItem, ToolActivity } from './ariaPanelState';

type ActivityItem = Extract<PanelItem, { kind: 'activity' }>;

/**
 * One turn's tool calls as a single collapsed row (F7: tool activity must not
 * flood the transcript). Collapsed it names the tools and their status;
 * expanded it shows the arguments and result of each call. A restored turn and
 * a live turn render through this same component, so a reconnect changes
 * nothing about how activity reads.
 */

const STATUS_GLYPH: Record<ToolActivity['status'], string> = {
  running: '⟢',
  ok: '✓',
  error: '✕',
};

function durationLabel(tool: ToolActivity): string | null {
  if (tool.durationMs !== undefined) {
    return tool.durationMs < 1000 ? `${tool.durationMs}ms` : `${(tool.durationMs / 1000).toFixed(1)}s`;
  }
  return tool.status === 'running' ? 'running' : null;
}

export function AriaActivityStrip({ item }: { item: ActivityItem }) {
  const [expanded, setExpanded] = useState(!item.collapsed);
  const tools = item.tools;
  const failed = tools.filter((tool) => tool.status === 'error').length;
  const summary = `${tools.length} tool call${tools.length === 1 ? '' : 's'}${failed > 0 ? ` · ${failed} failed` : ''}`;

  return (
    <div className={`ai-activity rounded-lg border bg-muted/40 ${failed > 0 ? 'ai-activity-failed border-destructive/45' : 'border-border'}`}>
      <button
        type="button"
        className="ai-activity-toggle flex w-full items-center gap-2 rounded-lg bg-transparent px-3 py-2 text-left font-sans text-xs leading-[18px] tracking-normal text-muted-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="ai-activity-caret shrink-0 text-muted-foreground" aria-hidden="true">{expanded ? '▾' : '▸'}</span>
        <span className="ai-activity-summary shrink-0 normal-case tracking-normal text-muted-foreground">{summary}</span>
        <span className="ai-activity-tools flex min-w-0 flex-wrap gap-1.5">
          {tools.map((tool, index) => (
            <span key={`${tool.name}:${index}`} className={`ai-activity-tool ai-activity-${tool.status} inline-flex max-w-full items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-muted-foreground`}>
              <span className="ai-activity-glyph" aria-hidden="true">{STATUS_GLYPH[tool.status]}</span>
              <code className="min-w-0 truncate font-mono text-[11px] text-foreground">{tool.name}</code>
              {durationLabel(tool) !== null && (
                <span className="ai-activity-duration tracking-normal text-muted-foreground">{durationLabel(tool)}</span>
              )}
            </span>
          ))}
        </span>
      </button>
      {expanded && (
        <div className="ai-activity-detail flex flex-col gap-2 border-t border-dashed border-border px-3 py-2">
          {tools.map((tool, index) => (
            <div className="ai-activity-entry" key={`detail:${tool.name}:${index}`}>
              <div className="ai-activity-entry-head flex items-center justify-between gap-2 font-sans text-xs leading-[18px] text-muted-foreground">
                <code className="min-w-0 break-all font-mono text-[11px] text-foreground">{tool.name}</code>
                <span className="ai-activity-status normal-case tracking-normal text-muted-foreground">{tool.status}</span>
              </div>
              {tool.args !== undefined && tool.args !== '' && (
                <pre className="ai-activity-json mt-1 max-h-[180px] overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-background p-2 font-mono text-[11px] leading-[18px] text-muted-foreground">{tool.args}</pre>
              )}
              {tool.result !== undefined && tool.result !== '' && (
                <pre className="ai-activity-json mt-1 max-h-[180px] overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-background p-2 font-mono text-[11px] leading-[18px] text-muted-foreground">{tool.result}</pre>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default AriaActivityStrip;
