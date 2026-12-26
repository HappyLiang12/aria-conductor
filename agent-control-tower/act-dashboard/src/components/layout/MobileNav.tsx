import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useIsMobile } from '@/hooks/use-mobile';
import { NAV_GROUPS } from './AppSidebar';

/**
 * Below `md` the shadcn sidebar is a closed Sheet, so its destinations are not
 * in the accessibility tree until the operator opens it. The mobile flows drive
 * routes by clicking the links directly, so the primary navigation has to be
 * visible without that extra step. This is a compact, horizontally scrollable
 * strip that keeps the same `.rail-btn` / `data-view` hooks the E2E specs and
 * the active-route contract rely on.
 *
 * It is mounted only below the `useIsMobile` breakpoint: the desktop DOM keeps
 * exactly one `.rail-btn` per destination, so selectors like
 * `.rail-btn[data-view="providers"]` stay unambiguous.
 *
 * The legacy `.rail-btn` paint was retired with the desktop rail, so C
 * utilities own the geometry here: each destination is a 44px touch target
 * (guideline 3.4) and selection uses the accent role.
 */
const NAV_CONTAINER =
  'rail-nav flex w-full min-w-0 items-center gap-1 overflow-x-auto border-b border-border '
  + 'bg-background px-2 py-1 md:hidden';
const NAV_LINK = 'rail-btn flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 '
  + 'whitespace-nowrap rounded-md px-2.5 text-xs text-muted-foreground '
  + 'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 '
  + 'focus-visible:ring-offset-background hover:bg-accent hover:text-accent-foreground';
const NAV_ACTIVE = 'active bg-accent font-medium text-accent-foreground';

const ITEMS = NAV_GROUPS.flatMap((group) => group.items);

export function MobileNav() {
  const isMobile = useIsMobile();
  const { pathname } = useLocation();
  const navRef = useRef<HTMLElement>(null);
  // The strip is wider than a phone viewport, so expose the off-screen
  // destinations with an edge fade that only shows on the side(s) that still
  // hide content. `start`/`end` are scroll-position facts, not a guess.
  const [edges, setEdges] = useState({ start: false, end: false });

  useEffect(() => {
    if (!isMobile) return;
    const el = navRef.current;
    if (!el) return;
    const update = () => {
      const max = el.scrollWidth - el.clientWidth;
      setEdges({
        start: el.scrollLeft > 2,
        end: max > 2 && el.scrollLeft < max - 2,
      });
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(el);
    return () => {
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      observer?.disconnect();
    };
  }, [isMobile]);

  useEffect(() => {
    if (!isMobile) return;
    const activeEl = navRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    activeEl?.scrollIntoView?.({ behavior: 'auto', inline: 'center', block: 'nearest' });
  }, [pathname, isMobile]);

  if (!isMobile) return null;

  const active = (path: string) => (path === '/' ? pathname === '/' : pathname.startsWith(path));

  return (
    <div className="relative md:hidden">
      <nav ref={navRef} aria-label="Primary navigation" data-testid="mobile-nav" className={NAV_CONTAINER}>
        {ITEMS.map(({ path, view, label, icon: Icon }) => (
          <Link
            key={path}
            to={path}
            data-view={view}
            aria-current={active(path) ? 'page' : undefined}
            className={`${NAV_LINK}${active(path) ? ` ${NAV_ACTIVE}` : ''}`}
          >
            <Icon aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
            <span>{label}</span>
          </Link>
        ))}
      </nav>
      {edges.start && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 w-8 bg-linear-to-r from-background to-transparent"
        />
      )}
      {edges.end && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-linear-to-l from-background to-transparent"
        />
      )}
    </div>
  );
}

export default MobileNav;
