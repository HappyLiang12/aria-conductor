import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from 'cn';

/** Shared empty-state anatomy for routed surfaces and compact panels. */
export function EmptyState({ icon: Icon, title, description, action, compact = false, className }: {
  icon: LucideIcon;
  title: string;
  description?: string;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div className={cn(
      'flex flex-col items-center justify-center rounded-xl border border-border bg-muted/20 text-center',
      compact ? 'gap-1 px-4 py-6' : 'gap-2 px-6 py-12',
      className,
    )}>
      <Icon aria-hidden="true" className="size-5 text-muted-foreground" strokeWidth={1.6} />
      <div className="text-sm font-semibold text-foreground">{title}</div>
      {description && (
        <p className="max-w-md text-xs leading-relaxed text-muted-foreground">{description}</p>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export default EmptyState;
