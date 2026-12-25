import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { HealthBadge } from '../HealthBadge';

describe('HealthBadge', () => {
  it('uses the same HEALTHY label and success tone as StatusBadge', () => {
    render(<HealthBadge status="HEALTHY" />);

    const badge = screen.getByText('Healthy');
    expect(badge).toHaveClass('border-success', 'bg-success-surface', 'text-success');
    expect(screen.queryByText('Registered')).not.toBeInTheDocument();
  });

  it('presents degraded, unhealthy and retired honestly', () => {
    const view = render(<HealthBadge status="DEGRADED" />);
    expect(screen.getByText('Degraded')).toBeInTheDocument();
    view.rerender(<HealthBadge status="UNHEALTHY" />);
    expect(screen.getByText('Unhealthy')).toBeInTheDocument();
    view.rerender(<HealthBadge status="RETIRED" />);
    expect(screen.getByText('Retired')).toBeInTheDocument();
  });
});
