/**
 * The floating launcher for the Aria panel. Presentational only: it reports the
 * toggle to the panel, which owns the open state (and its localStorage toggle).
 *
 * Wave 2 D1: split out of `AriaPanel` so the panel file keeps the conversation
 * wiring. The `.ai-fab*` class hooks and the accessible names stay — the aria
 * E2E specs select `.ai-fab` and drive the button by name.
 */
export function AriaFab({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={`ai-fab ${open ? 'ai-fab-active ring-2 ring-ring' : ''} fixed right-4 bottom-4 z-40 flex size-11 items-center justify-center rounded-full border border-border bg-card bg-none text-card-foreground shadow-lg transition-transform hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background max-[768px]:right-3 max-[768px]:bottom-3 max-[768px]:size-10`}
      onClick={onToggle}
      aria-label={open ? 'Close Aria panel' : 'Open Aria panel'}
      aria-expanded={open}
    >
      {/* The halo is decorative and its pulse is continuous motion; C keeps the
          launcher a quiet solid target, so the hook stays hidden. */}
      <span className="ai-fab-halo pointer-events-none absolute -inset-1.5 hidden rounded-full border border-border" aria-hidden="true" />
      <span className="ai-fab-glyph bg-none text-xl leading-none text-primary drop-shadow-none" aria-hidden="true">✦</span>
      <span className="ai-fab-dot absolute top-1.5 right-1.5 size-2.5 rounded-full bg-success ring-2 ring-card" aria-hidden="true" />
    </button>
  );
}

export default AriaFab;
