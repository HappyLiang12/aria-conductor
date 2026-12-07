import { formatApprovalArguments } from '../utils/approvalArguments';
import type { Approval } from '../types';

/**
 * F7 (SDD hardening): the tool correlation an approval may carry.
 *
 * The bridge/api lanes add nullable `toolName` + `arguments` to approval rows.
 * Both are optional on purpose: an approval from an older backend (or one whose
 * ask carries no tool detail) renders nothing here, and the surrounding row
 * keeps its reason/content copy. Arguments are pretty-printed and redacted by
 * `formatApprovalArguments`, so a credential inside a tool parameter never
 * reaches the DOM.
 *
 * `includeToolName` is false on surfaces that already name the tool (the Review
 * queue's row title, the native-permission facts); arguments still render.
 *
 * Task 07 (C): the block declares its own 12/18 metadata scale and a contained,
 * wrapping argument surface instead of the retired `.ask-tool`/`.ask-args` paint;
 * `.ask-args` stays in the stylesheet for the Aria decision cards that still
 * consume it.
 */
export function ApprovalToolDetails({
  ask,
  includeToolName = true,
}: {
  ask: Approval;
  includeToolName?: boolean;
}) {
  const toolName = typeof ask.toolName === 'string' ? ask.toolName.trim() : '';
  const args = formatApprovalArguments(ask.arguments ?? null);
  if (!args && (!includeToolName || !toolName)) return null;

  return (
    <div className="grid gap-1.5" data-testid="approval-tool-details">
      {includeToolName && toolName && (
        <div className="font-mono text-[12px] leading-[18px] break-words text-muted-foreground">
          tool {toolName}
        </div>
      )}
      {args && (
        <>
          <div className="text-[12px] leading-[18px] font-medium tracking-wide text-muted-foreground uppercase">
            Arguments (redacted)
          </div>
          <pre
            className="m-0 max-h-45 overflow-auto rounded-sm border border-border bg-muted/30 p-2 font-mono text-[12px] leading-[18px] break-words whitespace-pre-wrap text-muted-foreground"
            data-testid="approval-arguments"
          >
            {args}
          </pre>
        </>
      )}
    </div>
  );
}

export default ApprovalToolDetails;
