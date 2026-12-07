import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Button } from './ui/button';

/**
 * The single confirmation surface for destructive actions (Task 10).
 *
 * Before this component existed four call sites gated (or failed to gate) their
 * destructive action with four different dialogs — two markup conventions and
 * one missing gate entirely. One implementation, one policy: the destructive
 * control only opens this dialog, the mutation fires from `onConfirm`, and
 * `onCancel` / backdrop / Escape clear the pending state without mutating.
 *
 * Accessibility mirrors the app's modal convention (`.modal-overlay` +
 * `.modal-dialog` + `.modal-actions`, role/aria-modal/aria-labelledby).
 * Task 7 makes the gate destroy-safe: a danger dialog focuses Cancel, and
 * Tab/Shift+Tab cycle inside the dialog instead of reaching the page behind.
 * The opener is captured before the programmatic focus and restored on close,
 * including the unmount path where the dialog mounted already open.
 *
 * C (Task 03): the shell keeps the tested inline DOM — the page suites target
 * `container.querySelector('.modal-overlay')` and the app/E2E specs pin
 * role=dialog — while the actions compose the shared 32px `Button` controls
 * (C11) and the shell declares the C overlay geometry (10px radius, flat
 * scrim, 18/26 title, 14/22 body). The Base UI alert-dialog wrapper stays HOLD:
 * a portal/`alertdialog` replacement is not needed for this migration.
 */
export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: ReactNode;
  /** Styles the confirm control as destructive (cancel / retire / reject). */
  danger?: boolean;
  /** Names the confirm control after the action it performs. */
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  message,
  danger = false,
  confirmLabel = 'Confirm',
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  // useId, not a literal: KnowledgePage renders more than one dialog and
  // hardcoded ids would collide (first match wins for aria-labelledby).
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  // Capture the opener BEFORE the programmatic focus moves inside the dialog.
  // The containment check keeps a re-run of this effect (StrictMode) from
  // mistaking the dialog's own focused control for the opener.
  useLayoutEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement
      && active !== document.body
      && !dialogRef.current?.contains(active)
    ) {
      returnFocusRef.current = active;
    }
    const initial = (danger ? cancelRef : confirmRef).current;
    initial?.focus();
    // An aria-modal dialog owns focus while it is open. Another component's
    // deferred focus move (a drawer focuses its heading in a rAF on open) can
    // land after this commit; re-assert the dialog's control in the next frame
    // so the safe default is never yanked away. This only ever moves focus
    // *into* the dialog — closing still restores the opener below.
    const raf = requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const current = document.activeElement;
      if (!(current instanceof Node) || !dialog.contains(current)) {
        (danger ? cancelRef : confirmRef).current?.focus();
      }
    });
    return () => {
      cancelAnimationFrame(raf);
      const opener = returnFocusRef.current;
      returnFocusRef.current = null;
      if (opener?.isConnected) opener.focus();
    };
  }, [open, danger]);

  // Escape dismisses; Tab is trapped. The trap lives on the window because a
  // click on the dialog title or message moves focus to <body>: the next Tab
  // then targets body and a dialog-scoped handler would never see it, letting
  // focus reach the page behind an aria-modal dialog.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel();
        return;
      }
      if (e.key !== 'Tab') return;
      const first = danger ? cancelRef.current : confirmRef.current;
      const second = danger ? confirmRef.current : cancelRef.current;
      e.preventDefault();
      if (document.activeElement === first) {
        second?.focus();
      } else if (document.activeElement === second) {
        first?.focus();
      } else {
        first?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onCancel, danger]);

  if (!open) return null;

  return (
    <div
      className="modal-overlay fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      data-slot="alert-dialog-overlay"
      onClick={onCancel}
    >
      <div
        ref={dialogRef}
        className="modal-dialog w-full max-w-md max-h-[85vh] overflow-y-auto rounded-xl border border-border bg-card p-4 text-card-foreground ring-1 ring-foreground/10"
        data-slot="alert-dialog-content"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        // A click inside the dialog body must not reach the backdrop handler.
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id={titleId} className="mb-2 text-lg leading-[26px] font-semibold text-foreground">
          {title}
        </h3>
        <p className="mb-3 text-sm leading-[22px] text-muted-foreground">{message}</p>
        <div className="modal-actions flex justify-end gap-2">
          {danger ? (
            <>
              {/* Danger: the safe exit is first in DOM and focus order, so a
                  stray Enter dismisses instead of confirming. */}
              <Button ref={cancelRef} type="button" variant="outline" onClick={onCancel}>
                Cancel
              </Button>
              <Button ref={confirmRef} type="button" variant="destructive" onClick={onConfirm}>
                {confirmLabel}
              </Button>
            </>
          ) : (
            <>
              <Button ref={confirmRef} type="button" onClick={onConfirm}>
                {confirmLabel}
              </Button>
              <Button ref={cancelRef} type="button" variant="outline" onClick={onCancel}>
                Cancel
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
