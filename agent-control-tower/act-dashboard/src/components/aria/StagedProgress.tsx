import { useEffect, useState } from 'react';

const THINKING_AFTER_SECONDS = 2;

/**
 * Waiting feedback for a turn that has not produced a step yet: the first two
 * seconds are connection/startup, then the elapsed counter makes a slow run
 * legible instead of leaving a static spinner.
 */
export function StagedProgress({ active }: { active: boolean }) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  useEffect(() => {
    if (!active) {
      setElapsedSeconds(0);
      return;
    }
    setElapsedSeconds(0);
    const id = window.setInterval(() => {
      setElapsedSeconds((seconds) => seconds + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [active]);

  if (!active) return null;

  const thinking = elapsedSeconds >= THINKING_AFTER_SECONDS;
  return (
    <div
      data-testid="staged-progress"
      data-stage={thinking ? 'thinking' : 'connecting'}
      role="status"
      aria-live="polite"
      className="mc-staged-progress inline-flex items-center gap-2 rounded-2xl border border-dashed border-border bg-muted/40 px-3 py-2 text-xs leading-[18px] text-muted-foreground"
    >
      <span className="typing-indicator inline-flex items-center gap-1" aria-hidden="true">
        <span className="typing-dot size-1.5 rounded-full bg-primary" />
        <span className="typing-dot size-1.5 rounded-full bg-primary" />
        <span className="typing-dot size-1.5 rounded-full bg-primary" />
      </span>
      <span>{thinking ? `Thinking… (${elapsedSeconds}s)` : 'Connecting…'}</span>
    </div>
  );
}

export default StagedProgress;
