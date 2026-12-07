import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StatusBadge } from '../StatusBadge';

// C07: a status badge is a short readable label plus a semantic tone. The
// enum values stay unchanged in the data; only the presented label and tone
// change (C3.3 sentence case; C3.2 success/warning/danger/info/neutral).
describe('StatusBadge', () => {
  it('keeps unknown and completed states semantically distinct', () => {
    const view = render(<StatusBadge status="COMPLETED" />);
    expect(screen.getByText('Completed', { exact: true })).toBeInTheDocument();
    view.rerender(<StatusBadge status="SOMETHING_NEW" />);
    expect(screen.getByText('Unknown', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('Completed', { exact: true })).not.toBeInTheDocument();
  });

  it.each([
    ['HEALTHY', 'Healthy', 'success'],
    ['DEGRADED', 'Degraded', 'warning'],
    ['UNHEALTHY', 'Unhealthy', 'danger'],
    ['RETIRED', 'Retired', 'neutral'],
    ['PENDING', 'Pending', 'info'],
    ['INITIALIZING', 'Initializing', 'info'],
    ['RUNNING', 'Running', 'info'],
    ['EXECUTING', 'Executing', 'info'],
    ['PAUSED', 'Paused', 'warning'],
    ['WAITING_INPUT', 'Waiting for input', 'warning'],
    ['COMPLETED', 'Completed', 'success'],
    ['FAILED', 'Failed', 'danger'],
    ['CANCELLED', 'Cancelled', 'neutral'],
    ['ABORTED', 'Aborted', 'danger'],
    ['APPROVED', 'Approved', 'success'],
    ['DENIED', 'Denied', 'danger'],
    ['EXPIRED', 'Expired', 'neutral'],
    ['DRAFT', 'Draft', 'neutral'],
    ['REJECTED', 'Rejected', 'danger'],
  ])('maps %s to %s with the %s tone', (status, label, tone) => {
    render(<StatusBadge status={status} />);

    const badge = screen.getByText(label, { exact: true });
    expect(badge).toHaveAttribute('data-tone', tone);
    expect(badge.className).toContain(`status-tone-${tone}`);
  });

  it('paints the semantic tone from the shared surface tokens', () => {
    render(<StatusBadge status="COMPLETED" />);

    const badge = screen.getByText('Completed', { exact: true });
    expect(badge).toHaveClass('bg-success-surface', 'text-success', 'border-success');
  });

  it('paints the neutral tone for an unreported status', () => {
    render(<StatusBadge status="SOMETHING_NEW" />);

    const badge = screen.getByText('Unknown', { exact: true });
    expect(badge).toHaveClass('bg-muted', 'text-muted-foreground');
    expect(badge).toHaveAttribute('data-tone', 'neutral');
  });

  it('defaults to the md size class', () => {
    render(<StatusBadge status="PENDING" />);
    expect(screen.getByText('Pending', { exact: true })).toHaveClass(
      'status-badge',
      'status-badge-md',
    );
  });

  it('applies the sm size class when requested', () => {
    render(<StatusBadge status="PAUSED" size="sm" />);
    const badge = screen.getByText('Paused', { exact: true });
    expect(badge).toHaveClass('status-badge-sm');
    expect(badge).not.toHaveClass('status-badge-md');
  });
});
