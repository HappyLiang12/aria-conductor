import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import NotFoundPage from '../NotFoundPage';

describe('NotFoundPage', () => {
  it('states the route is missing and links back to Overview', () => {
    render(
      <MemoryRouter>
        <NotFoundPage />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('not-found')).toBeInTheDocument();
    expect(screen.getByText(/page not found/i)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /back to overview/i });
    expect(link).toHaveAttribute('href', '/');
  });

  // C3.3: the fallback is a route, so its title is the page's one level-one
  // heading; the old `.panel h2` styled it as a card.
  it('leads with the page-level heading, not a card subheading', () => {
    render(
      <MemoryRouter>
        <NotFoundPage />
      </MemoryRouter>,
    );
    const heading = screen.getByRole('heading', { level: 1, name: /page not found/i });
    expect(heading).toHaveClass('text-[26px]', 'leading-8');
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
  });

  it('keeps the return link a link on the shared control surface', () => {
    render(
      <MemoryRouter>
        <NotFoundPage />
      </MemoryRouter>,
    );
    const link = screen.getByRole('link', { name: /back to overview/i });
    expect(link).toHaveAttribute('href', '/');
    expect(link).toHaveAttribute('data-slot', 'button');
    expect(link).toHaveClass('min-h-11');
  });
});
