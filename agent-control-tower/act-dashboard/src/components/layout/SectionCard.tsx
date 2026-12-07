import type { ReactNode } from 'react';
import { Badge } from '../ui/badge';
import { Card, CardAction, CardContent, CardHeader } from '../ui/card';
import { SectionHeading } from './SectionHeading';

/**
 * A titled section on the shadcn `Card` token surface: a shared heading
 * grammar, an optional count badge and an actions slot above its content.
 *
 * Wave 2 F3: the 2b/2c page workstreams compose this instead of repeating
 * `.panel`/section chrome. The heading level is `h2` so it nests under the
 * page's `PageHeader` `h1`.
 */
export function SectionCard({ title, meta, count, actions, children }: {
  title: string;
  meta?: string;
  count?: number | string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="gap-3">
      <CardHeader className="flex-row items-center justify-between gap-3">
        <SectionHeading
          className="min-w-0 flex-1"
          title={title}
          meta={meta}
          action={count !== undefined && count !== null
            ? <Badge variant="secondary" className="tabular-nums">{count}</Badge>
            : undefined}
        />
        {actions && <CardAction>{actions}</CardAction>}
      </CardHeader>
      <CardContent className="text-sm leading-[22px]">{children}</CardContent>
    </Card>
  );
}

export default SectionCard;
