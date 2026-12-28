import { useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowLeftRight, Briefcase, CalendarClock, CalendarPlus, CheckCheck, CheckCircle2, ChevronDown, ChevronUp, CircleDot,
  Clock, FolderKanban, Hourglass, ListChecks, ListTodo, RotateCcw, Ticket, TriangleAlert, UserX, OctagonX, TrendingUp, Activity,
} from 'lucide-react';
import api from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useDateFormat } from '../lib/dateFormat';
import { Badge } from '@/components/ui/badge';
import { Combobox } from '@/components/ui/combobox';
import { getPriorityMeta, formatDueStatus, isSettledStatus, isOverdueTicket, isCreatedTodayTicket, REOPENED_STATUS, isReopenedTicket, type TicketSummary } from './tickets/ticketHelpers';
import { staffLabel } from '@/lib/staffLabel';
import { ticketSourceLabel, useProviderName } from '@/lib/ticketSource';
import { shownStage, stagesFor } from './change-requests/changeRequestMeta';
import { Dropdown, INK, MUTED, Panel, PanelLink, RangeIcon } from './dashboards/itsmParts';
import ScreenHelp from '@/components/ScreenHelp';

interface UserOption { id: string; username: string; name?: string | null; }
interface MyTask {
  id: string;
  title: string;
  status: string;
  createdAt: string;
  dueDate?: string | null;
  ticket: { id: string; ticketNumber: string; subject: string; ticketStatus: string; priority?: string | null };
}

interface MyProjectTask {
  id: string;
  title: string;
  status: string;
  dueDate: string | null;
  taskNumber: number | null;
  project: { id: string; name: string; key: string | null };
}
interface ProjectSummary { active: number; onTrack: number; atRisk: number; offTrack: number }

type PeriodMode = 'today' | 'month' | 'range';
const PERIOD_OPTIONS: { value: PeriodMode; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'month', label: 'Month' },
  { value: 'range', label: 'Date range' },
];

const pad = (n: number) => String(n).padStart(2, '0');
const monthKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
/** Local calendar day as `YYYY-MM-DD` — what the ticket list's from/to filters read. */
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** How many rows each dashboard list shows before "Show all". */
const QUEUE_LIMIT = 6;
const TASK_LIMIT = 5;

const DAY = 86_400_000;
const startOfToday = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); };
/** Most urgent first: overdue (oldest first), then by due date; undated last. */
const byUrgency = (a: { dueDate?: string | null }, b: { dueDate?: string | null }) => {
  const da = a.dueDate ? new Date(a.dueDate).getTime() : Infinity;
  const db = b.dueDate ? new Date(b.dueDate).getTime() : Infinity;
  return da - db;
};

/** "Show all N" / "Show less" under a capped list; renders nothing when the list fits. */
function ShowAll({ total, limit, expanded, onToggle }: { total: number; limit: number; expanded: boolean; onToggle: () => void }) {
  if (total <= limit) return null;
  return (
    <button type="button" onClick={onToggle} className="mt-3 flex items-center gap-1 text-sm font-semibold text-[#1763e9] hover:underline">
      {expanded ? <>Show less <ChevronUp className="size-4" /></> : <>Show all {total} <ChevronDown className="size-4" /></>}
    </button>
  );
}

// Preferred display order for the per-status breakdown row; unknown statuses append after.
const STATUS_ORDER = [
  'Open', 'Assigned', 'In Progress', 'On Hold',
  'Awaiting Vendor Update', 'Awaiting End-user Response',
  'Approval Pending', 'Resolved', 'Closed',
];
// Friendlier labels for a few status boxes (value stays the real status).
const STATUS_LABELS: Record<string, string> = { Open: 'Open tickets' };

/** A tile's colours, sampled from the ITSM dashboards: tinted card, solid icon disc. */
type Tone = { bg: string; border: string; iconBg: string };
const TONES = {
  green: { bg: '#e5f6f3', border: '#d0eee7', iconBg: '#01a75e' },
  red: { bg: '#fee8e8', border: '#f9d4d4', iconBg: '#f65448' },
  orange: { bg: '#fcefec', border: '#f6e0d9', iconBg: '#fea33a' },
  amber: { bg: '#fff6e0', border: '#fbe8b5', iconBg: '#f5a623' },
  blue: { bg: '#e6edfe', border: '#d6e1fb', iconBg: '#3c60cc' },
  violet: { bg: '#eff0fe', border: '#e0e2fb', iconBg: '#8e54df' },
  cyan: { bg: '#e3f6fb', border: '#c7ebf5', iconBg: '#0ea5c6' },
  teal: { bg: '#e4f8f9', border: '#cdeef0', iconBg: '#03b49b' },
  indigo: { bg: '#e8eafd', border: '#d3d7fa', iconBg: '#4f46e5' },
  slate: { bg: '#eef1f7', border: '#dfe4ee', iconBg: '#7884a2' },
} satisfies Record<string, Tone>;
/** Done green, rejected red, reopened orange, waiting amber, being worked blue (client request). */
const STATUS_TONE: Record<string, Tone> = {
  open: TONES.blue,
  assigned: TONES.blue,
  'in progress': TONES.blue,
  'on hold': TONES.amber,
  'awaiting vendor update': TONES.amber,
  'awaiting for customer action': TONES.amber,
  'currently not feasible - awaiting from sap': TONES.amber,
  'awaiting end-user response': TONES.amber,
  resolved: TONES.green,
  closed: TONES.green,
  rejected: TONES.red,
  reopened: TONES.orange,
  'approval pending': TONES.amber,
  duplicate: TONES.slate,
};
const statusTone = (status: string): Tone => STATUS_TONE[status.trim().toLowerCase()] ?? TONES.slate;
/** A Change Request stage's tile colour, in pipeline order. */
const CR_STAGE_TONE: Record<string, Tone> = {
  Submission: TONES.indigo, Planning: TONES.blue, Commercial: TONES.amber, Implementation: TONES.violet,
  UAT: TONES.cyan, Release: TONES.teal, Review: TONES.orange, Close: TONES.green,
};

/** One count tile: icon disc, label, number. A link when it has somewhere to go. */
function Tile({ to, icon, label, value, tone }: { to?: string; icon: ReactNode; label: string; value: ReactNode; tone: Tone }) {
  const cls = 'flex min-w-0 items-center gap-3 rounded-2xl border px-4 py-3.5 transition-shadow max-md:gap-1.5 max-md:px-2.5';
  const body = (
    <>
      <span className="flex size-11 shrink-0 items-center justify-center rounded-full text-white [&>svg]:size-5 max-md:size-7 max-md:[&>svg]:size-4" style={{ background: tone.iconBg }}>{icon}</span>
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium max-md:whitespace-normal max-md:text-xs max-md:leading-tight" title={label} style={{ color: INK }}>{label}</span>
        <span className="truncate text-[26px] font-bold leading-tight" style={{ color: INK }}>{value}</span>
      </span>
    </>
  );
  const style = { background: tone.bg, borderColor: tone.border };
  return to
    ? <Link to={to} className={`${cls} hover:shadow-[0_4px_16px_rgba(20,40,110,0.10)]`} style={style}>{body}</Link>
    : <div className={cls} style={style}>{body}</div>;
}

const TILE_GRID = 'grid grid-cols-2 gap-4 sm:grid-cols-3 xl:grid-cols-6 max-md:gap-2.5';

/** A native date box dressed like the header dropdowns. */
function DateBox({ value, onChange, label, min, max }: { value: string; onChange: (v: string) => void; label: string; min?: string; max?: string }) {
  return (
    <input
      type="date"
      aria-label={label}
      value={value}
      min={min}
      max={max}
      onChange={(e) => onChange(e.target.value)}
      className="h-11 rounded-xl border border-[#dfe5f2] bg-white px-3 text-sm font-medium shadow-[0_1px_4px_rgba(20,40,110,0.05)] outline-none hover:border-[#c8d2ea] focus-visible:ring-2 focus-visible:ring-[#1763e9]/30"
      style={{ color: INK }}
    />
  );
}

/** The white filter box of `Dropdown` (itsmParts), for the typeable filters beside it. */
const FILTER_INPUT = 'h-11! rounded-xl! border-[#dfe5f2]! bg-white! px-4! pr-9! font-medium text-[#0a1033] shadow-[0_1px_4px_rgba(20,40,110,0.05)]! hover:border-[#c8d2ea]!';

export default function DashboardPage() {
  const providerName = useProviderName();
  const { user } = useAuth();
  const isAdmin = !!user?.roles.includes('Admin');
  const isCustomerAdmin = !!user?.roles.includes('CustomerAdmin');
  // Tasks are internal (agent-to-agent); customers never see them.
  const isCustomer = (!!user?.roles.includes('Customer') || isCustomerAdmin) && !isAdmin;

  // Period filter (client request): Today, a month (default: this one, last 12 offered) or a date range.
  const [mode, setMode] = useState<PeriodMode>('month');
  const [month, setMonth] = useState(monthKey(new Date()));
  const [rangeFrom, setRangeFrom] = useState('');
  const [rangeTo, setRangeTo] = useState('');
  const [agentId, setAgentId] = useState('all');
  const [customerId, setCustomerId] = useState('all');
  const [productId, setProductId] = useState('all');

  const monthOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [];
    const now = new Date();
    for (let i = 0; i < 12; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      opts.push({ value: monthKey(d), label: d.toLocaleString(undefined, { month: 'long', year: 'numeric' }) });
    }
    return opts;
  }, []);

  // The chosen period as inclusive local days; an empty end of a range is open.
  const period = useMemo(() => {
    if (mode === 'today') { const t = ymd(new Date()); return { from: t, to: t }; }
    if (mode === 'range') return { from: rangeFrom, to: rangeTo };
    const [y, m] = month.split('-').map(Number);
    return { from: `${month}-01`, to: `${month}-${pad(new Date(y, m, 0).getDate())}` };
  }, [mode, month, rangeFrom, rangeTo]);
  const inPeriod = (iso: string) => {
    const day = ymd(new Date(iso));
    return (!period.from || day >= period.from) && (!period.to || day <= period.to);
  };
  // Carries the period to the lists the tiles open.
  const periodQs = [period.from && `from=${period.from}`, period.to && `to=${period.to}`].filter(Boolean).join('&');
  const withPeriod = (path: string) => (periodQs ? `${path}${path.includes('?') ? '&' : '?'}${periodQs}` : path);

  // The status list's labels — a tile names a status as the Option List does, not by
  // its stored value (a renamed status keeps its value: "Awaiting Vendor Update" reads
  // "Awaiting for Customer Action").
  const { data: statusOptions = [] } = useQuery<{ value: string; label: string }[]>({
    queryKey: ['picklist-options', 'ticketStatus'],
    queryFn: async () => (await api.get('/api/picklist-options', { params: { listKey: 'ticketStatus' } })).data,
  });
  const statusName = (v: string) => statusOptions.find((o) => o.value === v)?.label ?? v;
  const { data: tickets = [], isLoading } = useQuery<TicketSummary[]>({
    queryKey: ['tickets'],
    queryFn: async () => (await api.get('/api/tickets')).data,
  });

  // Customers to filter by — the clients that actually have tickets in view (staff only).
  const customerOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const t of tickets) if (t.customerCompany) seen.set(t.customerCompany.id, t.customerCompany.name);
    return [
      { value: 'all', label: 'All Customers' },
      ...[...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })),
    ];
  }, [tickets]);

  // Products to filter by (client request): staff get the whole catalogue, a
  // customer (who can't read it) the products their tickets are on.
  const { data: catalog = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ['products'],
    queryFn: async () => (await api.get('/api/products')).data,
    enabled: !isCustomer,
  });
  const productOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const p of catalog) seen.set(p.id, p.name);
    for (const t of tickets) if (t.productId && t.productName) seen.set(t.productId, t.productName);
    return [
      { value: 'all', label: 'All products' },
      ...[...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })),
    ];
  }, [tickets, catalog]);
  const productLabel = productOptions.find((o) => o.value === productId)?.label;

  // Agent list for the admin-only agent filter.
  const { data: agents = [] } = useQuery<UserOption[]>({
    queryKey: ['users'],
    queryFn: async () => (await api.get('/api/users')).data,
    enabled: isAdmin,
  });

  // Open tasks assigned to the viewer (or, for admins with an agent selected, that agent).
  const { data: myTasks = [] } = useQuery<MyTask[]>({
    queryKey: ['my-tasks', isAdmin && agentId !== 'all' ? agentId : 'me'],
    queryFn: async () => (await api.get('/api/my-tasks', {
      params: isAdmin && agentId !== 'all' ? { assignee: agentId } : undefined,
    })).data,
    enabled: !isCustomer,
  });

  // Completed (DONE) tasks are settled, so they are not in the open queue above —
  // same assignee scope, fetched by status for the Completed tasks tile.
  const { data: doneTasks = [] } = useQuery<MyTask[]>({
    queryKey: ['my-tasks', isAdmin && agentId !== 'all' ? agentId : 'me', 'DONE'],
    queryFn: async () => (await api.get('/api/my-tasks', {
      params: { status: 'DONE', ...(isAdmin && agentId !== 'all' ? { assignee: agentId } : {}) },
    })).data,
    enabled: !isCustomer,
  });

  // Projects — staff only. Projects run across months, so neither query follows the
  // period filter; "My project tasks" does follow the admin's agent filter.
  const { data: projectSummary } = useQuery<ProjectSummary>({
    queryKey: ['projects', 'dashboard-summary'],
    queryFn: async () => (await api.get('/api/projects/dashboard-summary')).data,
    enabled: !isCustomer,
  });
  const { data: myProjectTasks = [] } = useQuery<MyProjectTask[]>({
    queryKey: ['project-my-tasks', isAdmin && agentId !== 'all' ? agentId : 'me'],
    queryFn: async () => (await api.get('/api/projects/my-tasks', {
      params: isAdmin && agentId !== 'all' ? { assignee: agentId } : undefined,
    })).data,
    enabled: !isCustomer,
  });
  // Change Requests by stage (client request): staff read the list they can
  // open (Admins all), a customer admin their company's own.
  const showCr = !isCustomer || isCustomerAdmin;
  const { data: crs = [] } = useQuery<{ id: string; stage?: string | null; createdAt: string; functionalAgentUserId?: string | null; customerCompanyId?: string | null; productId?: string | null; productName?: string | null }[]>({
    queryKey: isCustomer ? ['my-change-requests'] : ['change-requests', 'all'],
    queryFn: async () => (await api.get(isCustomer ? '/api/my-change-requests' : '/api/change-requests')).data,
    enabled: showCr,
  });
  // Commercial is the Admins' and the customer's; other staff read it as Planning.
  const crHideCab = !isAdmin && !isCustomer;
  const crStages = stagesFor(null, crHideCab);
  const crCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const c of crs) {
      if (!inPeriod(c.createdAt)) continue;
      if (isAdmin && agentId !== 'all' && c.functionalAgentUserId !== agentId) continue;
      if (customerId !== 'all' && c.customerCompanyId !== customerId) continue;
      // The customer's CR list carries the product's name only.
      if (productId !== 'all' && (c.productId ? c.productId !== productId : c.productName !== productLabel)) continue;
      const st = shownStage(c.stage ?? 'Submission', crHideCab);
      counts[st] = (counts[st] ?? 0) + 1;
    }
    return counts;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [crs, period, agentId, customerId, productId, productLabel, isAdmin, crHideCab]);
  const { fmtDate } = useDateFormat();
  const [showAllQueue, setShowAllQueue] = useState(false);
  const [showAllTasks, setShowAllTasks] = useState(false);
  const [showAllProjectTasks, setShowAllProjectTasks] = useState(false);

  // Scope tickets to the selected period (by created date), customer and, for admins, agent.
  const scoped = useMemo(() => {
    let list = tickets.filter((t) => inPeriod(t.createdAt));
    if (customerId !== 'all') list = list.filter((t) => t.customerCompany?.id === customerId);
    if (productId !== 'all') list = list.filter((t) => t.productId === productId);
    if (isAdmin && agentId !== 'all') {
      list = list.filter((t) => t.technicians.some((tt) => tt.user.id === agentId) || t.secondaryConsultantIds?.includes(agentId));
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tickets, period, customerId, productId, agentId, isAdmin]);

  // Open tasks for the selected period (by task created date), matching the ticket scope.
  const scopedTasks = useMemo(
    () => myTasks.filter((t) => inPeriod(t.createdAt)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [myTasks, period],
  );

  // The task tiles open the task list on the same period and agent they count.
  const taskScope = `${periodQs}${isAdmin && agentId !== 'all' ? `${periodQs ? '&' : ''}assignee=${agentId}` : ''}`;
  const taskLink = (status?: string) => {
    const qs = [status && `taskStatus=${status}`, taskScope].filter(Boolean).join('&');
    return `/tickets?view=tasks${qs ? `&${qs}` : ''}`;
  };
  const resolvedTaskCount = scopedTasks.filter((t) => t.status === 'RESOLVED').length;
  const completedTaskCount = useMemo(
    () => doneTasks.filter((t) => inPeriod(t.createdAt)).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doneTasks, period],
  );

  // Ticket count per status (within the selected scope).
  // A fixed baseline is always shown (even at 0) so every dashboard — admin,
  // agent, customer — has the same boxes; other statuses append only if present.
  const statusBreakdown = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const t of scoped) counts[t.ticketStatus] = (counts[t.ticketStatus] ?? 0) + 1;
    const base = ['Open', 'Resolved', 'Closed'];
    // 'Approval Pending' is surfaced as a small "needs approval" flag by the
    // heading instead of a full status card; Reopened has its own tile in the
    // top row, so it isn't counted twice.
    const hidden = new Set(['New', 'Approval Pending', REOPENED_STATUS]);
    const extras = [
      ...STATUS_ORDER.filter((s) => counts[s] && !base.includes(s) && !hidden.has(s)),
      ...Object.keys(counts).filter((s) => !STATUS_ORDER.includes(s) && !base.includes(s) && !hidden.has(s)),
    ];
    return [...base, ...extras].map((status) => ({ status, count: counts[status] ?? 0 }));
  }, [scoped]);

  // Overdue = past due date and not yet resolved/closed (a condition, not a status).
  const overdueCount = useMemo(() => scoped.filter(isOverdueTicket).length, [scoped]);

  // Raised today and not already overdue — the fresh half of the queue.
  const createdTodayCount = useMemo(() => scoped.filter(isCreatedTodayTicket).length, [scoped]);

  const stats = useMemo(() => {
    const open = scoped.filter((t) => !isSettledStatus(t.ticketStatus));
    const now = new Date();
    const dueToday = open.filter((t) => {
      if (!t.dueDate) return false;
      const d = new Date(t.dueDate);
      return d.toDateString() === now.toDateString();
    });
    const slaAtRisk = open.filter((t) => {
      if (!t.dueDate) return false;
      const diffHrs = (new Date(t.dueDate).getTime() - now.getTime()) / (1000 * 60 * 60);
      return diffHrs < 4;
    });
    const resolved = scoped.filter((t) => t.closedDate);
    const avgResolutionHrs = resolved.length
      ? resolved.reduce((sum, t) => sum + (new Date(t.closedDate!).getTime() - new Date(t.createdAt).getTime()), 0)
        / resolved.length / (1000 * 60 * 60)
      : null;

    // Reopened, plus reopen requests still awaiting a decision — same rule as the list's filter.
    const reopened = scoped.filter(isReopenedTicket);
    // Open tickets nobody holds — auto-assignment off or every consultant full.
    const unassigned = open.filter((t) => t.technicians.length === 0);

    return { open, dueToday, slaAtRisk, avgResolutionHrs, reopened, unassigned };
  }, [scoped]);

  // Incoming order — newest arrivals lead, matching the ticket list default. Sorting by due
  // date instead pinned the overdue backlog to the top and buried anything just raised.
  // The first QUEUE_LIMIT show; "Show all" expands the rest in place.
  const queue = useMemo(
    () => [...stats.open].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()),
    [stats.open],
  );
  const queueShown = showAllQueue ? queue : queue.slice(0, QUEUE_LIMIT);

  // Task lists lead with what needs doing first, so the capped top rows are the right ones.
  const urgentTasks = useMemo(() => [...scopedTasks].sort(byUrgency), [scopedTasks]);
  const tasksShown = showAllTasks ? urgentTasks : urgentTasks.slice(0, TASK_LIMIT);
  const urgentProjectTasks = useMemo(() => [...myProjectTasks].sort(byUrgency), [myProjectTasks]);
  const projectTasksShown = showAllProjectTasks ? urgentProjectTasks : urgentProjectTasks.slice(0, TASK_LIMIT);

  /** "3d overdue" / "due today" / "due 18/10/2026", with the tone that goes with it. */
  const dueLabel = (due: string | null) => {
    if (!due) return { text: 'no due date', tone: 'text-muted-foreground', bar: 'bg-muted-foreground/40' };
    const days = Math.floor((startOfToday() - new Date(due).setHours(0, 0, 0, 0)) / DAY);
    if (days > 0) return { text: `${days}d overdue`, tone: 'text-destructive', bar: 'bg-destructive' };
    if (days === 0) return { text: 'due today', tone: 'text-amber-600 dark:text-amber-400', bar: 'bg-amber-500' };
    return { text: `due ${fmtDate(due)}`, tone: 'text-muted-foreground', bar: 'bg-muted-foreground/40' };
  };

  const countBadge = (n: number) => <span className="rounded-full bg-[#e6edfe] px-2.5 py-0.5 text-xs font-bold text-[#1763e9]">{n}</span>;
  const sortedAgents = [{ value: 'all', label: 'All agents' }, ...agents
    .map((a) => ({ value: a.id, label: staffLabel(a) }))
    .sort((x, y) => x.label.localeCompare(y.label, undefined, { sensitivity: 'base', numeric: true }))];

  return (
    <div className="-m-8 min-h-[calc(100svh-3.5rem)] p-8" style={{ background: '#f4f6fe' }}>
      <div className="mx-auto max-w-[1600px] space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-[28px] font-bold tracking-tight" style={{ color: '#000c4e' }}>Dashboard</h1>
            <p className="mt-1 text-base" style={{ color: '#2a3460' }}>Your tickets, tasks, change requests and projects at a glance</p>
          </div>
          <ScreenHelp />
          {/* Every filter on one row (client request), sharing the width evenly;
              they wrap only on a narrow screen. */}
          <div className="flex w-full flex-wrap items-center gap-3 lg:flex-nowrap">
            {isAdmin && (
              // Typeable, 5 rows then scroll (client request) — a tenant's agent
              // list runs long, and an employee id is what people search by.
              <Combobox
                value={agentId}
                options={sortedAgents}
                onChange={(v) => { if (v) setAgentId(v); }}
                placeholder="All agents"
                emptyText="No agent matches that"
                maxRows={5}
                className="h-11 min-w-0 flex-1 basis-44"
                inputClassName={FILTER_INPUT}
              />
            )}
            {!isCustomer && (
              <Dropdown value={customerId} options={customerOptions} onChange={setCustomerId} className="min-w-0 flex-1 basis-44" />
            )}
            <Dropdown value={mode} options={PERIOD_OPTIONS} onChange={setMode} icon={<RangeIcon />} className="min-w-0 flex-1 basis-40" />
            {mode === 'month' && (
              <Dropdown value={month} options={monthOptions} onChange={setMonth} className="min-w-0 flex-1 basis-44" />
            )}
            {mode === 'range' && (
              <div className="flex shrink-0 items-center gap-2 text-sm" style={{ color: MUTED }}>
                <DateBox label="From date" value={rangeFrom} onChange={setRangeFrom} max={rangeTo || undefined} />
                to
                <DateBox label="To date" value={rangeTo} onChange={setRangeTo} min={rangeFrom || undefined} />
              </div>
            )}
            {/* Product (client request): typeable, 5 rows then scroll. Narrows the
                ticket and change request figures, like the customer filter. */}
            <Combobox
              value={productId}
              options={productOptions}
              onChange={(v) => { if (v) setProductId(v); }}
              placeholder="All products"
              emptyText="No product matches that"
              maxRows={5}
              className="h-11 min-w-0 flex-1 basis-44"
                inputClassName={FILTER_INPUT}
            />
          </div>
        </div>

        {/* The tiles in four sections (client request) — Tickets, Tasks, Change
            Requests, Projects — every tile kept, only regrouped. */}
        <Panel title="Tickets" icon={<Ticket />}>
          <div className={TILE_GRID}>
            <Tile to="/tickets" icon={<Ticket />} label="Unresolved" value={isLoading ? '—' : stats.open.length} tone={TONES.blue} />
            {/* Tickets sitting in the Reopened status (client request) — opens the list filtered to it. */}
            <Tile to={`/tickets?status=${encodeURIComponent(REOPENED_STATUS)}`} icon={<RotateCcw />} label="Reopened" value={isLoading ? '—' : stats.reopened.length} tone={TONES.orange} />
            {/* Open tickets with no agent (staff only — assigning is theirs). Opens the
                list's Unassigned view narrowed to open statuses, so the count matches. */}
            {!isCustomer && (
              <Tile to={withPeriod('/tickets?view=unassigned&status=__open__')} icon={<UserX />} label="Unassigned" value={isLoading ? '—' : stats.unassigned.length} tone={TONES.amber} />
            )}
            <Tile to="/tickets" icon={<CalendarClock />} label="Due today" value={isLoading ? '—' : stats.dueToday.length} tone={TONES.cyan} />
            <Tile to="/tickets?view=overdue" icon={<TriangleAlert />} label="SLA at risk" value={isLoading ? '—' : stats.slaAtRisk.length} tone={TONES.red} />
            <Tile
              icon={<Hourglass />}
              label="Avg. resolution"
              value={stats.avgResolutionHrs == null ? '—' : `${stats.avgResolutionHrs.toFixed(1)}h`}
              tone={TONES.teal}
            />
          </div>
          {/* Per-status breakdown — same tiles as the row above, click to filter the list. The two
              condition tiles (Created today / Overdue) ride along at the end. */}
          {statusBreakdown.length > 0 && (
            <div className="mt-5">
              <div className="mb-2 text-sm font-semibold" style={{ color: MUTED }}>By status</div>
              <div className={TILE_GRID}>
                {statusBreakdown.map((s) => (
                  <Tile
                    key={s.status}
                    to={`/tickets?status=${encodeURIComponent(s.status)}`}
                    icon={<CircleDot />}
                    label={STATUS_LABELS[s.status] ?? statusName(s.status)}
                    value={s.count}
                    tone={statusTone(statusName(s.status))}
                  />
                ))}
                <Tile to="/tickets?view=today" icon={<CalendarPlus />} label="Created today" value={createdTodayCount} tone={TONES.indigo} />
                {/* Overdue = delayed: orange, like Reopened. */}
                <Tile to="/tickets?view=overdue" icon={<Clock />} label="Overdue" value={overdueCount} tone={TONES.orange} />
              </div>
            </div>
          )}
        </Panel>

        {!isCustomer && (
          <Panel title="Tasks" icon={<ListChecks />}>
            <div className={TILE_GRID}>
              <Tile to="/tickets?view=tasks" icon={<ListTodo />} label="Open tasks" value={scopedTasks.length} tone={TONES.violet} />
              {/* Resolved = the assignee has finished, awaiting the lead's review;
                  Completed = reviewed and done. Same assignee + period scope as Open tasks. */}
              <Tile to={taskLink('RESOLVED')} icon={<CheckCheck />} label="Resolved tasks" value={resolvedTaskCount} tone={TONES.amber} />
              <Tile to={taskLink('DONE')} icon={<CheckCircle2 />} label="Completed tasks" value={completedTaskCount} tone={TONES.green} />
            </div>
          </Panel>
        )}

        {/* Change Requests by stage (client request) — the period, customer and agent filters
            apply (created in the period; the agent = its functional agent). Admins and
            the customer admin see every stage, other staff read Commercial as
            Planning, as on the Change Request screens. */}
        {showCr && (
          <Panel title="Change Requests" icon={<ArrowLeftRight />}>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 xl:grid-cols-4 max-md:gap-2.5">
              {crStages.map((st) => (
                <Tile
                  key={st}
                  to={`${isCustomer ? '/my-change-requests' : '/change-requests'}?stage=${encodeURIComponent(st)}${mode === 'month' ? `&month=${month}` : ''}`}
                  icon={<ArrowLeftRight />}
                  label={st}
                  value={crCounts[st] ?? 0}
                  tone={CR_STAGE_TONE[st] ?? TONES.slate}
                />
              ))}
            </div>
          </Panel>
        )}

        {/* Projects — running projects by health, the same rule as Project Analytics.
            Staff only; like the ticket tiles, each opens the Projects list — filtered to that health. */}
        {!isCustomer && projectSummary && (
          <Panel title="Projects" icon={<Briefcase />}>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4 max-md:gap-2.5">
              <Tile to="/projects" icon={<Activity />} label="Active projects" value={projectSummary.active} tone={TONES.blue} />
              <Tile to="/projects?health=on-track" icon={<TrendingUp />} label="On track" value={projectSummary.onTrack} tone={TONES.green} />
              <Tile to="/projects?health=at-risk" icon={<TriangleAlert />} label="At risk" value={projectSummary.atRisk} tone={TONES.amber} />
              <Tile to="/projects?health=off-track" icon={<OctagonX />} label="Off track" value={projectSummary.offTrack} tone={TONES.red} />
            </div>
          </Panel>
        )}

        <div className={`grid grid-cols-1 gap-5 ${isCustomer ? '' : 'lg:grid-cols-2'}`}>
          <Panel
            title="Ticket queue"
            icon={<Ticket />}
            action={<span className="flex items-center gap-3">{!isLoading && countBadge(queue.length)}<PanelLink to="/tickets">All tickets</PanelLink></span>}
          >
            <div className="divide-y divide-[#eef1f8] overflow-hidden rounded-xl border border-[#e3e8f4]">
              {isLoading && <p className="p-4 text-sm text-muted-foreground">Loading...</p>}
              {!isLoading && queue.length === 0 && (
                <p className="p-4 text-sm text-muted-foreground">No open tickets for this period.</p>
              )}
              {queueShown.map((t) => {
                const priority = getPriorityMeta(t.priority);
                const due = formatDueStatus(t.dueDate, t.ticketStatus);
                return (
                  <Link
                    key={t.id}
                    to={`/tickets/${t.id}`}
                    className="flex items-stretch gap-3 px-4 py-3 transition-colors hover:bg-[#f7f9fe]"
                  >
                    <div className={`w-1 shrink-0 rounded-full ${priority.barClass}`} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <span className="text-xs text-muted-foreground">#{t.ticketNumber}</span>{' '}
                          <span className="font-medium" style={{ color: INK }}>{t.subject}</span>
                        </div>
                        <div className="shrink-0 text-right text-xs">
                          <div className={due.tone === 'overdue' ? 'text-destructive' : 'text-muted-foreground'}>{due.label}</div>
                          {/* Who it is for: the client, or "Internal Ticket / <provider>". */}
                          <div className="text-muted-foreground">{ticketSourceLabel(t.customerCompany?.name, providerName)}</div>
                        </div>
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        <Badge variant={priority.code === 'P1' ? 'destructive' : 'secondary'}>{priority.label}</Badge>
                        <Badge variant="outline">{t.template?.name}</Badge>
                        {t.ticketCategory && <Badge variant="outline">{t.ticketCategory}</Badge>}
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
            <ShowAll total={queue.length} limit={QUEUE_LIMIT} expanded={showAllQueue} onToggle={() => setShowAllQueue((v) => !v)} />
          </Panel>

          {!isCustomer && (
            <div className="space-y-5">
              <Panel title="Open tasks" icon={<ListChecks />} action={countBadge(scopedTasks.length)}>
                <div className="divide-y divide-[#eef1f8] overflow-hidden rounded-xl border border-[#e3e8f4]">
                  {scopedTasks.length === 0 ? (
                    <p className="p-4 text-sm text-muted-foreground">No open tasks for this period.</p>
                  ) : (
                    tasksShown.map((task) => {
                      const priority = getPriorityMeta(task.ticket.priority);
                      const due = task.dueDate
                        ? new Date(task.dueDate).toLocaleString(undefined, { month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' })
                        : null;
                      return (
                        <Link
                          key={task.id}
                          to={`/tickets/${task.ticket.id}`}
                          className="flex items-stretch gap-3 px-4 py-3 transition-colors hover:bg-[#f7f9fe]"
                        >
                          <div className={`w-1 shrink-0 rounded-full ${priority.barClass}`} />
                          <div className="min-w-0 flex-1">
                            <div className="text-sm font-medium" style={{ color: INK }}>{task.title}</div>
                            <div className="mt-0.5 text-xs text-muted-foreground">
                              <span>#{task.ticket.ticketNumber}</span> {task.ticket.subject}
                              {due && <> · due {due}</>}
                            </div>
                          </div>
                        </Link>
                      );
                    })
                  )}
                </div>
                <ShowAll total={urgentTasks.length} limit={TASK_LIMIT} expanded={showAllTasks} onToggle={() => setShowAllTasks((v) => !v)} />
              </Panel>

              {/* Open project tasks assigned to me (or the agent picked above), across every running
                  project — most urgent first. A click opens the task in its project. */}
              <Panel title="My project tasks" icon={<FolderKanban />} action={countBadge(urgentProjectTasks.length)}>
                <div className="divide-y divide-[#eef1f8] overflow-hidden rounded-xl border border-[#e3e8f4]">
                  {urgentProjectTasks.length === 0 ? (
                    <p className="p-4 text-sm text-muted-foreground">No open project tasks.</p>
                  ) : (
                    projectTasksShown.map((task) => {
                      const due = dueLabel(task.dueDate);
                      return (
                        <Link
                          key={task.id}
                          to={`/projects/${task.project.id}?tab=tasks&task=${task.id}`}
                          className="flex items-stretch gap-3 px-4 py-3 transition-colors hover:bg-[#f7f9fe]"
                        >
                          <div className={`w-1 shrink-0 rounded-full ${due.bar}`} />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-sm font-medium" title={task.title} style={{ color: INK }}>{task.title}</span>
                              <span className={`shrink-0 text-xs ${due.tone}`}>{due.text}</span>
                            </div>
                            <div className="mt-0.5 truncate text-xs text-muted-foreground" title={task.project.name}>
                              {task.project.key && task.taskNumber != null && <span>{task.project.key}-{task.taskNumber} · </span>}
                              {task.project.name}
                            </div>
                          </div>
                        </Link>
                      );
                    })
                  )}
                </div>
                <ShowAll total={urgentProjectTasks.length} limit={TASK_LIMIT} expanded={showAllProjectTasks} onToggle={() => setShowAllProjectTasks((v) => !v)} />
              </Panel>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
