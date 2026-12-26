import type { AgentHealthStatus } from '../types';

export interface AgentHealthPresentation {
  label: string;
  className: string;
}

/**
 * The shared crew health presentation: an absent flag is Unknown, and a
 * HEALTHY flag with no recorded probe is "Not checked" rather than a measured
 * healthy state. Every crew surface (card, row, drawer) reads this one rule.
 */
export function agentHealthPresentation(
  health: AgentHealthStatus | undefined,
  probed: boolean,
): AgentHealthPresentation {
  switch (health) {
    case 'HEALTHY':
      if (!probed) {
        return { label: 'Not checked', className: 'border-border bg-muted text-muted-foreground' };
      }
      return { label: 'Healthy', className: 'border-success bg-success-surface text-success' };
    case 'DEGRADED':
      return { label: 'Degraded', className: 'border-warning bg-warning-surface text-warning' };
    case 'UNHEALTHY':
      return { label: 'Unhealthy', className: 'border-destructive bg-destructive-surface text-destructive' };
    case 'RETIRED':
      return { label: 'Retired', className: 'border-border bg-muted text-muted-foreground' };
    default:
      return { label: 'Unknown', className: 'border-border bg-muted text-muted-foreground' };
  }
}
