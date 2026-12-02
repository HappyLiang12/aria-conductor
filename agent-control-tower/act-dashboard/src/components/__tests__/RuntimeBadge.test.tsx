import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RuntimeBadge } from '../RuntimeBadge';

describe('RuntimeBadge', () => {
  it('renders the frozen core and mode as one canonical badge', () => {
    render(<RuntimeBadge core="opencode" mode="HOST" />);

    const badge = screen.getByText('opencode/HOST');
    expect(badge).toBeInTheDocument();
    expect(badge).toHaveClass('type-badge');
  });

  it('degrades a partially known runtime without inventing a question mark', () => {
    const { rerender } = render(<RuntimeBadge core="qoder" />);
    // An unknown mode shows the core alone — never `qoder · ?`.
    expect(screen.getByText('qoder')).toBeInTheDocument();
    expect(screen.queryByText(/\?/)).toBeNull();

    rerender(<RuntimeBadge mode="SANDBOX" />);
    // A mode without a core cannot be labelled honestly; say so once.
    expect(screen.getByText('runtime unknown')).toBeInTheDocument();
    expect(screen.queryByText(/\?/)).toBeNull();
  });

  it('names the missing runtime instead of a dash glyph', () => {
    render(<RuntimeBadge />);

    expect(screen.getByText('runtime unknown')).toHaveClass('type-badge');
  });
});
