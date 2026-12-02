import type { KeyboardEvent, ReactNode } from 'react';
import { cn } from 'cn';

/**
 * One metric tile anatomy for every page. Status colours belong to pills, not
 * decorative accents, so a neutral zero never reads as a warning.
 */
export function StatTile({ label, value, detail, className, valueClassName, onClick }: {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  className?: string;
  valueClassName?: string;
  onClick?: () => void;
}) {
  const clickable = onClick
    ? {
        role: 'button' as const,
        tabIndex: 0,
        onClick,
        onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onClick();
          }
        },
      }
    : {};
  return (
    <div
      {...clickable}
      data-slot="stat-tile"
      className={cn(
        'min-w-0 rounded-xl border border-border bg-card p-4',
        onClick && 'cursor-pointer transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        className,
      )}
    >
      <div data-slot="stat-label" className="flex min-h-8 items-start text-[10.5px] leading-4 font-medium tracking-[0.12em] text-muted-foreground uppercase">
        {label}
      </div>
      <div data-slot="stat-value" className={cn(
        'mt-1 flex min-h-8 min-w-0 items-center text-2xl font-semibold tracking-tight text-card-foreground tabular-nums',
        valueClassName,
      )}>
        {value}
      </div>
      {detail && (
        <div data-slot="stat-detail" className="mt-1 text-xs leading-snug text-muted-foreground">{detail}</div>
      )}
    </div>
  );
}

export default StatTile;
