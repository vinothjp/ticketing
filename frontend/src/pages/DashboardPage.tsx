import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ListChecks, FolderKanban, ChevronDown, ChevronUp } from 'lucide-react';
import api from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { useDateFormat } from '../lib/dateFormat';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Combobox } from '@/components/ui/combobox';
import { getPriorityMeta, formatDueStatus, isSettledStatus, isOverdueTicket, isCreatedTodayTicket, REOPENED_STATUS, isReopenedTicket, type TicketSummary } from './tickets/ticketHelpers';
import { staffLabel } from '@/lib/staffLabel';
import { ticketSourceLabel, useProviderName } from '@/lib/ticketSource';
import { shownStage, stagesFor } from './change-requests/changeRequestMeta';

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

const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
/** `from=YYYY-MM-01&to=YYYY-MM-<last>` for a `YYYY-MM` key — carries the month filter to the ticket list. */
const monthRange = (key: string) => {
  const [y, m] = key.split('-').map(Number);
  const last = new Date(y, m, 0).getDate();
  return `from=${key}-01&to=${key}-${String(last).padStart(2, '0')}`;
};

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
    <button type="button" onClick={onToggle} className="mt-2 flex items-center gap-1 text-sm font-medium text-primary hover:underline">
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

/** A status tile's colour (client request): done green, rejected red, reopened/overdue orange,
 *  waiting amber, being worked blue. Keyed on the lower-cased label, so a status the tenant
 *  added later falls back to the plain grey tile. `tile` tints the card, `value` the count. */
type Tone = { tile: string; value: string };
const TONES = {
  green: { tile: 'bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/30 dark:hover:bg-emerald-950/50', value: 'text-emerald-600 dark:text-emerald-400' },
  red: { tile: 'bg-red-50 hover:bg-red-100 dark:bg-red-950/30 dark:hover:bg-red-950/50', value: 'text-red-600 dark:text-red-400' },
  orange: { tile: 'bg-orange-50 hover:bg-orange-100 dark:bg-orange-950/30 dark:hover:bg-orange-950/50', value: 'text-orange-600 dark:text-orange-400' },
  amber: { tile: 'bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/30 dark:hover:bg-amber-950/50', value: 'text-amber-600 dark:text-amber-400' },
  blue: { tile: 'bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/30 dark:hover:bg-blue-950/50', value: 'text-blue-600 dark:text-blue-400' },
  violet: { tile: 'bg-violet-50 hover:bg-violet-100 dark:bg-violet-950/30 dark:hover:bg-violet-950/50', value: 'text-violet-600 dark:text-violet-400' },
  cyan: { tile: 'bg-cyan-50 hover:bg-cyan-100 dark:bg-cyan-950/30 dark:hover:bg-cyan-950/50', value: 'text-cyan-600 dark:text-cyan-400' },
  teal: { tile: 'bg-teal-50 hover:bg-teal-100 dark:bg-teal-950/30 dark:hover:bg-teal-950/50', value: 'text-teal-600 dark:text-teal-400' },
  indigo: { tile: 'bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/30 dark:hover:bg-indigo-950/50', value: 'text-indigo-600 dark:text-indigo-400' },
  slate: { tile: 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/50 dark:hover:bg-slate-800', value: 'text-slate-600 dark:text-slate-300' },
} satisfies Record<string, Tone>;
const STATUS_TONE: Record<string, Tone> = {
  open: TONES.blue,
  assigned: TONES.blue,
  'in progress': TONES.blue,
  'on hold': TONES.amber,
  'awaiting vendor update': TONES.amber,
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
/** One labelled group of tiles. */
function DashSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-8">
      <h2 className="mb-3 text-base font-semibold text-foreground">{title}</h2>
      {children}
    </div>
  );
}
/** Tile + count classes for one tone, so every tile reads the same way. */
const tileCls = (t: Tone) => `rounded-lg p-4 transition-colors ${t.tile}`;
const countCls = (t: Tone) => `mt-1 text-3xl font-bold ${t.value}`;

export default function DashboardPage() {
  const providerName = useProviderName();
  const { user } = useAuth();
  const isAdmin = !!user?.roles.includes('Admin');
  const isCustomerAdmin = !!user?.roles.includes('CustomerAdmin');
  // Tasks are internal (agent-to-agent); customers never see them.
  const isCustomer = (!!user?.roles.includes('Customer') || isCustomerAdmin) && !isAdmin;

  // Month filter — defaults to the current month; last 12 months available.
  const [month, setMonth] = useState(monthKey(new Date()));
  const [agentId, setAgentId] = useState('all');

  const monthOptions = useMemo(() => {
    const opts: { value: string; label: string }[] = [];
    const now = new Date();
    for (let i = 0; i < 12; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      opts.push({ value: monthKey(d), label: d.toLocaleString(undefined, { month: 'long', year: 'numeric' }) });
    }
    return opts;
  }, []);

  const { data: tickets = [], isLoading } = useQuery<TicketSummary[]>({
    queryKey: ['tickets'],
    queryFn: async () => (await api.get('/api/tickets')).data,
  });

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
  // month filter; "My project tasks" does follow the admin's agent filter.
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
  const { data: crs = [] } = useQuery<{ id: string; stage?: string | null; createdAt: string; functionalAgentUserId?: string | null }[]>({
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
      if (monthKey(new Date(c.createdAt)) !== month) continue;
      if (isAdmin && agentId !== 'all' && c.functionalAgentUserId !== agentId) continue;
      const st = shownStage(c.stage ?? 'Submission', crHideCab);
      counts[st] = (counts[st] ?? 0) + 1;
    }
    return counts;
  }, [crs, month, agentId, isAdmin, crHideCab]);
  const { fmtDate } = useDateFormat();
  const [showAllQueue, setShowAllQueue] = useState(false);
  const [showAllTasks, setShowAllTasks] = useState(false);
  const [showAllProjectTasks, setShowAllProjectTasks] = useState(false);

  // Scope tickets to the selected month (by created date) and, for admins, the selected agent.
  const scoped = useMemo(() => {
    let list = tickets.filter((t) => monthKey(new Date(t.createdAt)) === month);
    if (isAdmin && agentId !== 'all') {
      list = list.filter((t) => t.technicians.some((tt) => tt.user.id === agentId) || t.secondaryConsultantIds?.includes(agentId));
    }
    return list;
  }, [tickets, month, agentId, isAdmin]);

  // Open tasks for the selected month (by task created date), matching the ticket scope.
  const scopedTasks = useMemo(
    () => myTasks.filter((t) => monthKey(new Date(t.createdAt)) === month),
    [myTasks, month],
  );

  // The task tiles open the task list on the same month and agent they count.
  const taskScope = `${monthRange(month)}${isAdmin && agentId !== 'all' ? `&assignee=${agentId}` : ''}`;
  const resolvedTaskCount = scopedTasks.filter((t) => t.status === 'RESOLVED').length;
  const completedTaskCount = useMemo(
    () => doneTasks.filter((t) => monthKey(new Date(t.createdAt)) === month).length,
    [doneTasks, month],
  );

  // Ticket count per status (within the selected month/agent scope).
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

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-foreground">Dashboard</h1>
        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && (
            // Typeable, 5 rows then scroll (client request) — a tenant's agent
            // list runs long, and an employee id is what people search by.
            <Combobox
              value={agentId}
              // A–Z by the name shown (client request); All agents stays first.
              options={[{ value: 'all', label: 'All agents' }, ...agents
                .map((a) => ({ value: a.id, label: staffLabel(a) }))
                .sort((x, y) => x.label.localeCompare(y.label, undefined, { sensitivity: 'base', numeric: true }))]}
              onChange={(v) => { if (v) setAgentId(v); }}
              placeholder="All agents"
              emptyText="No agent matches that"
              maxRows={5}
              className="w-60"
            />
          )}
          <Select value={month} onValueChange={setMonth}>
            <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
            <SelectContent>
              {monthOptions.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* The tiles in four sections (client request) — Tickets, Tasks, Change
          Requests, Projects — every tile kept, only regrouped. */}
      <DashSection title="Tickets">
      <div className={`grid grid-cols-2 gap-4 sm:grid-cols-3 ${isCustomer ? 'lg:grid-cols-5' : 'lg:grid-cols-6'}`}>
        <Link to="/tickets" className={tileCls(TONES.blue)}>
          <div className="text-sm text-muted-foreground">Unresolved</div>
          <div className={countCls(TONES.blue)}>{isLoading ? '—' : stats.open.length}</div>
        </Link>
        {/* Tickets sitting in the Reopened status (client request) — opens the list filtered to it. */}
        <Link to={`/tickets?status=${encodeURIComponent(REOPENED_STATUS)}`} className={tileCls(TONES.orange)}>
          <div className="text-sm text-muted-foreground">Reopened</div>
          <div className={countCls(TONES.orange)}>{isLoading ? '—' : stats.reopened.length}</div>
        </Link>
        {/* Open tickets with no agent (staff only — assigning is theirs). Opens the
            list's Unassigned view narrowed to open statuses, so the count matches. */}
        {!isCustomer && (
          <Link to={`/tickets?view=unassigned&status=__open__&${monthRange(month)}`} className={tileCls(TONES.amber)}>
            <div className="text-sm text-muted-foreground">Unassigned</div>
            <div className={countCls(TONES.amber)}>{isLoading ? '—' : stats.unassigned.length}</div>
          </Link>
        )}
        <Link to="/tickets" className={tileCls(TONES.cyan)}>
          <div className="text-sm text-muted-foreground">Due today</div>
          <div className={countCls(TONES.cyan)}>{isLoading ? '—' : stats.dueToday.length}</div>
        </Link>
        <Link to="/tickets?view=overdue" className={tileCls(TONES.red)}>
          <div className="text-sm text-muted-foreground">SLA at risk</div>
          <div className={countCls(TONES.red)}>
            {isLoading ? '—' : stats.slaAtRisk.length}
          </div>
        </Link>
        <div className={`rounded-lg p-4 ${TONES.teal.tile}`}>
          <div className="text-sm text-muted-foreground">Avg. resolution</div>
          <div className={countCls(TONES.teal)}>
            {stats.avgResolutionHrs == null ? '—' : `${stats.avgResolutionHrs.toFixed(1)}h`}
          </div>
        </div>
      </div>
      {/* Per-status breakdown — same card style/size as the KPI row, click to filter the list.
          The two condition tiles (Created today / Overdue) ride along at the end, so the desktop
          column count is taken from the real tile count: one evenly-sized row, no wrapping,
          however many statuses the tenant actually uses. */}
      {statusBreakdown.length > 0 && (
        <div className="mt-4">
          <div className="mb-2 text-sm font-medium text-muted-foreground">By status</div>
          <div
            className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:[grid-template-columns:repeat(var(--status-tiles),minmax(0,1fr))]"
            style={{ '--status-tiles': statusBreakdown.length + 2 } as CSSProperties}
          >
            {statusBreakdown.map((s) => {
              const tone = statusTone(s.status);
              return (
                <Link
                  key={s.status}
                  to={`/tickets?status=${encodeURIComponent(s.status)}`}
                  className={tileCls(tone)}
                >
                  <div className="truncate text-sm text-muted-foreground" title={s.status}>{STATUS_LABELS[s.status] ?? s.status}</div>
                  <div className={countCls(tone)}>{s.count}</div>
                </Link>
              );
            })}
            <Link to="/tickets?view=today" className={tileCls(TONES.indigo)}>
              <div className="truncate text-sm text-muted-foreground">Created today</div>
              <div className={countCls(TONES.indigo)}>{createdTodayCount}</div>
            </Link>
            {/* Overdue = delayed: orange, like Reopened. */}
            <Link to="/tickets?view=overdue" className={tileCls(TONES.orange)}>
              <div className="truncate text-sm text-muted-foreground">Overdue</div>
              <div className={countCls(TONES.orange)}>{overdueCount}</div>
            </Link>
          </div>
        </div>
      )}
      </DashSection>

      {!isCustomer && (
        <DashSection title="Tasks">
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <Link to="/tickets?view=tasks" className={tileCls(TONES.violet)}>
            <div className="text-sm text-muted-foreground">Open tasks</div>
            <div className={countCls(TONES.violet)}>{scopedTasks.length}</div>
          </Link>
        {/* Resolved = the assignee has finished, awaiting the lead's review;
            Completed = reviewed and done. Same assignee + month scope as Open tasks. */}
          <Link to={`/tickets?view=tasks&taskStatus=RESOLVED&${taskScope}`} className={tileCls(TONES.amber)}>
            <div className="text-sm text-muted-foreground">Resolved tasks</div>
            <div className={countCls(TONES.amber)}>{resolvedTaskCount}</div>
          </Link>
          <Link to={`/tickets?view=tasks&taskStatus=DONE&${taskScope}`} className={tileCls(TONES.green)}>
            <div className="text-sm text-muted-foreground">Completed tasks</div>
            <div className={countCls(TONES.green)}>{completedTaskCount}</div>
          </Link>
          </div>
        </DashSection>
      )}

      {/* Change Requests by stage (client request) — the month and agent filters
          apply (created that month; the agent = its functional agent). Admins and
          the customer admin see every stage, other staff read Commercial as
          Planning, as on the Change Request screens. */}
      {showCr && (
        <DashSection title="Change Requests">
          <div
            className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:[grid-template-columns:repeat(var(--cr-tiles),minmax(0,1fr))]"
            style={{ '--cr-tiles': crStages.length } as CSSProperties}
          >
            {crStages.map((st) => {
              const tone = CR_STAGE_TONE[st] ?? TONES.slate;
              return (
                <Link key={st} to={`${isCustomer ? '/my-change-requests' : '/change-requests'}?stage=${encodeURIComponent(st)}&month=${month}`} className={tileCls(tone)}>
                  <div className="truncate text-sm text-muted-foreground" title={st}>{st}</div>
                  <div className={countCls(tone)}>{crCounts[st] ?? 0}</div>
                </Link>
              );
            })}
          </div>
        </DashSection>
      )}

      {/* Projects — running projects by health, the same rule as Project Analytics.
          Staff only; like the ticket tiles, each opens the Projects list — filtered to that health. */}
      {!isCustomer && projectSummary && (
        <DashSection title="Projects">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {[
              { label: 'Active projects', value: projectSummary.active, tone: TONES.blue, to: '/projects' },
              { label: 'On track', value: projectSummary.onTrack, tone: TONES.green, to: '/projects?health=on-track' },
              { label: 'At risk', value: projectSummary.atRisk, tone: TONES.amber, to: '/projects?health=at-risk' },
              { label: 'Off track', value: projectSummary.offTrack, tone: TONES.red, to: '/projects?health=off-track' },
            ].map((t) => (
              <Link key={t.label} to={t.to} className={tileCls(t.tone)}>
                <div className="truncate text-sm text-muted-foreground">{t.label}</div>
                <div className={countCls(t.tone)}>{t.value}</div>
              </Link>
            ))}
          </div>
        </DashSection>
      )}

      <div className={`grid grid-cols-1 gap-6 ${isCustomer ? '' : 'lg:grid-cols-2'}`}>
      <section>
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-foreground">Ticket queue</h2>
            {!isLoading && <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground">{queue.length}</span>}
          </div>
          <Button asChild variant="ghost" size="sm">
            <Link to="/tickets">All tickets</Link>
          </Button>
        </div>
        <div className="divide-y border-y">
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
                className="flex items-stretch gap-3 px-4 py-3 transition-colors hover:bg-accent"
              >
                <div className={`w-1 shrink-0 rounded-full ${priority.barClass}`} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-xs text-muted-foreground">#{t.ticketNumber}</span>{' '}
                      <span className="font-medium text-foreground">{t.subject}</span>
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
      </section>

      {!isCustomer && (
      <div className="space-y-8">
      <section>
        <div className="mb-4 flex items-center gap-2">
          <ListChecks className="size-4 text-muted-foreground" />
          <h2 className="text-base font-semibold text-foreground">Open tasks</h2>
          <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground">{scopedTasks.length}</span>
        </div>
        <div className="divide-y border-y">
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
                  className="flex items-stretch gap-3 px-4 py-3 transition-colors hover:bg-accent"
                >
                  <div className={`w-1 shrink-0 rounded-full ${priority.barClass}`} />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-foreground">{task.title}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      <span className="text-muted-foreground">#{task.ticket.ticketNumber}</span> {task.ticket.subject}
                      {due && <> · due {due}</>}
                    </div>
                  </div>
                </Link>
              );
            })
          )}
        </div>
        <ShowAll total={urgentTasks.length} limit={TASK_LIMIT} expanded={showAllTasks} onToggle={() => setShowAllTasks((v) => !v)} />
      </section>

      {/* Open project tasks assigned to me (or the agent picked above), across every running
          project — most urgent first. A click opens the task in its project. */}
      <section>
        <div className="mb-4 flex items-center gap-2">
          <FolderKanban className="size-4 text-muted-foreground" />
          <h2 className="text-base font-semibold text-foreground">My project tasks</h2>
          <span className="rounded-full bg-muted px-1.5 text-xs text-muted-foreground">{urgentProjectTasks.length}</span>
        </div>
        <div className="divide-y border-y">
          {urgentProjectTasks.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">No open project tasks.</p>
          ) : (
            projectTasksShown.map((task) => {
              const due = dueLabel(task.dueDate);
              return (
                <Link
                  key={task.id}
                  to={`/projects/${task.project.id}?tab=tasks&task=${task.id}`}
                  className="flex items-stretch gap-3 px-4 py-3 transition-colors hover:bg-accent"
                >
                  <div className={`w-1 shrink-0 rounded-full ${due.bar}`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium text-foreground" title={task.title}>{task.title}</span>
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
      </section>
      </div>
      )}
      </div>
    </div>
  );
}
