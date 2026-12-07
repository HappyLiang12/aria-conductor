import type { ReactNode } from 'react';
import { cn } from 'cn';

/**
 * One section-heading grammar: sentence-case title, a lowercase dot-suffixed
 * meta note, and an optional action slot. Every dashboard section renders this
 * instead of inventing its own casing or placement.
 */
export function SectionHeading({ title, meta, action, className }: {
  title: string;
  meta?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap items-baseline gap-2', className)}>
      <h2 data-slot="section-heading" className="truncate text-sm leading-[22px] font-semibold text-foreground">{title}</h2>
      {meta && <span className="text-xs font-normal text-muted-foreground">· {meta}</span>}
      {action && <div className="ml-auto flex items-center gap-2">{action}</div>}
    </div>
  );
}

export default SectionHeading;
