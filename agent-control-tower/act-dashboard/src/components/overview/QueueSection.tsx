import type { ReactNode } from 'react';
import { Badge } from '../ui/badge';
import { Card, CardContent, CardHeader } from '../ui/card';

/**
 * The shared C section both Overview queues compose: a major decision/recovery
 * heading (18/26), an optional accent, a metadata count badge (12/18) and a
 * collapsed one-line all-clear. The `decision-queue`/`attention-queue` class
 * hooks and the `decision-queue__count`/`attention-queue__count` count hooks
 * stay on the markup because the E2E suite selects them; they carry no paint.
 */
export function QueueSection({
  className,
  countClassName,
  countAriaLabel,
  title,
  accent,
  collapsedLabel,
  count,
  collapsed,
  collapsedAction,
  testId,
  children,
}: {
  className: string;
  countClassName: string;
  countAriaLabel?: string;
  title: string;
  accent?: string;
  collapsedLabel: string;
  count: number | null;
  collapsed: boolean;
  collapsedAction?: ReactNode;
  testId: string;
  children: ReactNode;
}) {
  if (collapsed) {
    return (
      <section
        className={`${className} min-w-0`}
        data-testid={testId}
        data-collapsed="true"
        data-slot="queue-section"
        aria-label={title}
      >
        <Card size="sm">
          <CardContent className="flex flex-wrap items-center justify-between gap-2 py-3">
            <div className="min-w-0">
              <h2 className="text-sm leading-[22px] font-semibold text-card-foreground">{title}</h2>
              <p className="mt-0.5 text-xs leading-[18px] text-muted-foreground">{collapsedLabel}</p>
            </div>
            <div className="flex items-center gap-2">
              {count !== null && count !== undefined && (
                <Badge
                  variant="secondary"
                  className={`${countClassName} text-[12px] leading-[18px] font-medium tabular-nums`}
                  aria-label={countAriaLabel}
                >
                  {count}
                </Badge>
              )}
              {collapsedAction}
            </div>
          </CardContent>
        </Card>
      </section>
    );
  }
  return (
    <section
      className={`${className} min-w-0`}
      data-testid={testId}
      data-collapsed="false"
      data-slot="queue-section"
      aria-label={title}
    >
      <Card className="min-w-0">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <h2 className="min-w-0 text-[18px] leading-[26px] font-semibold break-words text-card-foreground">
            {title}
            {accent && <span className="font-normal text-muted-foreground"> · {accent}</span>}
          </h2>
          <Badge
            variant="secondary"
            className={`${countClassName} text-[12px] leading-[18px] font-medium tabular-nums`}
            aria-label={countAriaLabel}
          >
            {count ?? '—'}
          </Badge>
        </CardHeader>
        <CardContent className="min-w-0 space-y-3">{children}</CardContent>
      </Card>
    </section>
  );
}

export default QueueSection;
