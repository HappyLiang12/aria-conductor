import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { StagedProgress } from '../StagedProgress';

afterEach(() => {
  vi.useRealTimers();
});

describe('StagedProgress', () => {
  it('shows Connecting… first, then switches to Thinking… with live elapsed seconds after 2s', () => {
    vi.useFakeTimers();
    render(<StagedProgress active />);

    expect(screen.getByText('Connecting…')).toBeInTheDocument();
    expect(screen.getByTestId('staged-progress')).toHaveAttribute('data-stage', 'connecting');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText('Connecting…')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText('Thinking… (2s)')).toBeInTheDocument();
    expect(screen.getByTestId('staged-progress')).toHaveAttribute('data-stage', 'thinking');

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText('Thinking… (3s)')).toBeInTheDocument();
  });

  it('renders nothing when inactive and resets the stage on a new wait', () => {
    vi.useFakeTimers();
    const { rerender } = render(<StagedProgress active={false} />);
    expect(screen.queryByTestId('staged-progress')).toBeNull();

    rerender(<StagedProgress active />);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByText('Thinking… (2s)')).toBeInTheDocument();

    rerender(<StagedProgress active={false} />);
    expect(screen.queryByTestId('staged-progress')).toBeNull();

    rerender(<StagedProgress active />);
    expect(screen.getByText('Connecting…')).toBeInTheDocument();
  });
});
