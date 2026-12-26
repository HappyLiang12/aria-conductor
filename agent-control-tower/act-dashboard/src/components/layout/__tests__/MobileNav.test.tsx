import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MobileNav } from '../MobileNav';

const VIEWS = ['overview', 'crew', 'runs', 'knowledge', 'memory', 'reports', 'aria', 'workflows', 'ops', 'jobs'];

/** jsdom's setup never matches a media query, so the shell defaults to desktop. */
function matchMobile() {
  vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(390);
  vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    matches: query.includes('max-width'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MobileNav', () => {
  it('stays out of the desktop DOM so the grouped sidebar owns the rail hooks', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <MobileNav />
      </MemoryRouter>,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('renders every destination with the rail hooks below md and marks the active route', async () => {
    matchMobile();
    render(
      <MemoryRouter initialEntries={['/memory']}>
        <MobileNav />
      </MemoryRouter>,
    );

    const memory = await screen.findByRole('link', { name: /^Memory$/i });
    await waitFor(() => expect(document.querySelectorAll('.rail-btn[data-view]')).toHaveLength(VIEWS.length));
    for (const view of VIEWS) {
      expect(document.querySelector(`.rail-btn[data-view="${view}"]`)).not.toBeNull();
    }
    expect(memory).toHaveAttribute('href', '/memory');
    expect(memory).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /overview/i })).not.toHaveAttribute('aria-current');
    expect(screen.queryByRole('link', { name: /chat/i })).not.toBeInTheDocument();
  });

  // C3.4/C22: the strip is a touch surface, so every destination keeps a 44px
  // target, and selection is the C accent role rather than the legacy gradient.
  it('keeps C touch targets and accent selection on the narrow strip', async () => {
    matchMobile();
    render(
      <MemoryRouter initialEntries={['/memory']}>
        <MobileNav />
      </MemoryRouter>,
    );

    const memory = await screen.findByRole('link', { name: /^Memory$/i });
    expect(memory).toHaveClass('rail-btn', 'active', 'min-h-11', 'bg-accent', 'text-accent-foreground');
    expect(memory).not.toHaveClass('text-xs!');
    expect(screen.getByRole('navigation', { name: 'Primary navigation' })).toHaveClass('rail-nav');
  });

  it('scrolls the active tab into view on navigation', async () => {
    matchMobile();
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    render(
      <MemoryRouter initialEntries={['/ops']}>
        <MobileNav />
        <Link to="/runs">go-runs</Link>
      </MemoryRouter>,
    );

    const ops = await screen.findByRole('link', { name: /^Ops$/i });
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect(scrollIntoView.mock.instances[scrollIntoView.mock.instances.length - 1]).toBe(ops);
    expect(scrollIntoView).toHaveBeenLastCalledWith({
      behavior: 'auto',
      inline: 'center',
      block: 'nearest',
    });

    scrollIntoView.mockClear();
    fireEvent.click(screen.getByRole('link', { name: 'go-runs' }));
    const runs = await screen.findByRole('link', { name: /^Runs$/i });
    await waitFor(() => expect(runs).toHaveAttribute('aria-current', 'page'));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect(scrollIntoView.mock.instances[scrollIntoView.mock.instances.length - 1]).toBe(runs);
  });

  it('observes the strip with ResizeObserver and paints an 8px edge fade', async () => {
    matchMobile();
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      observe = observe;
      unobserve = () => {};
      disconnect = disconnect;
    });
    const scrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollWidth');
    const clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get: () => 600 });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 300 });
    try {
      render(
        <MemoryRouter initialEntries={['/']}>
          <MobileNav />
        </MemoryRouter>,
      );

      await screen.findByRole('link', { name: /^Memory$/i });
      await waitFor(() => expect(observe).toHaveBeenCalled());
      const fade = document.querySelector('.pointer-events-none.absolute.w-8');
      expect(fade).not.toBeNull();
    } finally {
      if (scrollWidth) Object.defineProperty(HTMLElement.prototype, 'scrollWidth', scrollWidth);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollWidth');
      if (clientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', clientWidth);
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
      vi.unstubAllGlobals();
    }
  });
});
