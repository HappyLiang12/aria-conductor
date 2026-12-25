import { cn } from 'cn';
import type { AgentHealthStatus } from '../types';
import { Badge } from './ui/badge';

const LABEL: Record<AgentHealthStatus, string> = {
  HEALTHY: 'Healthy',
  DEGRADED: 'Degraded',
  UNHEALTHY: 'Unhealthy',
  RETIRED: 'Retired',
};

const TONE: Record<AgentHealthStatus, string> = {
  HEALTHY: 'border-success bg-success-surface text-success',
  DEGRADED: 'border-warning bg-warning-surface text-warning',
  UNHEALTHY: 'border-destructive bg-destructive-surface text-destructive',
  RETIRED: 'border-border bg-muted text-muted-foreground',
};

/**
 * The one lifecycle pill: the flag is set at creation/retire, never a
 * liveness probe. Crew cards and Overview rows render the same component so
 * one state never appears as a green pill on one screen and bare text on
 * another.
 */
export function HealthBadge({ status, className }: {
  status: AgentHealthStatus;
  className?: string;
}) {
  return (
    <Badge variant="outline" className={cn(TONE[status], className)}>
      {LABEL[status]}
    </Badge>
  );
}

export default HealthBadge;
