import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, TriangleAlert, Zap } from 'lucide-react';
import {
  scanHousekeeping,
  executeHousekeeping,
  type HousekeepingScanResult,
} from '../api/housekeeping';
import { useWebSocketContext } from './Layout';
import { presentError } from '../api/errorPresentation';
import { ErrorNotice } from './ErrorNotice';
import { ConfirmDialog } from './ConfirmDialog';
import { Button } from './ui/button';
import { Card, CardContent, CardHeader } from './ui/card';
import { ChoiceControl } from './ui/choice-control';

/** Default category selection: stuck + approvals are opt-in (destructive-adjacent). */
const DEFAULT_CHECKED: Record<string, boolean> = {
  runs: true,
  stuck: false,
  kanban: true,
  agents: true,
  approvals: false,
};

const CATEGORY_LABELS: Record<string, string> = {
  runs: 'Terminal runs',
  stuck: 'Stuck / paused runs (opt-in)',
  kanban: 'Finished kanban cards',
  agents: 'Leftover test agents',
  approvals: 'Expired pending approvals',
};

/**
 * Housekeeping H1: scan leftovers, preview a dry-run plan, and execute a
 * confirm-gated cleanup batch. Completion (audit.HOUSEKEEPING_EXECUTED)
 * refreshes the affected lists; housekeeping.progress feeds the status line.
 *
 * C (Task 08): selection, preview, confirmation and result all read at the C
 * component scale. The cleanup stays governed — the preview is a named,
 * non-destructive dialog that can only close, and the destructive batch is
 * the shared Cancel-first `ConfirmDialog`. A click on the preview never
 * executes; the observed counts and per-category failures are preserved.
 */
export default function HousekeepingPanel() {
  const queryClient = useQueryClient();
  const { lastMessage } = useWebSocketContext();

  const [scanEnabled, setScanEnabled] = useState(false);
  const [checked, setChecked] = useState<Record<string, boolean>>({ ...DEFAULT_CHECKED });
  const [includeStuck] = useState(true);
  const [dryRunOpen, setDryRunOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [progress, setProgress] = useState<string>('');
  const [receipt, setReceipt] = useState<string>('');
  const [receiptFailed, setReceiptFailed] = useState(false);
  // Which preview row's technical id was just copied (debugging affordance).
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // `executeHousekeeping` is operator-only server-side: a refusal has to read as
  // the operator-session notice, not as a transport message in the receipt line.
  const [executeError, setExecuteError] = useState<unknown | null>(null);
  const previewId = useId();
  const previewCloseRef = useRef<HTMLButtonElement>(null);

  const scanQuery = useQuery<HousekeepingScanResult>({
    queryKey: ['housekeeping', 'scan', includeStuck],
    queryFn: () => scanHousekeeping(includeStuck),
    enabled: scanEnabled,
    staleTime: 10_000,
  });

  // WS: progress line + completion invalidation.
  useEffect(() => {
    if (!lastMessage) return;
    if (lastMessage.type === 'housekeeping.progress') {
      const p = lastMessage.payload ?? {};
      setProgress(
        `cleaning ${p.category ?? ''}… cleared=${p.cleared ?? 0} failed=${p.failed ?? 0}`,
      );
    }
    if (lastMessage.type === 'audit.HOUSEKEEPING_EXECUTED') {
      setProgress('');
      setReceipt(String((lastMessage.payload as Record<string, unknown> | undefined)?.details ?? 'cleanup complete'));
      queryClient.invalidateQueries({ queryKey: ['runs'] });
      queryClient.invalidateQueries({ queryKey: ['kanban-items'] });
      queryClient.invalidateQueries({ queryKey: ['agents'] });
      queryClient.invalidateQueries({ queryKey: ['approvals'] });
      queryClient.invalidateQueries({ queryKey: ['housekeeping'] });
    }
  }, [lastMessage, queryClient]);

  const categories = useMemo(() => scanQuery.data?.categories ?? [], [scanQuery.data]);
  // Task 08 review P2: a failed REFETCH keeps the previous scan's measured rows,
  // but says they are stale — the actionable plan is built from older data. A
  // scan that never produced data keeps the plain error notice instead.
  const scanFailure = scanQuery.isError
    ? presentError(scanQuery.error, 'The housekeeping scan failed.')
    : null;
  const scanStale = scanFailure !== null && scanQuery.data !== undefined;
  const selected = categories.filter((c) => checked[c.key]).map((c) => c.key);
  const selectedCount = categories
    .filter((c) => checked[c.key])
    .reduce((total, c) => total + c.count, 0);

  // The preview is operator-facing: name the item by title · status · age and
  // keep the technical id behind an explicit copy action for debugging.
  const describeItem = (p: { title: string; status: string; age: string }) =>
    [p.title, p.status, p.age].filter(Boolean).join(' · ');

  const copyReference = async (id: string) => {
    try {
      await navigator.clipboard?.writeText(id);
      setCopiedId(id);
    } catch {
      // Clipboard access can be denied; the row keeps offering another attempt.
    }
  };

  const previewPlan = useMemo(
    () =>
      categories
        .filter((c) => checked[c.key])
        .map(
          (c) =>
            `# ${c.key} — ${c.count} item(s)\n${c.preview
              .map((p) => `  DELETE/RETIRE ${describeItem(p)}`)
              .join('\n')}`,
        )
        .join('\n'),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [categories, checked],
  );

  // A named, non-destructive dialog: Close is the only action, Escape and the
  // backdrop dismiss it, and focus returns to the preview opener.
  useEffect(() => {
    if (!dryRunOpen) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    previewCloseRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDryRunOpen(false);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        previewCloseRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, [dryRunOpen]);

  const runExecute = async () => {
    setConfirmOpen(false);
    setExecuteError(null);
    try {
      const result = await executeHousekeeping({
        categories: selected,
        includeStuck: checked.stuck,
        confirm: true,
      });
      const failed = result.categories.reduce((n, r) => n + r.failed, 0);
      setReceiptFailed(failed > 0);
      setReceipt(
        result.categories
          .map((r) => `${r.key}: cleared=${r.cleared} failed=${r.failed} skipped=${r.skipped}`)
          .join(' · '),
      );
    } catch (e) {
      // Nothing was confirmed as cleared, so the old receipt would be a claim
      // this call cannot make.
      setReceipt('');
      setReceiptFailed(false);
      setExecuteError(e);
    }
  };

  return (
    <Card className="mb-4 gap-0">
      <CardHeader className="flex flex-row items-center justify-between gap-2 border-b border-border">
        <h2 className="text-[14px] leading-[22px] font-semibold text-card-foreground">
          Housekeeping
        </h2>
        <Button
          size="sm"
          disabled={scanQuery.isFetching}
          onClick={() => setScanEnabled(true)}
        >
          <Zap className="size-4" aria-hidden />
          {scanQuery.isFetching ? 'Scanning…' : 'Scan leftovers'}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3" aria-busy={scanQuery.isFetching || undefined}>
        {scanQuery.isLoading && (
          <div className="text-[12px] leading-[18px] text-muted-foreground">
            Scanning leftovers…
          </div>
        )}
        {scanFailure && (
          scanStale ? (
            <div
              role="status"
              data-testid="housekeeping-scan-stale"
              className="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-[12px] leading-[18px] text-warning"
            >
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span className="min-w-0 break-words wrap-anywhere">
                The latest scan failed — showing the previous scan. {scanFailure.text}
              </span>
            </div>
          ) : (
            <ErrorNotice presented={scanFailure} />
          )
        )}

        {scanQuery.isSuccess && !scanQuery.isError && categories.length === 0 && (
          <div className="rounded-md border border-border bg-muted/20 px-3 py-3 text-sm leading-[22px] text-muted-foreground">
            Nothing to clean up. The scan found no leftovers.
          </div>
        )}

        {categories.map((c) => (
          <div key={c.key} className="rounded-md border border-border bg-muted/20 px-3 py-2">
            <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-[13px] leading-5">
              <ChoiceControl
                type="checkbox"
                checked={checked[c.key] ?? false}
                onChange={(e) => setChecked((prev) => ({ ...prev, [c.key]: e.target.checked }))}
              />
              <strong className="font-semibold break-words text-foreground">
                {CATEGORY_LABELS[c.key] ?? c.key}
              </strong>
              <span className="ml-auto font-mono tabular-nums text-primary">{c.count}</span>
            </label>
            {c.preview.length > 0 && (
              <details className="mt-1 text-muted-foreground">
                <summary className="cursor-pointer text-[12px] leading-[18px]">sample</summary>
                <ul className="mt-1 list-disc pl-5 font-mono text-[12px] leading-[18px]">
                  {c.preview.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center gap-2 break-words wrap-anywhere">
                      <span>{describeItem(p)}</span>
                      <button
                        type="button"
                        className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-foreground hover:bg-muted"
                        aria-label={`Copy reference for ${p.title}`}
                        onClick={() => copyReference(p.id)}
                      >
                        {copiedId === p.id ? 'Copied' : 'Copy reference'}
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        ))}

        {categories.length > 0 && (
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <span className="text-[12px] leading-[18px] text-muted-foreground">
              {selected.length} categories selected
            </span>
            <span className="flex-1" />
            <Button
              variant="outline"
              size="sm"
              disabled={!selected.length}
              onClick={() => setDryRunOpen(true)}
            >
              Dry-run preview
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={!selected.length}
              onClick={() => setConfirmOpen(true)}
            >
              Execute cleanup…
            </Button>
          </div>
        )}

        {progress && (
          <div className="font-mono text-[12px] leading-[18px] text-muted-foreground">{progress}</div>
        )}
        {receipt && (
          <div
            data-testid="housekeeping-receipt"
            className={`flex items-center gap-2 font-mono text-[12px] leading-[18px] ${
              receiptFailed ? 'text-warning' : 'text-success'
            }`}
          >
            {receiptFailed
              ? <TriangleAlert className="size-4 shrink-0" aria-hidden />
              : <Check className="size-4 shrink-0" aria-hidden />}
            {receipt}
          </div>
        )}
        {executeError != null && (
          <ErrorNotice
            presented={presentError(
              executeError,
              'The cleanup batch failed — nothing was confirmed as cleared.',
            )}
            operatorSession
            actionLabel="Running housekeeping"
          />
        )}
      </CardContent>

      {dryRunOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setDryRunOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={previewId}
            data-slot="housekeeping-preview"
            className="modal-dialog w-full max-w-3xl rounded-xl bg-card p-4 text-card-foreground ring-1 ring-foreground/10"
            onClick={(e) => e.stopPropagation()}
          >
            <h3
              id={previewId}
              className="mb-2 text-[18px] leading-[26px] font-semibold text-foreground"
            >
              Dry-run preview — nothing will change
            </h3>
            <p className="mb-2 text-[12px] leading-[18px] text-muted-foreground">
              This is a plan only. Nothing is purged until you approve the destructive batch.
            </p>
            <pre className="max-h-[60vh] overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-[12px] leading-[18px] whitespace-pre-wrap wrap-anywhere">
              {previewPlan || 'No categories selected.'}
            </pre>
            <div className="mt-3 flex justify-end">
              <Button
                ref={previewCloseRef}
                variant="outline"
                size="sm"
                onClick={() => setDryRunOpen(false)}
              >
                Close
              </Button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmOpen}
        danger
        title="Destructive batch — approval required"
        message={
          <>
            <TriangleAlert className="mr-1 inline size-4 align-text-bottom" aria-hidden />
            This permanently purges the selected leftovers ({selectedCount} measured item
            {selectedCount === 1 ? '' : 's'}) across {selected.join(', ') || 'no categories'} per the
            scan above. Items created after the scan are skipped (idempotent).
          </>
        }
        onConfirm={runExecute}
        onCancel={() => setConfirmOpen(false)}
      />
    </Card>
  );
}
