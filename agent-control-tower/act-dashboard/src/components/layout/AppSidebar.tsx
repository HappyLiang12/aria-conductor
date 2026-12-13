import { useCallback, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  BookOpen,
  Brain,
  CalendarClock,
  ClipboardList,
  Gauge,
  Layers,
  MessageSquare,
  Plug,
  Shield,
  Sparkles,
  Users,
  Workflow,
} from 'lucide-react';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from '@/components/ui/sidebar';

export const NAV_GROUPS = [
  {
    label: 'Operate',
    items: [
      { path: '/', view: 'overview', label: 'Overview', icon: Gauge },
      { path: '/runs', view: 'runs', label: 'Runs', icon: Layers },
      { path: '/ops', view: 'ops', label: 'Ops', icon: Shield },
      { path: '/crew', view: 'crew', label: 'Crew', icon: Users },
    ],
  },
  {
    label: 'Build',
    items: [
      { path: '/workflows', view: 'workflows', label: 'Workflows', icon: Workflow },
      { path: '/knowledge', view: 'knowledge', label: 'Knowledge', icon: BookOpen },
      { path: '/memory', view: 'memory', label: 'Memory', icon: Brain },
      { path: '/reports', view: 'reports', label: 'Reports', icon: ClipboardList },
    ],
  },
  {
    label: 'Chat',
    items: [
      { path: '/aria', view: 'aria', label: 'Aria Assistant', icon: Sparkles },
      { path: '/chat', view: 'chat', label: 'Run chats', icon: MessageSquare },
    ],
  },
  {
    label: 'System',
    items: [
      { path: '/providers', view: 'providers', label: 'Providers', icon: Plug },
      { path: '/scheduled-jobs', view: 'jobs', label: 'Jobs', icon: CalendarClock },
    ],
  },
];

function dispatchConfigure() {
  window.dispatchEvent(new CustomEvent('act:open-configure'));
  document.body.classList.add('configure-open');
}

/**
 * `.rail` / `.rail-btn` are kept as E2E hooks only: their legacy paint rules
 * were retired from `styles/index.css` once the shell above stopped consuming
 * them, so the shadcn geometry and the C tokens below are now the single
 * source. The selectors stay in the DOM because the specs click them and the
 * active-route contract is asserted on them.
 */
const RAIL_CONTAINER = 'rail bg-sidebar';
// C accent selection must deterministically beat the sidebar primitive's paint.
// `SidebarMenuButton` emits `data-active:bg-sidebar-accent` (Tailwind wraps the
// data variant in `:where()`, so it resolves at only (0,1,0)) and
// `hover:bg-sidebar-accent` at (0,2,0); the plain `bg-accent` we also set is
// (0,1,0) and would otherwise tie or lose on source order. These arbitrary
// variants add a third simple selector (`.rail-btn` plus `:hover`, or
// `[aria-current="page"]`) for an unambiguous (0,3,0) win — no `!important`, and
// the required `rail-btn` / `active` / `aria-current` hooks stay. This keeps the
// desktop rail aligned with the mobile strip once `--color-accent` becomes the
// real accent (Task 23); today both resolve through the bridged muted token.
const RAIL_LINK =
  'rail-btn text-sm text-sidebar-foreground '
  + 'hover:bg-accent hover:text-accent-foreground '
  + '[&.rail-btn:hover]:bg-accent [&.rail-btn:hover]:text-accent-foreground';
const RAIL_ACTIVE =
  'active bg-accent font-medium text-accent-foreground '
  + '[&.rail-btn[aria-current=page]]:bg-accent '
  + '[&.rail-btn[aria-current=page]]:text-accent-foreground';

export function AppSidebar() {
  const { pathname } = useLocation();
  const active = (path: string) => (path === '/' ? pathname === '/' : pathname.startsWith(path));
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  const pendingConfigureRef = useRef(false);

  // Below md the sidebar is a modal Sheet. While it is mounted, Base UI marks
  // every sibling of the Sheet portal (including the Configure dialog) with
  // aria-hidden, so the dialog would be missing from the ARIA tree. Close the
  // Sheet first and open Configure once it has released that lock.
  const openConfigure = useCallback(() => {
    if (isMobile && openMobile) {
      pendingConfigureRef.current = true;
      setOpenMobile(false);
      return;
    }
    dispatchConfigure();
  }, [isMobile, openMobile, setOpenMobile]);

  const handleOpenChangeComplete = useCallback((open: boolean) => {
    if (open || !pendingConfigureRef.current) return;
    pendingConfigureRef.current = false;
    dispatchConfigure();
  }, []);

  return (
    // `rail` keeps the legacy E2E container hook (specs wait on `.rail` being
    // visible before driving the SPA). The link-level `rail-btn` hook carries
    // the same contract for destinations.
    <Sidebar
      collapsible="icon"
      className={RAIL_CONTAINER}
      onOpenChangeComplete={handleOpenChangeComplete}
    >
      <SidebarContent>
        {NAV_GROUPS.map((group) => (
          <SidebarGroup key={group.label}>
            <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            <SidebarMenu>
              {group.items.map(({ path, view, label, icon: Icon }) => (
                <SidebarMenuItem key={path}>
                  <SidebarMenuButton
                    isActive={active(path)}
                    render={
                      <Link
                        to={path}
                        data-view={view}
                        aria-current={active(path) ? 'page' : undefined}
                        className={`${RAIL_LINK}${active(path) ? ` ${RAIL_ACTIVE}` : ''}`}
                      />
                    }
                  >
                    <Icon aria-hidden="true" strokeWidth={1.75} />
                    <span>{label}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        ))}
        <SidebarGroup>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton className={RAIL_LINK} onClick={openConfigure} aria-label="Open configuration">
                <Plug aria-hidden="true" />
                <span>Configure</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      <SidebarRail />
    </Sidebar>
  );
}

export default AppSidebar;
