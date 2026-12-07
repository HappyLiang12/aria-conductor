import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { getWorkspaceDiff } from '../api/workspace';
import { Button } from './ui/button';

/**
 * Code-diff preview for a run's workspace, shown at push/PR approval gates so an operator can see
 * exactly what the agent is about to push before approving. Lazily fetches on expand.
 *
 * Task 07 (C): the preview is read-only evidence on the shared token surfaces —
 * a 14/22 body, a 12/18 state line and a contained, wrapping mono block — with
 * no inline hex/`var(--…)` fallbacks. It takes no decision of its own; the
 * approval stays in the authorized decision zone around it.
 */
export default function DiffPreview({ runId }: { runId: string }) {
  const [open, setOpen] = useState(false);
  const { data, isLoading, error } = useQuery({
    queryKey: ['workspace-diff', runId],
    queryFn: () => getWorkspaceDiff(runId),
    enabled: open,
  });

  return (
    <div className="diff-preview mt-2 grid gap-2" data-testid="diff-preview">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        {open ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
        {open ? 'Hide code diff' : 'View code diff'}
      </Button>
      {open && (
        <div className="grid gap-2">
          {isLoading && (
            <div className="text-xs leading-[18px] text-muted-foreground">Loading diff…</div>
          )}
          {error && (
            <div className="text-sm leading-[22px] text-destructive">Failed to load diff.</div>
          )}
          {data && !data.hasWorkspace && (
            <div className="text-xs leading-[18px] text-muted-foreground">
              No workspace for this run yet.
            </div>
          )}
          {data && data.hasWorkspace && (
            <>
              {data.summary && (
                <pre className="m-0 overflow-auto rounded-sm border border-border bg-muted/30 p-2 font-mono text-[12px] leading-[18px] break-words whitespace-pre-wrap text-muted-foreground">
                  {data.summary}
                </pre>
              )}
              <pre className="m-0 max-h-80 overflow-auto rounded-sm border border-border bg-muted/30 p-2 font-mono text-[12px] leading-[18px] break-words whitespace-pre-wrap text-muted-foreground">
                {data.diff || '(no uncommitted changes)'}
              </pre>
              {data.truncated && (
                <div className="text-xs leading-[18px] text-muted-foreground">Diff truncated.</div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
