import { runtimeLabel } from '../utils/runtimeLabel';
import { Badge } from './ui/badge';

/**
 * The frozen runtime a run (or an agent's next run) is admitted against, as a
 * compact `core/mode` badge (fleet runtime governance): the operator reads
 * mixed-usage straight off the crew and the runs list. Null-safe for records
 * predating the fields.
 *
 * UI polish: the text is the canonical `runtimeLabel()`, so an unknown mode
 * degrades to the core alone (`opencode`) instead of a bare `?`, and the pair
 * reads exactly like the shell's runtime chip (`opencode/HOST`). Only a record
 * with no runtime at all falls back to "runtime unknown".
 *
 * Wave 2 F3: the shadcn `Badge` token surface. The `type-badge` hook is
 * unchanged.
 */
export function RuntimeBadge({ core, mode }: { core?: string | null; mode?: string | null }) {
  return (
    <Badge
      variant="outline"
      className="type-badge max-w-full"
      title={runtimeLabel(core, mode)}
    >
      {runtimeLabel(core, mode)}
    </Badge>
  );
}
