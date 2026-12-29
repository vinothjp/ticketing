import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Plus, ChevronDown, Download, X, ArrowRight, ArrowUpDown, CalendarDays, CalendarRange, Hourglass } from 'lucide-react';
import { toast } from 'sonner';
import api from '../../lib/api';
import { taskStatusLabel } from './detail/taskMeta';
import { ticketSourceLabel, useProviderName } from '@/lib/ticketSource';
import { downloadFilePost, blobErrorMessage } from '../../lib/download';
import { useAuth } from '../../context/AuthContext';
import FreshOnNavigate from '@/lib/FreshOnNavigate';
import { useSyncListParams } from '@/lib/listState';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent,
  DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuCheckboxItem,
} from '@/components/ui/dropdown-menu';
import { getPriorityMeta, getSlaMeta, isOverdueTicket, isSettledStatus, isCreatedTodayTicket, REOPENED_STATUS, isReopenedTicket, getApprovalMeta, getReopenMeta, getModuleChangeMeta, monthKey, monthLabel, dayKey, monthRange, agentName, type TicketSummary } from './ticketHelpers';
import { useDateFormat } from '@/lib/dateFormat';
import { staffLabel } from '@/lib/staffLabel';
import ImportExportBar from '@/components/ImportExportBar';
import { INACTIVE_CLIENT_HINT, useClientInactive } from '@/lib/clientStatus';
import ScreenHelp from '@/components/ScreenHelp';
import ResourcePlannerDialog from '@/components/resource-planner/ResourcePlannerDialog';
import KbSuggest from '@/components/KbSuggest';

interface TemplateSummary { id: string; name: string; }
interface CompanyOption { id: string; name: string; }
interface UserOption { id: string; username: string; name?: string | null; }
interface PicklistOpt { value: string; label: string; isActive?: boolean }
interface MyTask {
  id: string;
  title: string;
  status: string;
  dueDate?: string | null;
  assigneeName?: string | null;
  createdAt?: string;
  ticket: { id: string; ticketNumber: string; subject: string; ticketStatus: string; priority?: string | null };
}

type ViewKey = 'all' | 'mine' | 'today' | 'overdue' | 'unassigned' | 'tasks' | 'pending' | 'team';
type SortKey = 'newest' | 'oldest' | 'priority' | 'due';

// Deep-link-only status groups (the dashboards' Open / Resolved tiles count every
// open or settled status at once). The filter itself offers only the option list.
const OPEN_STATUSES = '__open__';
const SETTLED_STATUSES = '__settled__';
// The Region filter's entry for tickets whose client has no region (or no client).
const NO_REGION = '__none__';
// The Employee filter's entry for tickets nobody holds.
const NO_EMPLOYEE = '__none__';
const PRIORITY_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

/** Aging report buckets (client request): whole days since the ticket was raised. */
const AGE_BUCKETS = [
  { key: '0-7', label: '0-7 days', max: 7 },
  { key: '8-15', label: '8-15 days', max: 15 },
  { key: '16-30', label: '16-30 days', max: 30 },
  { key: '31-100', label: '31-100 days', max: 100 },
  { key: '100+', label: '>100 days', max: Infinity },
] as const;
function ageBucket(createdAt: string, now: number): string {
  const days = Math.max(0, Math.floor((now - new Date(createdAt).getTime()) / 86_400_000));
  return AGE_BUCKETS.find((b) => days <= b.max)!.key;
}

// The list's filters live in the address (useSyncListParams), so Back from a
// ticket restores them; the menu item or a dashboard tile starts afresh.
export default function TicketListPage() {
  return <FreshOnNavigate><TicketList /></FreshOnNavigate>;
}

function TicketList() {
  const clientInactive = useClientInactive();
  const providerName = useProviderName();
  const { fmtDateTime } = useDateFormat();
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const isAdmin = !!user?.roles.includes('Admin');
  const isProviderStaff = !!user?.roles.some((r) => r === 'Admin' || r === 'Viewer' || r === 'Manager');
  const [plannerOpen, setPlannerOpen] = useState(false);
  const [searchParams] = useSearchParams();

  // Admins can reassign technicians inline from the list; each row's menu loads
  // that ticket's own agents when opened (AssignedTo).
  const assignMutation = useMutation({
    mutationFn: ({ id, userIds }: { id: string; userIds: string[] }) =>
      api.put(`/api/tickets/${id}/technicians`, { userIds }),
    onSuccess: (_r, { id }) => {
      qc.invalidateQueries({ queryKey: ['tickets'] });
      qc.invalidateQueries({ queryKey: ['ticket-assignable', id] });
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error assigning'),
  });

  // Status / priority options for inline editing (admins only).
  const { data: statusOpts = [] } = useQuery<PicklistOpt[]>({
    queryKey: ['picklist-options', 'ticketStatus'],
    queryFn: async () => (await api.get('/api/picklist-options', { params: { listKey: 'ticketStatus' } })).data,
  });
  const { data: priorityOpts = [] } = useQuery<PicklistOpt[]>({
    queryKey: ['picklist-options', 'priority'],
    queryFn: async () => (await api.get('/api/picklist-options', { params: { listKey: 'priority' } })).data,
    enabled: isAdmin,
  });
  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: Record<string, unknown> }) => api.put(`/api/tickets/${id}`, data),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tickets'] }),
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error updating ticket'),
  });
  // Every filter below starts from the address — a dashboard tile's link, or the
  // list as it was left when Back returns to it — and is written back to it by
  // useSyncListParams further down.
  const [typeFilter, setTypeFilter] = useState<string[]>(() => searchParams.getAll('type').filter(Boolean));

  // Initial view/status/priority/category/created range can be deep-linked from the
  // dashboards (?view=, ?status=, ?priority=, ?category=, ?from=&to=), so a tile
  // opens on exactly the tickets it counted. `status` also takes the two groups
  // OPEN_STATUSES / SETTLED_STATUSES, since a tile counts every open status at once.
  const initialView = (searchParams.get('view') ?? 'all') as ViewKey;
  const [view, setView] = useState<ViewKey>(
    (['all', 'mine', 'today', 'overdue', 'unassigned', 'tasks', 'pending', 'team'] as string[]).includes(initialView) ? initialView : 'all',
  );
  // Status, priority and template are multi-select (client request): empty = all.
  const [priorityFilter, setPriorityFilter] = useState<string[]>(
    searchParams.getAll('priority').filter(Boolean).map((p) => p.toLowerCase()),
  );
  const [categoryFilter, setCategoryFilter] = useState<string>(searchParams.get('category') ?? 'all');
  const linkedStatuses = searchParams.getAll('status').filter(Boolean);
  const [statusGroup, setStatusGroup] = useState<string>(
    linkedStatuses.find((s) => s === OPEN_STATUSES || s === SETTLED_STATUSES) ?? '',
  );
  const [statusFilter, setStatusFilterRaw] = useState<string[]>(
    linkedStatuses.filter((s) => s !== OPEN_STATUSES && s !== SETTLED_STATUSES),
  );
  // Any pick on the filter replaces a dashboard's open/settled group.
  const setStatusFilter = (v: string[]) => { setStatusGroup(''); setStatusFilterRaw(v); };
  const [companyFilter, setCompanyFilter] = useState<string>(searchParams.get('company') ?? 'all');
  // Region: the client's free-text region, offered exactly as typed (no option list).
  const [regionFilter, setRegionFilter] = useState<string[]>(() => searchParams.getAll('region').filter(Boolean));
  // Employee: the ticket's assigned agent (client request) — offered only to
  // Admins, Managers, functional leads, account and project managers.
  const [employeeFilter, setEmployeeFilter] = useState<string[]>(() => searchParams.getAll('employee').filter(Boolean));
  // Aging report (client request): how long since the ticket was raised.
  // several buckets at once; empty = all
  const [ageFilter, setAgeFilter] = useState<string[]>(() => searchParams.getAll('age').filter((a) => AGE_BUCKETS.some((b) => b.key === a)));
  // Queue default: incoming order — newest first, so the latest arrivals lead.
  const [sort, setSort] = useState<SortKey>(() => {
    const v = searchParams.get('sort') ?? '';
    return (['newest', 'oldest', 'priority', 'due'] as string[]).includes(v) ? v as SortKey : 'newest';
  });
  // The month and the date range are one filter, not two: the range is what
  // applies, and picking a month just fills it in. Typing a date by hand turns
  // the dropdown to 'custom', so the two can never disagree about what is shown.
  // Read once, as the screen opened: the address follows the range from then on.
  const [{ linkedFrom, linkedTo }] = useState(() => {
    const day = (v: string | null) => (/^\d{4}-\d{2}-\d{2}$/.test(v ?? '') ? v! : '');
    return { linkedFrom: day(searchParams.get('from')), linkedTo: day(searchParams.get('to')) };
  });
  const [month, setMonth] = useState(() => {
    const m = searchParams.get('month') ?? '';
    if (/^\d{4}-\d{2}$/.test(m)) return m;
    return linkedFrom || linkedTo ? 'custom' : 'all';
  });
  const [dateFrom, setDateFrom] = useState(linkedFrom);
  const [dateTo, setDateTo] = useState(linkedTo);
  const badRange = !!dateFrom && !!dateTo && dateFrom > dateTo;

  const pickMonth = (v: string) => {
    // Radix emits '' when its value briefly has no matching item; a real pick never is.
    if (!v || v === 'custom' || v === month) return;
    const [from, to] = v === 'all' ? ['', ''] : monthRange(v);
    setMonth(v);
    setDateFrom(from);
    setDateTo(to);
  };
  const setRange = (from: string, to: string) => {
    setDateFrom(from);
    setDateTo(to);
    setMonth(from || to ? 'custom' : 'all');
  };

  const { data: tickets = [], isLoading } = useQuery<TicketSummary[]>({
    queryKey: ['tickets'],
    queryFn: async () => (await api.get('/api/tickets')).data,
  });
  const { data: templates = [] } = useQuery<TemplateSummary[]>({
    queryKey: ['templates'],
    queryFn: async () => (await api.get('/api/templates')).data,
  });
  // Customer side (employees + their company admin) get the restricted portal.
  const isCustomer = (!!user?.roles.includes('Customer') || !!user?.roles.includes('CustomerAdmin')) && !isAdmin;
  const isCustomerAdmin = isCustomer && !!user?.roles.includes('CustomerAdmin');
  // "Awaiting approval" holds what is waiting on *this* viewer's decision, and
  // each role decides different things: the provider Admin both change requests
  // and reopen requests, a client's company admin their own people's change
  // requests (before the provider sees them), and a member of staff the reopen
  // requests put to them as a client product's project manager.
  // A module change request is put to the client's account manager / project
  // manager (or an Admin) — `decidesModuleChange` from the API.
  const awaitsMe = (t: TicketSummary) => !!t.decidesModuleChange || (
    isAdmin
      ? t.approvalStatus === 'PENDING' || t.reopenRequestStatus === 'PENDING'
      : isCustomerAdmin
        ? t.approvalStatus === 'PENDING_CUSTOMER'
        : !isCustomer && t.reopenRequestStatus === 'PENDING' && t.reopenApproverUserId === user?.id);
  const showPending = isAdmin || isCustomerAdmin || !isCustomer;
  // Open tasks assigned to the current agent (internal — customers never see tasks).
  const { data: myTasks = [] } = useQuery<MyTask[]>({
    queryKey: ['my-tasks'],
    queryFn: async () => (await api.get('/api/my-tasks')).data,
    enabled: !isCustomer,
  });
  // The dashboard's Resolved / Completed tasks tiles land here with
  // `taskStatus` (and the admin's picked agent as `assignee`); picking another
  // view drops it. Completed tasks are settled, so they need their own fetch.
  const [taskStatus, setTaskStatus] = useState(() => {
    const v = searchParams.get('taskStatus') ?? '';
    return v === 'RESOLVED' || v === 'DONE' ? v : '';
  });
  const [taskAssignee] = useState(() => (isAdmin ? searchParams.get('assignee') ?? '' : ''));

  useSyncListParams(
    {
      view,
      taskStatus,
      assignee: taskStatus ? taskAssignee : '',
      from: dateFrom,
      to: dateTo,
      month: /^\d{4}-\d{2}$/.test(month) ? month : '',
      status: statusGroup ? [statusGroup] : statusFilter,
      priority: priorityFilter,
      category: categoryFilter,
      type: typeFilter,
      company: companyFilter,
      region: regionFilter,
      employee: employeeFilter,
      age: ageFilter,
      sort,
    },
    { view: 'all', category: 'all', company: 'all', sort: 'newest' },
  );
  const { data: statusTasks = [] } = useQuery<MyTask[]>({
    queryKey: ['my-tasks', taskAssignee || 'me', taskStatus],
    queryFn: async () => (await api.get('/api/my-tasks', {
      params: { status: taskStatus, ...(taskAssignee ? { assignee: taskAssignee } : {}) },
    })).data,
    enabled: !isCustomer && !!taskStatus,
  });
  const { data: companies = [] } = useQuery<CompanyOption[]>({
    queryKey: ['customer-companies'],
    queryFn: async () => (await api.get('/api/customer-companies')).data,
    enabled: !isCustomer,
  });

  // What the Assigned tasks view lists: the open queue, or a tile's status —
  // narrowed to the tile's month by the task's created date, as the tile counts.
  const listedTasks = (taskStatus ? statusTasks : myTasks).filter((t) => {
    const day = t.createdAt?.slice(0, 10) ?? '';
    return (!taskStatus || !linkedFrom || day >= linkedFrom) && (!taskStatus || !linkedTo || day <= linkedTo);
  });
  const taskHeading = taskStatus === 'RESOLVED' ? 'Resolved tasks' : taskStatus === 'DONE' ? 'Completed tasks' : 'Assigned tasks';

  const categories = useMemo(
    () => Array.from(new Set(tickets.map((t) => t.ticketCategory).filter((c): c is string => !!c))),
    [tickets],
  );
  // The tenant's own status list, in its order (client request); Reopened is
  // always offered, even before the list carries it.
  const statuses = useMemo(() => {
    const labels = statusOpts.filter((o) => o.isActive !== false).map((o) => o.label);
    return labels.some((l) => l.toLowerCase() === REOPENED_STATUS.toLowerCase()) ? labels : [...labels, REOPENED_STATUS];
  }, [statusOpts]);

  // Every region the listed tickets' clients carry, A–Z, then "No region" for
  // internal tickets and clients with none. Values are offered exactly as stored.
  const regions = useMemo(() => {
    const found = Array.from(new Set(tickets.map((t) => t.customerCompany?.region?.trim()).filter((r): r is string => !!r)))
      .sort((a, b) => a.localeCompare(b));
    const opts = found.map((r) => ({ value: r, label: r }));
    return tickets.some((t) => !t.customerCompany?.region?.trim()) ? [...opts, { value: NO_REGION, label: 'No region' }] : opts;
  }, [tickets]);

  // Who may use the Employee filter is the server's call (functional lead,
  // account / project manager need a lookup); Admins and Managers always may.
  const { data: employeeFilterAccess } = useQuery<{ allowed: boolean }>({
    queryKey: ['ticket-employee-filter'],
    queryFn: async () => (await api.get('/api/tickets/employee-filter')).data,
    enabled: !isCustomer,
    staleTime: 5 * 60_000,
  });
  const showEmployeeFilter = !isCustomer && !!employeeFilterAccess?.allowed;
  // Every agent holding a listed ticket, A–Z by name, then "Unassigned".
  const employees = useMemo(() => {
    const seen = new Map<string, string>();
    for (const t of tickets) for (const x of t.technicians) seen.set(x.user.id, agentName(x.user));
    const opts = [...seen].map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }));
    return tickets.some((t) => t.technicians.length === 0) ? [...opts, { value: NO_EMPLOYEE, label: 'Unassigned' }] : opts;
  }, [tickets]);

  // Months that have tickets, newest first, plus the current month whether or not
  // anything has landed in it yet — the month you are standing in is the one you
  // most want to watch, and deriving purely from the data made it vanish until
  // the first ticket of the month arrived.
  const monthOptions = useMemo(
    () => Array.from(new Set([monthKey(new Date()), ...tickets.map((t) => monthKey(new Date(t.createdAt)))]))
      .sort()
      .reverse(),
    [tickets],
  );

  // The created-date range sits upstream of every other filter, so it scopes the
  // tab counts as well as the rows — a count of 69 above four rows would just
  // read wrong. Both ends are inclusive; a From after To shows nothing.
  const scoped = useMemo(() => {
    if (badRange) return [];
    if (!dateFrom && !dateTo) return tickets;
    return tickets.filter((t) => {
      const day = dayKey(new Date(t.createdAt));
      return (!dateFrom || day >= dateFrom) && (!dateTo || day <= dateTo);
    });
  }, [tickets, dateFrom, dateTo, badRange]);

  const byType = useMemo(
    () => (typeFilter.length ? scoped.filter((t) => !!t.template?.name && typeFilter.includes(t.template.name)) : scoped),
    [scoped, typeFilter],
  );

  // Every filter but the tab — what each tab's count reads, so a count always
  // matches the rows that tab would show with the filters as they stand (client
  // request; it used to follow only the date range and the template).
  const matchesFilters = useCallback((t: (typeof byType)[number]) => {
    if (priorityFilter.length && !priorityFilter.includes((t.priority ?? '').toLowerCase())) return false;
    if (categoryFilter !== 'all' && t.ticketCategory !== categoryFilter) return false;
    if (statusGroup === OPEN_STATUSES) { if (isSettledStatus(t.ticketStatus)) return false; }
    else if (statusGroup === SETTLED_STATUSES) { if (!isSettledStatus(t.ticketStatus)) return false; }
    else if (statusFilter.length && !statusFilter.some((s) => (s === REOPENED_STATUS
      ? isReopenedTicket(t) // + pending reopen requests
      : t.ticketStatus === s))) return false;
    if (companyFilter !== 'all' && t.customerCompany?.id !== companyFilter) return false;
    if (regionFilter.length && !regionFilter.includes(t.customerCompany?.region?.trim() || NO_REGION)) return false;
    if (showEmployeeFilter && employeeFilter.length && !employeeFilter.some((e) => (e === NO_EMPLOYEE
      ? t.technicians.length === 0
      : t.technicians.some((x) => x.user.id === e)))) return false;
    return true;
  }, [priorityFilter, categoryFilter, statusFilter, statusGroup, companyFilter, regionFilter, showEmployeeFilter, employeeFilter]);

  // Ages are read against when the screen was opened.
  const [now] = useState(() => Date.now());

  const viewCounts = useMemo(() => {
    const base = byType.filter((t) => matchesFilters(t) && (!ageFilter.length || ageFilter.includes(ageBucket(t.createdAt, now))));
    return {
      all: base.length,
      mine: base.filter((t) => t.technicians.some((tt) => tt.user.id === user?.id) || t.secondaryConsultantIds?.includes(user?.id ?? '')).length,
      today: base.filter(isCreatedTodayTicket).length,
      overdue: base.filter(isOverdueTicket).length,
      unassigned: base.filter((t) => t.technicians.length === 0).length,
      tasks: myTasks.length,
      pending: base.filter(awaitsMe).length,
      team: base.filter((t) => t.teamTicket).length,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- awaitsMe reads only the role flags and user id
  }, [byType, matchesFilters, ageFilter, now, user?.id, myTasks.length, isAdmin, isCustomerAdmin, isCustomer]);

  const beforeAge = useMemo(() => {
    let list = byType;
    if (view === 'mine') list = list.filter((t) => t.technicians.some((tt) => tt.user.id === user?.id) || t.secondaryConsultantIds?.includes(user?.id ?? ''));
    if (view === 'today') list = list.filter(isCreatedTodayTicket);
    if (view === 'overdue') list = list.filter(isOverdueTicket);
    if (view === 'unassigned') list = list.filter((t) => t.technicians.length === 0);
    if (view === 'pending') list = list.filter(awaitsMe);
    if (view === 'team') list = list.filter((t) => t.teamTicket);
    return list.filter(matchesFilters);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- awaitsMe reads only the role flags and user id
  }, [byType, view, matchesFilters, user?.id, isAdmin, isCustomerAdmin, isCustomer]);

  // Aging report (client request): each bucket's count is over the list as every
  // other filter leaves it, so picking a bucket shows exactly that many rows.
  const ageCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const t of beforeAge) {
      const b = ageBucket(t.createdAt, now);
      counts[b] = (counts[b] ?? 0) + 1;
    }
    return counts;
  }, [beforeAge, now]);
  const filtered = useMemo(() => {
    if (!ageFilter.length) return beforeAge;
    return beforeAge.filter((t) => ageFilter.includes(ageBucket(t.createdAt, now)));
  }, [beforeAge, ageFilter, now]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    list.sort((a, b) => {
      switch (sort) {
        case 'oldest':
          return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        case 'priority':
          return (PRIORITY_ORDER[(a.priority ?? '').toLowerCase()] ?? 99) - (PRIORITY_ORDER[(b.priority ?? '').toLowerCase()] ?? 99);
        case 'due':
          if (!a.dueDate) return 1;
          if (!b.dueDate) return -1;
          return new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
        case 'newest':
        default:
          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
    });
    return list;
  }, [filtered, sort]);

  const allViews: { key: ViewKey; label: string; count: number }[] = [
    { key: 'all', label: 'All tickets', count: viewCounts.all },
    { key: 'mine', label: 'Assigned tickets', count: viewCounts.mine },
    // A manager's reports' tickets — only for someone who has any.
    ...(viewCounts.team ? [{ key: 'team' as const, label: 'My team', count: viewCounts.team }] : []),
    { key: 'tasks', label: 'Assigned tasks', count: viewCounts.tasks },
    { key: 'today', label: 'Created today', count: viewCounts.today },
    { key: 'overdue', label: 'Overdue', count: viewCounts.overdue },
    { key: 'unassigned', label: 'Unassigned', count: viewCounts.unassigned },
    // Everything waiting on this viewer's decision — see `awaitsMe`. A client's
    // employee decides nothing, so they don't get the tab.
    ...(showPending ? [{ key: 'pending' as const, label: 'Awaiting approval', count: viewCounts.pending }] : []),
  ];
  // Customers only get their own ticket views — agent/task concepts are hidden.
  const views = isCustomer ? allViews.filter((v) => ['all', 'today', 'overdue', 'pending'].includes(v.key)) : allViews;

  // Export what the screen is showing, as a spreadsheet.
  //
  // The rows go to the server as ids rather than being written out here: a CSV
  // built in the browser carries no column widths, so every date column opened
  // as ######## in Excel, and the figures would have been the list payload's
  // rather than the booked worklog hours every other ticket screen quotes. The
  // date range, view, filters and sort stay client-side — the server narrows the
  // rows it would have returned anyway, so the download is this table.
  const exportSheet = useMutation({
    mutationFn: () =>
      downloadFilePost(
        '/api/tickets/export',
        // The range only names the file; the ids decide the rows.
        { ids: sorted.map((t) => t.id), from: dateFrom || undefined, to: dateTo || undefined },
        'tickets.xlsx',
      ),
    onError: async (e) => toast.error(await blobErrorMessage(e, 'Export failed')),
  });

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">
            {view === 'tasks' ? taskHeading : (typeFilter.length === 1 ? typeFilter[0] : 'All tickets')}
          </h1>
          <p className="text-sm text-muted-foreground">
            {view === 'tasks'
              ? `${listedTasks.length} ${taskStatus ? 'task(s)' : 'open task(s)'}`
              : `${sorted.length} of ${scoped.length}`}
          </p>
        </div>
        {/* Knowledge Base search — provider staff only (client request). */}
        {isProviderStaff && <KbSuggest className="mt-1 min-w-60 flex-1" />}
        <div className="flex items-center gap-2 max-md:flex-wrap">
          <ScreenHelp />
          {/* Admin only: the template is SSP's Ticket Pending Report (open tickets carried over). */}
          {isAdmin && (
            <ImportExportBar
              noun="tickets"
              templateName="ticket-import-template.xlsx"
              templateUrl="/api/tickets/import-template"
              importUrl="/api/tickets/import"
              onImported={() => qc.invalidateQueries({ queryKey: ['tickets'] })}
            />
          )}
          {view !== 'tasks' && (
            <Button
              variant="outline"
              onClick={() => exportSheet.mutate()}
              disabled={sorted.length === 0 || exportSheet.isPending}
            >
              <Download className="size-4" /> {exportSheet.isPending ? 'Exporting…' : 'Export'}
            </Button>
          )}
          {clientInactive ? (
            // A disabled button swallows hover, so the hint sits on a wrapper.
            <span title={INACTIVE_CLIENT_HINT} className="cursor-not-allowed">
              <Button disabled><Plus className="size-4" /> New request</Button>
            </span>
          ) : (
            <Button asChild>
              <Link to="/tickets/new"><Plus className="size-4" /> New request</Link>
            </Button>
          )}
        </div>
      </div>

      {/* Period — sits above the views, right-aligned, because it scopes their
          counts rather than filtering the list under them. */}
      <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
        {badRange && <span className="text-xs text-destructive">From is after To</span>}
        {/* The Resource planner over every open ticket (client request): full
            screen, customer / module filters, drag a ticket onto a consultant. */}
        {isProviderStaff && (
          <>
            <Button variant="outline" onClick={() => setPlannerOpen(true)}>
              <CalendarRange className="size-4" /> Resource planner
            </Button>
            <ResourcePlannerDialog open={plannerOpen} onOpenChange={setPlannerOpen} ticketPicker
              onChanged={() => qc.invalidateQueries({ queryKey: ['tickets'] })} />
          </>
        )}
        <Select value={month} onValueChange={pickMonth}>
          <SelectTrigger className="w-44">
            <span className="flex items-center gap-2">
              <CalendarDays className="size-4 text-muted-foreground" />
              <SelectValue placeholder="All months" />
            </span>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All months</SelectItem>
            {monthOptions.map((m) => <SelectItem key={m} value={m}>{monthLabel(m)}</SelectItem>)}
            <SelectItem value="custom" disabled>Custom range</SelectItem>
          </SelectContent>
        </Select>
        <div className={cn(
          'flex h-9 items-center gap-2 rounded-md border border-input pl-3 pr-1 shadow-sm',
          badRange && 'border-destructive',
        )}>
          <Input
            type="date"
            value={dateFrom}
            onChange={(e) => setRange(e.target.value, dateTo)}
            className="h-auto w-auto border-0 px-0 shadow-none focus-visible:ring-0"
            aria-label="Created from"
            title="Created from"
          />
          <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" />
          <Input
            type="date"
            value={dateTo}
            onChange={(e) => setRange(dateFrom, e.target.value)}
            className="h-auto w-auto border-0 px-0 shadow-none focus-visible:ring-0"
            aria-label="Created to"
            title="Created to"
          />
          {(dateFrom || dateTo) ? (
            <Button variant="ghost" size="icon" className="size-7" onClick={() => setRange('', '')} aria-label="Clear dates" title="Clear dates">
              <X className="size-3.5" />
            </Button>
          ) : <span className="w-2" />}
        </div>
      </div>

      {/* Views (segmented) */}
      <div className="flex flex-wrap items-center gap-1 border-b pb-3">
        {views.map((v) => (
          <button
            key={v.key}
            type="button"
            onClick={() => { setView(v.key); setTaskStatus(''); }}
            className={cn(
              'flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm transition-colors hover:bg-accent',
              view === v.key ? 'bg-primary/10 font-medium text-primary' : 'text-muted-foreground',
            )}
          >
            {v.label}
            <span className={cn(
              'rounded-full px-1.5 text-xs',
              v.key === 'pending' && v.count > 0
                ? 'bg-amber-200 font-semibold text-amber-900 dark:bg-amber-500/30 dark:text-amber-200'
                : view === v.key ? 'bg-primary/15' : 'bg-muted text-muted-foreground',
            )}>{v.count}</span>
          </button>
        ))}
        {/* Aging report (client request): age = days from creation until now, with
            each bucket's ticket count. Tickets only, like the filters below. */}
        {/* Customer and region sit with the aging filter, right of the tabs (client request). */}
        {view !== 'tasks' && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {!isCustomer && companies.length > 0 && (
              <SearchableSelect
                value={companyFilter}
                onChange={setCompanyFilter}
                options={companies}
                allLabel="All customers"
                className="w-48"
              />
            )}
            {!isCustomer && regions.length > 0 && (
              <MultiFilter
                allLabel="All regions"
                noun="regions"
                selected={regionFilter}
                onChange={setRegionFilter}
                options={regions}
                searchable
                className="w-48"
              />
            )}
            <MultiFilter
              allLabel={`All ages (${beforeAge.length})`}
              noun="ages"
              selected={ageFilter}
              onChange={setAgeFilter}
              options={AGE_BUCKETS.map((b) => ({ value: b.key, label: `${b.label} (${ageCounts[b.key] ?? 0})` }))}
              icon={<Hourglass className="size-4 shrink-0 text-muted-foreground" />}
              title="Aging report — days since the ticket was raised"
              className="w-48"
            />
          </div>
        )}
      </div>

      {/* Filters + sort (tickets only) — equal widths, wrapping rather than
          scrolling when the screen is too narrow for one row. */}
      <div className={cn('mb-5 flex flex-wrap items-center gap-2 py-3', view === 'tasks' && 'hidden')}>
        <MultiFilter
          allLabel="All priorities"
          noun="priorities"
          selected={priorityFilter}
          onChange={setPriorityFilter}
          options={[
            { value: 'critical', label: 'Critical' },
            { value: 'high', label: 'High' },
            { value: 'medium', label: 'Medium' },
            { value: 'low', label: 'Low' },
          ]}
          className="min-w-36 flex-1"
        />
        <Select value={categoryFilter} onValueChange={setCategoryFilter}>
          <SelectTrigger className="min-w-36 flex-1"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All categories</SelectItem>
            {categories.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
          </SelectContent>
        </Select>
        <MultiFilter
          allLabel="All statuses"
          noun="statuses"
          selected={statusFilter}
          onChange={setStatusFilter}
          options={statuses.map((st) => ({ value: st, label: st }))}
          display={statusGroup === OPEN_STATUSES ? 'All open' : statusGroup === SETTLED_STATUSES ? 'All resolved / closed' : undefined}
          className="min-w-36 flex-1"
        />
        {showEmployeeFilter && (
          <MultiFilter
            allLabel="All employees"
            noun="employees"
            selected={employeeFilter}
            onChange={setEmployeeFilter}
            options={employees}
            searchable
            className="min-w-36 flex-1"
          />
        )}
        <MultiFilter
          allLabel="All templates"
          noun="templates"
          selected={typeFilter}
          onChange={setTypeFilter}
          options={templates.map((t) => ({ value: t.name, label: t.name }))}
          className="min-w-36 flex-1"
        />
        <div className="min-w-44 flex-1">
          <Select value={sort} onValueChange={(v) => setSort(v as SortKey)}>
            <SelectTrigger className="w-full">
              <span className="flex min-w-0 items-center gap-2 truncate whitespace-nowrap">
                <ArrowUpDown className="size-4 text-muted-foreground" />
                <SelectValue />
              </span>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="newest">Newest first</SelectItem>
              <SelectItem value="oldest">Oldest first</SelectItem>
              <SelectItem value="priority">Priority</SelectItem>
              <SelectItem value="due">Due date</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {view === 'tasks' ? (
        <div className="divide-y border-y">
          {listedTasks.length === 0 && (
            <p className="p-6 text-center text-muted-foreground">
              {taskStatus ? `No ${taskHeading.toLowerCase()} in this period.` : 'No open tasks assigned to you.'}
            </p>
          )}
          {listedTasks.map((task) => {
            const priority = getPriorityMeta(task.ticket.priority);
            const due = task.dueDate ? fmtDateTime(task.dueDate) : '—';
            return (
              <div
                key={task.id}
                onClick={() => navigate(`/tickets/${task.ticket.id}`)}
                className="flex cursor-pointer items-stretch gap-3 px-1 py-3 transition-colors hover:bg-accent/40"
              >
                <div className={`w-1 shrink-0 rounded-full ${priority.barClass}`} />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-foreground">{task.title}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span className="text-primary hover:underline">
                      <span className="text-muted-foreground">#{task.ticket.ticketNumber}</span> {task.ticket.subject}
                    </span>
                    <span className="text-border">|</span>
                    <span>Due : <span className="text-foreground">{due}</span></span>
                    <span className="text-border">|</span>
                    <span>Status : <span className="text-foreground">{taskStatusLabel(task.status)}</span></span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : isLoading ? (
        <p className="text-muted-foreground">Loading...</p>
      ) : (
        <div className="divide-y border-y">
            {sorted.length === 0 && <p className="p-6 text-center text-muted-foreground">No tickets match this view.</p>}
            {sorted.map((t) => {
              const priority = getPriorityMeta(t.priority);
              const sla = getSlaMeta(t);
              const due = t.dueDate ? fmtDateTime(t.dueDate) : '—';
              const sep = <span className="text-border">|</span>;
              return (
                <div
                  key={t.id}
                  onClick={() => navigate(`/tickets/${t.id}`)}
                  className="flex cursor-pointer items-stretch gap-3 px-1 py-3 transition-colors hover:bg-accent/40"
                >
                  <div className={`w-1 shrink-0 rounded-full ${priority.barClass}`} />
                  <div className="min-w-0 flex-1">
                    {/* Title + hover preview */}
                    <div className="group/tt relative inline-block max-w-full align-top">
                      {/* The description heads the row beside the number (client
                          request), on one line; the subject only when there is none. */}
                      <span className="line-clamp-1 text-sm font-medium text-primary hover:underline">
                        <span className="text-muted-foreground">#{t.ticketNumber}</span>{' '}
                        {(t.description ?? '').replace(/\s+/g, ' ').trim() || t.subject}
                      </span>
                      {[getApprovalMeta(t.approvalStatus), getReopenMeta(t.reopenRequestStatus), getModuleChangeMeta(t.moduleChangePending)].map((m) => m && (
                        <span key={m.label} className={`ml-2 rounded-full border px-2 py-0.5 text-[11px] font-medium ${m.className}`}>
                          {m.label}
                        </span>
                      ))}
                      <div className="pointer-events-none absolute top-full left-0 z-20 mt-1 hidden w-[26rem] max-w-[88vw] rounded-lg border bg-card p-3 text-left shadow-lg group-hover/tt:block">
                        <dl className="space-y-1.5 text-xs">
                          <div className="flex gap-2"><dt className="w-24 shrink-0 font-medium text-muted-foreground">Request ID</dt><dd className="text-foreground">#{t.ticketNumber}</dd></div>
                          <div className="flex gap-2"><dt className="w-24 shrink-0 font-medium text-muted-foreground">Category</dt><dd className="text-foreground">{t.ticketCategory || '—'}</dd></div>
                          <div className="flex gap-2"><dt className="w-24 shrink-0 font-medium text-muted-foreground">Subject</dt><dd className="text-foreground">{t.subject}</dd></div>
                          <div className="flex gap-2"><dt className="w-24 shrink-0 font-medium text-muted-foreground">Description</dt><dd className="line-clamp-5 whitespace-pre-wrap text-muted-foreground">{t.description || '—'}</dd></div>
                        </dl>
                      </div>
                    </div>

                    {/* Meta line 1 */}
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <span>DueBy Date : <span className="text-foreground">{due}</span></span>
                      {sep}
                      <span>Requester : <span className="text-foreground">{t.requestorName || '—'}</span></span>
                      {sep}
                      <InlineEdit
                        isAdmin={isAdmin}
                        label="Status"
                        value={t.ticketStatus}
                        display={<span className="text-foreground">{t.ticketStatus}</span>}
                        // A client's ticket closes on their acknowledgement, not from here.
                        options={statusOpts.filter((o) => o.isActive !== false).map((o) => ({
                          value: o.value,
                          node: o.label,
                          disabled: !!t.customerCompany && (o.label ?? o.value).trim().toLowerCase() === 'closed',
                        }))}
                        onChange={(v) => updateMutation.mutate({ id: t.id, data: { ticketStatus: v } })}
                      />
                      {/* Priority is dropped from the overdue listing — that queue is driven by the due date. */}
                      {view !== 'overdue' && (
                        <>
                        {sep}
                        <InlineEdit
                          isAdmin={isAdmin}
                          label="Priority"
                          value={t.priority ?? ''}
                          display={<span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${priority.badgeClass}`}>{priority.label}</span>}
                          options={priorityOpts.filter((o) => o.isActive !== false).map((o) => ({
                            value: o.value,
                            node: <span className="inline-flex items-center gap-2"><span className={`inline-block size-2.5 rounded-sm ${getPriorityMeta(o.value).barClass}`} />{o.label}</span>,
                          }))}
                          onChange={(v) => updateMutation.mutate({ id: t.id, data: { priority: v } })}
                        />
                        </>
                      )}
                    </div>

                    {/* Meta line 2 */}
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      {/* No customer on it = an internal ticket: "Internal Ticket / <provider>". */}
                      <><span>Customer : <span className="text-foreground">{ticketSourceLabel(t.customerCompany?.name, providerName)}</span></span>{sep}</>
                      {t.department && (<><span>Department : <span className="text-foreground">{t.department}</span></span>{sep}</>)}
                      {t.ticketCategory && (<><span>Category : <span className="text-foreground">{t.ticketCategory}</span></span>{sep}</>)}
                      <AssignedTo
                        ticket={t}
                        // The client product's project manager assigns its tickets too.
                        isAdmin={isAdmin || !!t.managedByMe || !!t.teamManaged || !!t.headedByMe}
                        noUnassign={!isAdmin && !t.managedByMe && !t.teamManaged && !!t.headedByMe}
                        onAssign={(userIds) => assignMutation.mutate({ id: t.id, userIds })}
                      />
                      {sep}
                      <span className="inline-flex items-center gap-1.5">
                        SLA :
                        {t.approvalStatus === 'PENDING' || t.approvalStatus === 'PENDING_CUSTOMER' ? (
                          // A held ticket's clock hasn't started — it starts on approval.
                          <span className="text-foreground">starts on approval</span>
                        ) : (
                          <span
                            title={sla.title}
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${sla.className}`}
                          >
                            {sla.label}
                          </span>
                        )}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
    </div>
  );
}

function InlineEdit({
  isAdmin,
  label,
  value,
  display,
  options,
  onChange,
}: {
  isAdmin: boolean;
  label: string;
  value: string;
  display: ReactNode;
  options: { value: string; node: ReactNode; disabled?: boolean }[];
  onChange: (value: string) => void;
}) {
  if (!isAdmin) {
    return <span className="inline-flex items-center gap-1.5">{label} : {display}</span>;
  }
  return (
    <span className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      {label} :
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded underline-offset-2 outline-none hover:underline focus-visible:underline"
          >
            {display}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-72 w-52 overflow-y-auto">
          <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
            {options.map((o) => (
              <DropdownMenuRadioItem key={o.value} value={o.value} disabled={o.disabled}>{o.node}</DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

function AssignedTo({
  ticket,
  isAdmin,
  noUnassign = false,
  onAssign,
}: {
  ticket: TicketSummary;
  isAdmin: boolean;
  /** The functional head's menu: their consultants only, no "Unassigned". */
  noUnassign?: boolean;
  onAssign: (userIds: string[]) => void;
}) {
  const assignedIds = ticket.technicians.map((x) => x.user.id);
  const label = ticket.technicians.map((x) => agentName(x.user)).join(', ') || 'Unassigned';
  // Type to narrow the list (name or employee id); cleared each time it opens.
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  // Only this ticket's people, in priority order — the client's consultants for
  // the product, its default consultants, then the project manager (client
  // request). Same list as the ticket screen, and the server refuses anyone
  // else. Fetched when the menu opens, not for every row on the page.
  const { data: assignable, isLoading } = useQuery<UserOption[]>({
    queryKey: ['ticket-assignable', ticket.id],
    queryFn: async () => (await api.get(`/api/tickets/${ticket.id}/assignable-agents`)).data,
    enabled: isAdmin && open,
  });
  const agents = assignable ?? [];
  const q = query.trim().toLowerCase();
  const shown = q ? agents.filter((u) => staffLabel(u).toLowerCase().includes(q)) : agents;

  // Agents just see the assignee text — and so does everyone on a Closed
  // ticket, whose agent changes again only once it is reopened (client request).
  if (!isAdmin || (ticket.ticketStatus ?? '').toLowerCase() === 'closed') {
    return <span>Assigned To : <span className="text-foreground">{label}</span></span>;
  }

  // A ticket carries at most one agent, so picking a name *replaces* whoever held
  // it — this used to append, which sent two ids and bounced off the backend's
  // "only one agent" rule whenever the ticket was already assigned.
  const UNASSIGNED = '__none__';

  return (
    // Stop row navigation when interacting with the assignee control.
    <span className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      Assigned To :
      <DropdownMenu onOpenChange={(o) => { setOpen(o); if (o) setQuery(''); }}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="rounded text-foreground underline-offset-2 outline-none hover:underline focus-visible:underline"
          >
            {label}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-64">
          <DropdownMenuLabel>Assign to</DropdownMenuLabel>
          {/* Search box (client request). Keys stay in the box — the menu's own
              typeahead would otherwise swallow them to jump between items. */}
          <div className="px-1 pb-1">
            <Input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder="Search name or ID…"
              className="h-8"
            />
          </div>
          <DropdownMenuSeparator />
          {isLoading && (
            <div className="px-2 py-1.5 text-sm text-muted-foreground">Loading agents…</div>
          )}
          {!isLoading && agents.length === 0 && (
            <div className="px-2 py-1.5 text-sm text-muted-foreground">No agents set up for this ticket's product/module.</div>
          )}
          {agents.length > 0 && q && shown.length === 0 && (
            <div className="px-2 py-1.5 text-sm text-muted-foreground">No agent matches that.</div>
          )}
          {/* At most 5 rows show (2rem each), then it scrolls (client request). */}
          <div className="max-h-40 overflow-y-auto">
          <DropdownMenuRadioGroup
            value={assignedIds[0] ?? UNASSIGNED}
            onValueChange={(v) => {
              const next = v === UNASSIGNED ? [] : [v];
              // Re-picking the current agent is a no-op, not a reassignment —
              // sending it would fire a round of "reassigned" mail for nothing.
              if (next[0] === assignedIds[0]) return;
              onAssign(next);
            }}
          >
            {!q && !noUnassign && <DropdownMenuRadioItem value={UNASSIGNED}>Unassigned</DropdownMenuRadioItem>}
            {shown.map((u) => (
              <DropdownMenuRadioItem key={u.id} value={u.id}>
                {staffLabel(u)}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          </div>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

// A select with a type-to-search box. Used for the customer filter (can be many companies).
/**
 * A filter dropdown with a checkbox per option, so several can be picked at once
 * (client request). Nothing ticked = all. The menu stays open while ticking.
 */
function MultiFilter({
  allLabel, noun, options, selected, onChange, display, icon, title, className, searchable = false,
}: {
  allLabel: string;
  noun: string;
  options: { value: string; label: string }[];
  selected: string[];
  onChange: (value: string[]) => void;
  /** Overrides the trigger's text (a dashboard link's status group). */
  display?: string;
  /** Shown before the trigger's text. */
  icon?: ReactNode;
  title?: string;
  className?: string;
  /** A type-to-search box above the options, which then scroll after six rows
   *  (long lists such as employees and regions). */
  searchable?: boolean;
}) {
  const [query, setQuery] = useState('');
  const shown = searchable && query.trim()
    ? options.filter((o) => o.label.toLowerCase().includes(query.trim().toLowerCase()))
    : options;
  const label = display ?? (
    selected.length === 0 ? allLabel
      : selected.length === 1 ? (options.find((o) => o.value === selected[0])?.label ?? selected[0])
        : `${selected.length} ${noun}`
  );
  const toggle = (v: string) => onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);
  const keepOpen = (e: Event) => e.preventDefault();
  return (
    <DropdownMenu onOpenChange={(open) => { if (!open) setQuery(''); }}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title={selected.length > 1 ? selected.map((v) => options.find((o) => o.value === v)?.label ?? v).join(', ') : title}
          className={cn(
            'flex h-9 items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 text-sm shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
            className,
          )}
        >
          <span className="flex min-w-0 items-center gap-2">
            {icon}
            <span className="truncate">{label}</span>
          </span>
          <ChevronDown className="size-4 shrink-0 opacity-50" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-80 min-w-(--radix-dropdown-menu-trigger-width) overflow-y-auto">
        {searchable && (
          <div className="sticky top-0 z-10 bg-popover p-1">
            {/* Keys stay in the box — the menu's own typeahead would take them. */}
            <Input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.stopPropagation()}
              placeholder={`Search ${noun}…`}
              className="h-8"
            />
          </div>
        )}
        <DropdownMenuCheckboxItem boxed checked={selected.length === 0 && !display} onSelect={keepOpen} onCheckedChange={() => onChange([])}>
          {allLabel}
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <div className={cn(searchable && 'max-h-48 overflow-y-auto')}>
          {shown.map((o) => (
            <DropdownMenuCheckboxItem key={o.value} boxed checked={selected.includes(o.value)} onSelect={keepOpen} onCheckedChange={() => toggle(o.value)}>
              {o.label}
            </DropdownMenuCheckboxItem>
          ))}
        </div>
        {searchable && shown.length === 0 && (
          <p className="px-2 py-1.5 text-sm text-muted-foreground">No {noun} match</p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function SearchableSelect({
  value, onChange, options, allLabel, className,
}: {
  value: string;
  onChange: (value: string) => void;
  options: { id: string; name: string }[];
  allLabel: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const selected = options.find((o) => o.id === value);
  const filtered = query
    ? options.filter((o) => o.name.toLowerCase().includes(query.toLowerCase()))
    : options;

  const pick = (v: string) => { onChange(v); setOpen(false); setQuery(''); };

  return (
    <div ref={ref} className={cn('relative', className)}>
      {/* The field itself is typeable — type to filter, click an option to pick. */}
      <div className="flex h-9 items-center gap-1 rounded-md border bg-background px-3 text-sm focus-within:ring-2 focus-within:ring-ring">
        <input
          value={open ? query : (value === 'all' ? '' : selected?.name ?? '')}
          placeholder={allLabel}
          onFocus={() => { setOpen(true); setQuery(''); }}
          onChange={(e) => { setOpen(true); setQuery(e.target.value); }}
          className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
        />
        <ChevronDown className="size-4 shrink-0 opacity-50" />
      </div>
      {open && (
        <div className="absolute left-0 z-50 mt-1 max-h-60 w-56 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
          <button
            type="button"
            onClick={() => pick('all')}
            className="block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-accent"
          >
            {allLabel}
          </button>
          {filtered.map((o) => (
            <button
              key={o.id}
              type="button"
              onClick={() => pick(o.id)}
              className={cn('block w-full truncate rounded px-2 py-1.5 text-left text-sm hover:bg-accent', o.id === value && 'bg-accent')}
            >
              {o.name}
            </button>
          ))}
          {filtered.length === 0 && (
            <div className="px-2 py-1.5 text-sm text-muted-foreground">No matches</div>
          )}
        </div>
      )}
    </div>
  );
}
