import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { SidebarProvider } from '@/components/ui/sidebar';
import { AppSidebar } from '../AppSidebar';

const VIEWS = ['overview', 'crew', 'providers', 'runs', 'knowledge', 'memory', 'reports', 'aria', 'workflows', 'ops', 'jobs'];

/** Reads the router location so a link click can be proven, not inferred. */
function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.pathname}</output>;
}

function renderSidebar(initialEntry = '/') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <SidebarProvider>
        <AppSidebar />
      </SidebarProvider>
      <LocationProbe />
    </MemoryRouter>,
  );
}

describe('AppSidebar', () => {
  it('keeps the e2e rail hooks and groups every route', () => {
    renderSidebar('/runs');
    for (const view of VIEWS) {
      expect(document.querySelector(`.rail-btn[data-view="${view}"]`)).not.toBeNull();
    }
    expect(document.querySelector('.rail-btn[data-view="runs"]')?.getAttribute('aria-current')).toBe('page');
  });

  // Task 8 of the legacy shell: rail destinations are real links (middle-click,
  // open in new tab, focus order, screen-reader semantics), not buttons that
  // call navigate().
  it('renders every route item as a link and keeps Configure as a button', () => {
    renderSidebar();

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(VIEWS.length);
    expect(screen.getByRole('link', { name: /overview/i })).toHaveAttribute('href', '/');
    expect(screen.getByRole('link', { name: /aria/i })).toHaveAttribute('href', '/aria');
    expect(screen.queryByRole('link', { name: /chat/i })).not.toBeInTheDocument();
    expect(document.querySelector('.rail-btn[data-view="chat"]')).toBeNull();
    expect(screen.getByRole('link', { name: /memory/i })).toHaveAttribute('href', '/memory');
    expect(screen.getByRole('button', { name: 'Open configuration' })).toBeInTheDocument();
    // The Configure control is an action, not a destination.
    expect(screen.queryByRole('link', { name: /configure/i })).not.toBeInTheDocument();
  });

  it('marks the active route with aria-current="page"', () => {
    renderSidebar('/memory');

    expect(screen.getByRole('link', { name: /memory/i })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /overview/i })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: /runs/i })).not.toHaveAttribute('aria-current');
  });

  it('marks only the root link active at / and uses prefix matching for subroutes', () => {
    const { unmount } = renderSidebar('/');
    expect(screen.getByRole('link', { name: /overview/i })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryAllByRole('link', { current: 'page' })).toHaveLength(1);
    unmount();

    renderSidebar('/crew/agent-1');
    expect(screen.getByRole('link', { name: /crew/i })).toHaveAttribute('aria-current', 'page');
  });

  it('navigates through the router when a link is clicked', async () => {
    const user = userEvent.setup();
    renderSidebar();
    expect(screen.getByTestId('location')).toHaveTextContent('/');

    await user.click(screen.getByRole('link', { name: /memory/i }));

    expect(screen.getByTestId('location')).toHaveTextContent('/memory');
    expect(screen.getByRole('link', { name: /memory/i })).toHaveAttribute('aria-current', 'page');
  });

  it('paints the active destination from the C accent role', () => {
    renderSidebar('/runs');
    const active = screen.getByRole('link', { name: /runs/i });
    // The legacy unlayered `.rail-btn.active` gradient is retired; selection is
    // the C accent surface in both themes.
    expect(active).toHaveClass('bg-accent', 'text-accent-foreground');
    expect(active).not.toHaveClass('bg-primary/20!');
    expect(screen.getByRole('link', { name: /overview/i })).not.toHaveClass('bg-accent');
  });

  // The sidebar primitive emits `data-active:bg-sidebar-accent`, whose data
  // variant Tailwind wraps in `:where()` (so it lands at (0,1,0)) — the plain
  // `bg-accent` would tie and lose on order. The active class set must carry the
  // higher-specificity arbitrary variant (class + .rail-btn + [aria-current=page]
  // = (0,3,0)) that deterministically wins and keeps the desktop rail aligned
  // with the mobile strip when --color-accent changes (Task 23).
  it('selects the active destination with the higher-specificity accent variant', () => {
    renderSidebar('/runs');
    const active = screen.getByRole('link', { name: /runs/i });
    expect(active.className).toContain('[&.rail-btn[aria-current=page]]:bg-accent');
    expect(active.className).toContain('[&.rail-btn[aria-current=page]]:text-accent-foreground');

    // A non-active destination carries the hover guard but never the active one.
    const idle = screen.getByRole('link', { name: /overview/i });
    expect(idle.className).toContain('[&.rail-btn:hover]:bg-accent');
    expect(idle.className).not.toContain('[&.rail-btn[aria-current=page]]');
  });

  it('carries the rail hook on the C sidebar container', () => {
    renderSidebar();
    const rail = document.querySelector('.rail');
    expect(rail).not.toBeNull();
    expect(rail).toHaveClass('bg-sidebar');
    // Legacy `.rail` paint is gone, so the shell states geometry with utilities
    // instead of out-ranking the stylesheet with `!` overrides.
    expect(rail?.className ?? '').not.toContain('!');
  });

  it('keeps the existing rail classes and data-view hooks on the links', () => {
    renderSidebar();
    const overview = screen.getByRole('link', { name: /overview/i });
    expect(overview).toHaveClass('rail-btn', 'active');
    expect(overview).toHaveAttribute('data-view', 'overview');
    // The shadcn wrapper must not swallow the legacy class: E2E selects the anchor.
    expect(overview.tagName).toBe('A');
  });
});

// W3-B: "outside simple, inside powerful". The five daily destinations stay
// flat; the deeper control surfaces fold into one collapsible group that is
// expanded by default (so direct route clicks and the e2e selectors still reach
// every `.rail-btn` without a toggle) but can be collapsed with an accessible
// button.
describe('AppSidebar Control Tower grouping (W3-B)', () => {
  const PRIMARY = ['overview', 'aria', 'workflows', 'reports', 'jobs'];
  const CONTROL = ['crew', 'knowledge', 'memory', 'runs', 'ops', 'providers'];

  it('keeps the primary group flat and the control group expanded by default', () => {
    renderSidebar('/');
    for (const view of [...PRIMARY, ...CONTROL]) {
      expect(document.querySelector(`.rail-btn[data-view="${view}"]`)).not.toBeNull();
    }
    expect(screen.getByRole('button', { name: /control tower/i })).toHaveAttribute('aria-expanded', 'true');
  });

  it('collapses and re-expands the Control Tower group from an accessible toggle', async () => {
    const user = userEvent.setup();
    renderSidebar('/runs');
    const toggle = screen.getByRole('button', { name: /control tower/i });
    // The active destination lives inside the control group.
    expect(screen.getByRole('link', { name: /^runs$/i })).toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    for (const view of CONTROL) {
      expect(document.querySelector(`.rail-btn[data-view="${view}"]`)).toBeNull();
    }
    // Primary destinations stay; the control group (Configure included) folds.
    for (const view of PRIMARY) {
      expect(document.querySelector(`.rail-btn[data-view="${view}"]`)).not.toBeNull();
    }
    expect(screen.queryByRole('button', { name: 'Open configuration' })).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: /^runs$/i })).toBeInTheDocument();
  });
});
