import { useContext, useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import NotificationBell from './NotificationBell';
import {
  LayoutDashboard,
  Users,
  KeyRound,
  ClipboardList,
  Building2,
  Mail,
  LogOut,
  Smartphone,
  Download,
  ChevronDown,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  ShieldCheck,
  Lock,
  Ticket,
  ListTree,
  IdCard,
  HardDrive,
  LayoutTemplate,
  Timer,
  BookOpen,
  FolderKanban,
  Inbox,
  Wallet,
  Clock3,
  MapPinCheckInside, CalendarClock, Car,
  Bug,
  GitPullRequestArrow,
  Boxes,
  PackagePlus,
  Megaphone,
  Images,
  Plus,
  ChevronRight,
  Gauge,
  ChartPie,
  MailCheck,
  DatabaseBackup,
  Eraser,
  Network,
  Truck,
  Archive,
  CalendarRange,
} from 'lucide-react';
import WorkTabs from './WorkTabs';
import { useWorkTabs } from './useWorkTabs';
import { WorkTabsContext } from './workTabsContext';
import { useAuth } from '../context/AuthContext';
import { usePrefs } from '../context/PreferencesContext';
import api from '../lib/api';
import { assetUrl } from '@/lib/assetUrl';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import ChangePasswordDialog from './ChangePasswordDialog';
import MobileLoginDialog from './MobileLoginDialog';
import MobileAppDialog from './MobileAppDialog';
import PreferencesMenu from './PreferencesMenu';
import GlobalSearch from './GlobalSearch';
import { INACTIVE_CLIENT_HINT, useClientInactive } from '@/lib/clientStatus';

function LiveClock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(id);
  }, []);
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const fmt = `${String(now.getDate()).padStart(2, '0')} ${months[now.getMonth()]} ${now.getFullYear()}`;
  const time = now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  return (
    <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground max-md:hidden">
      {fmt} &bull; {time}
    </span>
  );
}

// Phone width (below Tailwind's `md`, 768px). Everything the phone layout
// changes keys on this or on `max-md:` classes, so a laptop never sees it.
const PHONE_QUERY = '(max-width: 767.98px)';
function useIsPhone() {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(PHONE_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(PHONE_QUERY);
    const onChange = () => setPhone(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return phone;
}

interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  // A folder: `to` is its first child, and the children are the real links.
  children?: NavItem[];
}
interface NavGroup {
  label: string;
  color: string;
  items: NavItem[];
}
interface MyClient {
  name: string;
  logoUrl: string | null;
  /** Set for a customer contact — their own company, shown in the header instead of the provider. */
  customerCompany?: { name: string; logoUrl: string | null } | null;
}

const tenantNavGroups: NavGroup[] = [
  {
    label: 'Workspace',
    color: 'text-sky-400',
    items: [
      // The client asked for a Dashboard folder holding the original dashboard
      // and the two ITSM ones, so they can keep whichever they want.
      {
        to: '/dashboard',
        label: 'Dashboard',
        icon: LayoutDashboard,
        children: [
          { to: '/dashboard', label: 'Overview', icon: LayoutDashboard },
          { to: '/dashboard/itsm-1', label: 'ITSM Dashboard 1', icon: Gauge },
          { to: '/dashboard/itsm-2', label: 'ITSM Dashboard 2', icon: ChartPie },
        ],
      },
      { to: '/tickets', label: 'Tickets', icon: Ticket },
      // A shortcut to the Tickets list's full-screen Resource planner (client request) — staff only.
      { to: '/resource-planner', label: 'Resource Planner', icon: CalendarRange },
      // Tickets closed in the previous system (SSP), read-only (client request).
      // Tickets closed in this app stay on Tickets.
      { to: '/ssp-closed-tickets', label: 'SSP Closed Tickets', icon: Archive },
      { to: '/knowledge-base', label: 'Knowledge Base', icon: BookOpen },
      { to: '/projects', label: 'Projects', icon: FolderKanban },
      { to: '/change-requests', label: 'Change Request', icon: GitPullRequestArrow },
      // Transport Requests on SAP S/4HANA ticket and implementation tasks (client request) — staff only.
      { to: '/transport-review', label: 'TR Review', icon: Truck },
      { to: '/timesheet', label: 'Timesheet', icon: Clock3 },
      // Every internal staff member checks in and out here (client request); customers never get it.
      { to: '/attendance', label: 'Attendance / Field Visit', icon: MapPinCheckInside },
      // Trips with odometer readings and photos (client request) — every staff member; separate from Client Visits.
      { to: '/travel', label: 'Travel & Client Visits', icon: Car },
      // Leave and permission requests, approved by the reporting manager (client request) — staff only.
      { to: '/leave', label: 'Leave & Permission', icon: CalendarClock },
      // Ticket / CR counts per person (client request) — Admins, Managers, account and project managers only (filtered below).
      { to: '/resource-utilization', label: 'Resource Utilization', icon: Gauge },
      { to: '/client-visits', label: 'Client Visits', icon: ClipboardList },
      // Announcements + the newsletter: every staff member reads them; only an Admin writes.
      // Customers never get it (their Workspace is narrowed to an allow-list below).
      { to: '/communications', label: 'Communications', icon: Megaphone },
      { to: '/gallery', label: 'Gallery', icon: Images },
      // Bugs found in this application go to the Organization screen's developer
      // (client request) — staff only; customers never get it (allow-list below).
      { to: '/bug-reports', label: 'Ticketing Bug Reporting', icon: Bug },
    ],
  },
  {
    label: 'Administration',
    color: 'text-amber-400',
    items: [
      { to: '/users', label: 'Users', icon: Users },
      { to: '/roles', label: 'Roles', icon: KeyRound },
      { to: '/admin/customer-companies', label: 'Clients', icon: Building2 },
      { to: '/admin/products', label: 'Products', icon: Boxes },
      { to: '/admin/product-requests', label: 'Product Requests', icon: PackagePlus },
      { to: '/admin/templates', label: 'Templates', icon: LayoutTemplate },
      { to: '/admin/project-templates', label: 'Project Templates', icon: FolderKanban },
      // One registry for every dropdown list — ticketing picklists and the
      // Change Management lists were merged into this single screen.
      { to: '/admin/options', label: 'Option List', icon: ListTree },
      { to: '/admin/sla', label: 'SLA Policies', icon: Timer },
      { to: '/admin/channels', label: 'Inbound Email', icon: Inbox },
      { to: '/admin/resource-costs', label: 'Resource Costs', icon: Wallet },
      { to: '/admin/employees', label: 'Employee Master', icon: IdCard },
      { to: '/admin/assets', label: 'Asset Master', icon: HardDrive },
      { to: '/admin/backup', label: 'Database Backup', icon: DatabaseBackup },
    ],
  },
];

const superAdminNavGroups: NavGroup[] = [
  {
    label: 'Platform',
    color: 'text-sky-400',
    items: [
      { to: '/platform/clients', label: 'Clients', icon: Building2 },
      { to: '/platform/forms', label: 'Forms', icon: ClipboardList },
    ],
  },
  {
    label: 'Settings',
    color: 'text-amber-400',
    items: [
      { to: '/platform/smtp-config', label: 'SMTP Config', icon: Mail },
      { to: '/platform/backup', label: 'Database Backup', icon: DatabaseBackup },
      { to: '/platform/data-cleanup', label: 'Data Cleanup', icon: Eraser },
    ],
  },
];

/** A plain left click opens the page in its own work tab; new-window clicks are left to the browser. */
function useOpensTab() {
  const { openTab } = useContext(WorkTabsContext);
  return (to: string, exact = false) => (e: MouseEvent) => {
    if (!openTab || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    openTab(to, { exact });
  };
}

// One nav item, shared by the sidebar and the top bar so both layouts stay in
// step with navGroups (and both pick up the accent via --sidebar-primary).
function NavItemLink({ item, collapsed, horizontal, nested }: { item: NavItem; collapsed?: boolean; horizontal?: boolean; nested?: boolean }) {
  const opensTab = useOpensTab();
  return (
    <NavLink
      to={item.to}
      onClick={opensTab(item.to)}
      data-opens-tab
      // Folder children share a prefix (/dashboard vs /dashboard/itsm-1), so
      // they match exactly; top-level items keep matching their sub-pages.
      end={nested}
      title={collapsed && !horizontal ? item.label : undefined}
      className={({ isActive }) =>
        cn(
          'flex items-center gap-2.5 rounded-lg text-sm text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
          horizontal ? 'shrink-0 whitespace-nowrap px-3 py-1.5' : 'px-3 py-2',
          !horizontal && collapsed && 'justify-center px-0',
          nested && !collapsed && 'py-1.5 pl-9 text-[13px]',
          isActive && 'bg-sidebar-primary text-sidebar-primary-foreground hover:bg-sidebar-primary',
        )
      }
    >
      <item.icon className="size-4 shrink-0" />
      {(horizontal || !collapsed) && item.label}
    </NavLink>
  );
}

// A nav folder. Sidebar: a collapsible group, open while one of its pages is
// showing. Icon rail: the children as plain icon links (a rail has no room for
// a disclosure). Top bar: a dropdown.
function NavFolder({ item, collapsed, horizontal }: { item: NavItem; collapsed?: boolean; horizontal?: boolean }) {
  const { pathname } = useLocation();
  const children = item.children ?? [];
  const inside = children.some((c) => c.to === pathname);
  const opensTab = useOpensTab();
  const [open, setOpen] = useState(inside);
  // Navigating into the folder opens it (adjusted during render, not in an
  // effect); the admin can still fold it shut while inside.
  const [wasInside, setWasInside] = useState(inside);
  if (inside !== wasInside) {
    setWasInside(inside);
    if (inside) setOpen(true);
  }

  if (horizontal) {
    return (
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger
          className={cn(
            'flex shrink-0 items-center gap-2.5 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm text-sidebar-foreground/80 outline-none transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
            inside && 'bg-sidebar-primary text-sidebar-primary-foreground hover:bg-sidebar-primary',
          )}
        >
          <item.icon className="size-4 shrink-0" />
          {item.label}
          <ChevronDown className="size-3.5 shrink-0 opacity-70" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-52">
          {children.map((c) => (
            <DropdownMenuItem key={c.to} asChild className={cn(c.to === pathname && 'font-semibold')}>
              <Link to={c.to} onClick={opensTab(c.to)} data-opens-tab><c.icon className="size-4" />{c.label}</Link>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }
  if (collapsed) {
    return <>{children.map((c) => <NavItemLink key={c.to} item={c} collapsed nested />)}</>;
  }
  return (
    <div className="flex flex-col gap-0.5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={cn(
          'flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
          inside && !open && 'text-sidebar-foreground',
        )}
      >
        <item.icon className="size-4 shrink-0" />
        <span className="flex-1 text-left">{item.label}</span>
        <ChevronRight className={cn('size-3.5 shrink-0 opacity-70 transition-transform', open && 'rotate-90')} />
      </button>
      {open && children.map((c) => <NavItemLink key={c.to} item={c} nested />)}
    </div>
  );
}

function NavEntry(props: { item: NavItem; collapsed?: boolean; horizontal?: boolean }) {
  return props.item.children?.length ? <NavFolder {...props} /> : <NavItemLink {...props} />;
}

export default function Layout({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const isPlatform = !!user?.roles.includes('SuperAdmin');
  // Open tabs are kept per login, so another user never inherits them.
  const workTabs = useWorkTabs(isPlatform ? '/platform/clients' : '/dashboard', user ? `worktabs:v1:${user.id}` : null);
  return (
    <WorkTabsContext.Provider value={workTabs}>
      <Shell workTabs={workTabs}>{children}</Shell>
    </WorkTabsContext.Provider>
  );
}

function Shell({ children, workTabs }: { children: ReactNode; workTabs: ReturnType<typeof useWorkTabs> }) {
  const { user, logout } = useAuth();
  const opensTab = useOpensTab();
  const navigate = useNavigate();
  const { prefs } = usePrefs();
  const [collapsedState, setCollapsed] = useState(false);
  const isPhone = useIsPhone();
  // On a phone the sidebar is a slide-in drawer over the page, closed by
  // default and on every navigation (adjusted during render, not in an effect).
  const [phoneNavOpen, setPhoneNavOpen] = useState(false);
  const { pathname } = useLocation();
  const [navPath, setNavPath] = useState(pathname);
  if (pathname !== navPath) {
    setNavPath(pathname);
    setPhoneNavOpen(false);
  }
  // 'lite' is the icon-only rail, so it pins the same `collapsed` state the
  // header toggle drives; 'topbar' drops the aside entirely. The phone drawer
  // is always full width, whatever the laptop preference is.
  const sidebarHidden = prefs.nav === 'topbar';
  const collapsed = !isPhone && (prefs.nav === 'lite' || collapsedState);
  // The sidebar is fixed, and portalled overlays land on <body> outside <main>.
  // Publishing its width lets a full-screen overlay stay inside the content area
  // instead of covering the nav (see the CR Workflow dialog).
  const contentLeft = sidebarHidden || isPhone ? '0px' : collapsed ? '4rem' : '15rem';
  useEffect(() => {
    document.documentElement.style.setProperty('--app-content-left', contentLeft);
  }, [contentLeft]);
  // Where a page's own sticky bar starts: under the header, the top navigation
  // bar (in that layout) and the tab strip.
  useEffect(() => {
    document.documentElement.style.setProperty('--app-top', sidebarHidden ? '143px' : '95px');
  }, [sidebarHidden]);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [mobileLoginOpen, setMobileLoginOpen] = useState(false);
  const [mobileAppOpen, setMobileAppOpen] = useState(false);
  const isSuperAdmin = !!user?.roles.includes('SuperAdmin');
  const isAdmin = !!user?.roles.includes('Admin');
  // A Manager assigns consultants and technical assistance, so gets the Products screen (client request).
  const isManager = !!user?.roles.includes('Manager');
  const isCustomerAdmin = !!user?.roles.includes('CustomerAdmin');
  // Customer side = a company's own admin + its employees. Restricted portal.
  const isCustomer = (!!user?.roles.includes('Customer') || isCustomerAdmin) && !isAdmin;
  // A client's account manager decides that client's product requests, so a
  // non-admin staff member who manages any client gets the screen too.
  const { data: requestsAccess } = useQuery<{ allowed: boolean }>({
    queryKey: ['product-requests-access'],
    queryFn: async () => (await api.get('/api/customer-companies/product-requests/access')).data,
    enabled: !!user && !isSuperAdmin && !isAdmin && !isCustomer,
  });
  // A Customer admin whose S/4HANA product approves TRs gets the customer's TR Review.
  const { data: trAccess } = useQuery<{ allowed: boolean }>({
    queryKey: ['my-transports-access'],
    queryFn: async () => (await api.get('/api/my-transports/access')).data,
    enabled: !!user && isCustomerAdmin && !isAdmin,
  });
  // Anyone with people reporting to them gets the My Team screen — and so does a
  // client's account manager or project manager, for their clients' tickets.
  const { data: teamAccess } = useQuery<{ hasTeam: boolean; hasClients?: boolean }>({
    queryKey: ['team-access', user?.id],
    queryFn: async () => (await api.get('/api/team/access')).data,
    enabled: !!user && !isSuperAdmin && !isCustomer,
  });
  const baseNavGroups = isSuperAdmin
    ? superAdminNavGroups
    : (() => {
        const groups = tenantNavGroups
          // Administration is admin-only; regular users just get the Workspace group.
          .filter((group) => group.label !== 'Administration' || isAdmin)
          .map((group) => {
            if (group.label === 'Administration') {
              return {
                ...group,
                items: [
                  ...group.items,
                  { to: '/organization', label: 'Organization', icon: Building2 },
                  { to: '/admin/smtp-config', label: 'Email Settings', icon: Mail },
                  { to: '/admin/email-configuration', label: 'Email Configuration', icon: MailCheck },
                ],
              };
            }
            // Customers see Dashboard, Tickets, and the Knowledge Base (self-service) — not Projects.
            // A customer company admin also gets a Team screen to manage their own people.
            if (group.label === 'Workspace' && isCustomer) {
              // A company admin also reads their company's SSP closed tickets; an employee doesn't.
              const allowed = ['/dashboard', '/tickets', ...(isCustomerAdmin ? ['/ssp-closed-tickets'] : []), '/knowledge-base'];
              // The ITSM dashboards are staff-only, so a customer's Dashboard stays a plain link.
              const items = group.items.filter((i) => allowed.includes(i.to)).map((i): NavItem => ({ ...i, children: undefined }));
              if (isCustomerAdmin) {
                items.push({ to: '/my-products', label: 'Products', icon: Boxes });
                items.push({ to: '/my-change-requests', label: 'Change Request', icon: GitPullRequestArrow });
                if (trAccess?.allowed) items.push({ to: '/my-transports', label: 'TR Review', icon: Truck });
                items.push({ to: '/my-team', label: 'Team', icon: Users });
              }
              return { ...group, items };
            }
            // Agents keep Client Visits: the API gives them their own assigned
            // visits so they can report hours and status back. They also get
            // Clients, read-only — consultants read a client's terms, managers
            // and consultant routing there, though only an Admin changes them.
            if (group.label === 'Workspace' && !isAdmin && !isCustomer) {
              return {
                ...group,
                items: [
                  ...group.items,
                  { to: '/admin/customer-companies', label: 'Clients', icon: Building2 },
                  ...(isManager ? [{ to: '/admin/products', label: 'Products', icon: Boxes }] : []),
                  ...(requestsAccess?.allowed ? [{ to: '/admin/product-requests', label: 'Product Requests', icon: PackagePlus }] : []),
                ],
              };
            }
            return group;
          });
        return groups;
      })();
  // Resource Utilization is for Admins, Managers and a client's account / project
  // manager (client request) — the server refuses anyone else too.
  const seesUtilization = isAdmin || isManager || !!teamAccess?.hasClients;
  const visibleNavGroups = seesUtilization
    ? baseNavGroups
    : baseNavGroups.map((g) => ({ ...g, items: g.items.filter((i) => i.to !== '/resource-utilization') }));
  const navGroups = teamAccess?.hasTeam || teamAccess?.hasClients
    ? visibleNavGroups.map((group) =>
        group.label === 'Workspace'
          ? { ...group, items: [...group.items.slice(0, 2), { to: '/team', label: 'My Team', icon: Network }, ...group.items.slice(2)] }
          : group)
    : visibleNavGroups;
  // Names the work tabs. Folder children come first so a dashboard tab reads by its own name.
  const tabNames = navGroups.flatMap((g) => g.items.flatMap((i) => i.children ?? [i]));

  // The profile chip shows the full name, falling back to the username when none
  // was entered. Read live (refetched on focus), not from the session stored at
  // login — an older session has no name, and a renamed user would never update.
  const { data: profile } = useQuery<{ username: string; name: string | null; photoUrl?: string | null } | null>({
    queryKey: ['my-profile'],
    queryFn: async () => (await api.get('/api/auth/me/profile')).data,
    enabled: !!user,
  });
  const fullName = profile ? profile.name : user?.name;
  const displayName = fullName?.trim() || user?.username || '';
  // The Employee Master photo, else the initials — also when the image won't load.
  const [photoFailed, setPhotoFailed] = useState<string | null>(null);
  const photoSrc = assetUrl(profile?.photoUrl ?? null);
  const profilePhoto = photoSrc && photoSrc !== photoFailed ? photoSrc : null;
  const profileInitials = (() => {
    const words = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
    if (words.length >= 2) return (words[0][0] + words[words.length - 1][0]).toUpperCase();
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (user?.username ?? '').slice(0, 2).toUpperCase();
  })();

  const { data: myClient } = useQuery<MyClient | null>({
    queryKey: ['my-client'],
    queryFn: async () => (await api.get('/api/auth/me/client')).data,
    enabled: !isSuperAdmin,
  });
  const brand = myClient?.customerCompany ?? myClient;
  const clientInactive = useClientInactive();

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  return (
    <div className="flex min-h-screen">
      {!sidebarHidden && isPhone && phoneNavOpen && (
        <div className="fixed inset-0 z-40 bg-black/40 md:hidden" aria-hidden onClick={() => setPhoneNavOpen(false)} />
      )}
      {!sidebarHidden && (
        <aside
          className={cn(
            'app-sidebar fixed top-0 left-0 flex h-screen flex-col overflow-y-auto bg-sidebar px-3 py-6 text-sidebar-foreground transition-[width] duration-200',
            collapsed ? 'w-16' : 'w-60',
            'max-md:z-50 max-md:h-dvh max-md:shadow-xl max-md:transition-transform',
            !phoneNavOpen && 'max-md:-translate-x-full',
          )}
          // A tap on any link closes the phone drawer (the route change does too,
          // but a tap on the page already open changes no route).
          onClick={(e) => { if (isPhone && (e.target as HTMLElement).closest('a')) setPhoneNavOpen(false); }}
        >
          <div className={cn('mb-6 flex items-center px-2', collapsed && 'justify-center px-0')}>
            {!collapsed && (
              <span className="truncate text-sm font-bold tracking-wide text-sidebar-foreground">Ticket Management System</span>
            )}
          </div>

          {/* Customers only: the service provider (the tenant), above the nav — their
              header shows their own company, so this is where they see who serves them. */}
          {!collapsed && isCustomer && myClient?.name && (
            <div className="-mt-2 mb-6 flex items-center gap-3 px-2" title={myClient.name}>
              {myClient.logoUrl ? (
                <img src={assetUrl(myClient.logoUrl)!} alt="" className="size-10 shrink-0 rounded-lg border border-sidebar-border bg-white object-contain" />
              ) : (
                <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-sidebar-foreground/10">
                  <Building2 className="size-5 text-sidebar-foreground/70" />
                </div>
              )}
              <span className="truncate text-base font-semibold text-sidebar-foreground">{myClient.name}</span>
            </div>
          )}

          <nav className="flex flex-1 flex-col gap-4">
            {navGroups.map((group) => (
              <div key={group.label}>
                {!collapsed && (
                  <div className={cn('mb-1 px-3 text-[10px] font-semibold tracking-wider uppercase', group.color)}>
                    {group.label}
                  </div>
                )}
                <div className="flex flex-col gap-1">
                  {group.items.map((item) => (
                    <NavEntry key={item.to} item={item} collapsed={collapsed} />
                  ))}
                </div>
              </div>
            ))}
          </nav>

          <button
            type="button"
            onClick={handleLogout}
            title={collapsed ? 'Sign Out' : undefined}
            className={cn(
              'mt-4 flex shrink-0 items-center gap-2.5 rounded-lg border border-sidebar-border px-3 py-2 text-sm font-medium text-red-400 transition-colors hover:bg-red-500/10 hover:text-red-300',
              collapsed && 'justify-center px-0',
            )}
          >
            <LogOut className="size-4 shrink-0" />
            {!collapsed && 'Sign Out'}
          </button>
        </aside>
      )}

      <main
        className={cn(
          'app-main flex min-h-screen min-w-0 flex-1 flex-col transition-[margin] duration-200',
          sidebarHidden ? 'ml-0' : collapsed ? 'ml-16' : 'ml-60',
          // Phone: the drawer floats over the page, and nothing inside may widen
          // the page past the screen (clip, not hidden, so sticky bars still stick).
          'max-md:ml-0 max-md:overflow-x-clip',
        )}
      >
        <header className="app-topbar sticky top-0 z-20 flex h-14 shrink-0 items-center gap-4 border-b bg-background px-4 max-md:gap-2 max-md:px-2">
          {prefs.nav === 'sidebar' && (
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-md:hidden"
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
            </button>
          )}
          {!sidebarHidden && (
            <button
              type="button"
              onClick={() => setPhoneNavOpen(true)}
              className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground md:hidden"
              aria-label="Open menu"
            >
              <Menu className="size-5" />
            </button>
          )}

          <div className="flex min-w-0 shrink-0 items-center gap-2 border-r pr-4 max-md:border-r-0 max-md:pr-0" data-phone-crowded-hide>
            {isSuperAdmin ? (
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <ShieldCheck className="size-4" />
              </div>
            ) : brand?.logoUrl ? (
              <img src={assetUrl(brand.logoUrl)!} alt={brand.name} className="size-8 shrink-0 rounded-lg border object-cover" />
            ) : (
              <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Building2 className="size-4" />
              </div>
            )}
            <span className="max-w-[160px] truncate text-sm font-semibold text-foreground max-md:hidden">
              {isSuperAdmin ? 'Platform Admin' : (brand?.name ?? 'Ticket Management System')}
            </span>
          </div>

          <GlobalSearch />

          {!isSuperAdmin && clientInactive && (
            <span
              title={INACTIVE_CLIENT_HINT}
              aria-disabled="true"
              className="flex size-8 shrink-0 cursor-not-allowed items-center justify-center rounded-lg bg-primary text-primary-foreground opacity-50" data-phone-crowded-hide
            >
              <Plus className="size-4" />
            </span>
          )}
          {!isSuperAdmin && !clientInactive && (
            <Link
              to="/tickets/new"
              onClick={opensTab('/tickets/new', true)}
              data-opens-tab
              title="Create Ticket"
              className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground hover:bg-primary/90" data-phone-crowded-hide
            >
              <Plus className="size-4" />
            </Link>
          )}

          <div className="flex-1" />

          <LiveClock />
          {/* A page may portal a chip in here, just left of the bell (the New
              Ticket form's support-hours balance). `contents` keeps it out of the
              row's spacing while empty. On a phone, while it holds a chip, the
              logo and the + button give it their room (data-phone-crowded-hide, index.css). */}
          <div id="header-slot" className="contents" />
          <NotificationBell />

          <DropdownMenu modal={false}>
            <DropdownMenuTrigger className="flex shrink-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left outline-none hover:bg-accent"
              title={user?.username}>
              <div className="relative shrink-0">
                {profilePhoto ? (
                  <img src={profilePhoto} alt={displayName} onError={() => setPhotoFailed(profilePhoto)}
                    className="size-8 rounded-full border object-cover" />
                ) : (
                  <div className="flex size-8 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                    {profileInitials}
                  </div>
                )}
                <span className="absolute right-0 bottom-0 size-2.5 rounded-full border-2 border-background bg-emerald-500" title="Online" />
              </div>
              <div className="hidden min-w-0 text-left sm:block">
                {/* Full name only — the username and roles are shown inside the menu. */}
                <div className="truncate text-sm font-medium text-foreground">{displayName}</div>
              </div>
              <ChevronDown className="size-4 shrink-0 text-muted-foreground max-md:hidden" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-[80vh] w-72 overflow-y-auto">
              <PreferencesMenu />
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setChangePasswordOpen(true)}>
                <Lock className="size-4" />
                Change Password
              </DropdownMenuItem>
              {/* A QR the mobile app scans to sign this user in on their phone.
                  Not for a Super Admin, whose sign-in needs the emailed code. */}
              {!user?.roles.includes('SuperAdmin') && (
                <DropdownMenuItem onSelect={() => setMobileLoginOpen(true)}>
                  <Smartphone className="size-4" />
                  Sign in on mobile
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setMobileAppOpen(true)}>
                <Download className="size-4" />
                Download mobile app
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={handleLogout}>
                <LogOut className="size-4" />
                Sign Out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </header>

        {sidebarHidden && (
          <nav className="app-topnav sticky top-14 z-10 flex h-12 shrink-0 items-center gap-1 overflow-x-auto bg-sidebar px-4 py-2 text-sidebar-foreground">
            {navGroups.flatMap((group) =>
              group.items.map((item) => <NavEntry key={`${group.label}-${item.to}`} item={item} horizontal />),
            )}
          </nav>
        )}

        <WorkTabs state={workTabs} items={tabNames} className={cn('app-worktabs', sidebarHidden ? 'top-[104px]' : 'top-14')}>
          {children}
        </WorkTabs>
      </main>

      <ChangePasswordDialog open={changePasswordOpen} onOpenChange={setChangePasswordOpen} />
      <MobileLoginDialog open={mobileLoginOpen} onOpenChange={setMobileLoginOpen} />
      <MobileAppDialog open={mobileAppOpen} onOpenChange={setMobileAppOpen} />
    </div>
  );
}
