import { Fragment, useContext, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Activity, ArrowLeft, BarChart3, Building2, ChevronRight, Clock, Download, Gauge, Hash, Ticket, User, Users, type LucideIcon } from 'lucide-react';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { useDateFormat } from '@/lib/dateFormat';
import { downloadFile } from '@/lib/download';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Combobox } from '@/components/ui/combobox';
import { WorkTabsContext, useTabTitle } from '@/components/workTabsContext';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import UtilizationCharts from './UtilizationCharts';
import { bandOf, dayKey, h1, monthRange, offDayText, CR_COLOR, TICKET_COLOR, UTIL_KINDS, type UtilKind, type UtilReport } from './utilizationMeta';

type Mode = 'day' | 'month' | 'range';
const selectCls = 'h-9 rounded-md border border-input bg-background px-2 text-sm';

/**
 * Resource Utilization (client request): booked hours on tickets and on change
 * requests against available hours, per person. Admins see everyone, grouped by
 * department or manager; anyone else sees themselves and their immediate
 * reportees (a reportee who manages a team also shows the team's roll-up).
 * Filtering, paging and the export all run on the server.
 */
export default function ResourceUtilizationPage() {
  const { user } = useAuth();
  const isAdmin = !!user?.roles?.includes('Admin');
  const { fmtDate } = useDateFormat();
  const navigate = useNavigate();
  const { openTab } = useContext(WorkTabsContext);

  // A department's or a manager's own page (client request), opened from a group row:
  // that group fixed, everything else carried over from the page it was opened on.
  const [params] = useSearchParams();
  const groupPage = useLocation().pathname.replace(/\/+$/, '').endsWith('/resource-utilization/group');
  const fixedBy = groupPage ? params.get('by') : null; // 'department' | 'manager'
  const fixedLabel = groupPage ? params.get('label') ?? '' : '';
  useTabTitle(groupPage && fixedLabel ? `Utilization · ${fixedLabel}` : null);
  const carried = (k: string) => (groupPage ? params.get(k) ?? '' : '');

  const today = dayKey(new Date());
  const [mode, setMode] = useState<Mode>(() => (['day', 'month', 'range'].includes(carried('mode')) ? carried('mode') as Mode : 'month'));
  const [day, setDay] = useState(() => carried('day') || today);
  const [month, setMonth] = useState(() => carried('month') || today.slice(0, 7));
  const [rangeFrom, setRangeFrom] = useState(() => carried('from') || `${today.slice(0, 8)}01`);
  const [rangeTo, setRangeTo] = useState(() => carried('to') || today);
  const [department, setDepartment] = useState(() => carried('department'));
  const [managerId, setManagerId] = useState(() => carried('managerId'));
  const [q, setQ] = useState(() => carried('q'));
  const [groupBy, setGroupBy] = useState(''); // No grouping by default, for everyone (client request)
  const [sort, setSort] = useState(() => carried('sort') || 'utilization');
  const [pageSize, setPageSize] = useState(25);
  // Charts start hidden; "Show charts" opens them (client request).
  const [showCharts, setShowCharts] = useState(false);
  // Tickets / Change requests / All (client request) — Tickets by default; the whole report follows it.
  const [kind, setKind] = useState<UtilKind>(() => (['ticket', 'cr', 'all'].includes(carried('kind')) ? carried('kind') as UtilKind : 'ticket'));
  const showTicket = kind !== 'cr';
  const showCr = kind !== 'ticket';

  const period = useMemo(
    () => (mode === 'day' ? { from: day, to: day } : mode === 'month' ? monthRange(month || today.slice(0, 7)) : { from: rangeFrom, to: rangeTo }),
    [mode, day, month, rangeFrom, rangeTo, today],
  );
  const valid = !!period.from && !!period.to && period.from <= period.to;
  const filters = useMemo(() => ({
    ...period, ...(department ? { department } : {}), ...(managerId ? { managerId } : {}), ...(q.trim() ? { q: q.trim() } : {}),
    ...(groupBy ? { groupBy } : {}), sort, kind,
  }), [period, department, managerId, q, groupBy, sort, kind]);

  // The page belongs to the filters it was picked under: change any and it is page 1 again.
  const pageKey = JSON.stringify([filters, pageSize]);
  const [pageAt, setPageAt] = useState({ key: '', page: 1 });
  const page = pageAt.key === pageKey ? pageAt.page : 1;

  const { data, isLoading, isError } = useQuery<UtilReport>({
    queryKey: ['utilization', filters, page, pageSize],
    queryFn: async () => (await api.get('/api/utilization', { params: { ...filters, page, pageSize } })).data,
    enabled: valid,
    placeholderData: (prev) => prev,
  });

  const exportSheet = async () => {
    try {
      await downloadFile(`/api/utilization/export?${new URLSearchParams(filters as Record<string, string>).toString()}`, 'resource-utilization.xlsx');
    } catch { toast.error('Could not export'); }
  };

  // On a group's page its own department / manager stays put; Clear drops the rest.
  const clear = () => {
    if (fixedBy !== 'department') setDepartment('');
    if (fixedBy !== 'manager') setManagerId('');
    setQ('');
  };
  const hasFilters = !!((fixedBy !== 'department' && department) || (fixedBy !== 'manager' && managerId) || q);

  /** Open one group's page in its own tab, carrying this page's choices. */
  const openGroup = (g: { key: string; label: string }) => {
    if (!data?.groupBy) return;
    const by = data.groupBy;
    const p = new URLSearchParams({ by, label: g.label, mode, day, month, from: rangeFrom, to: rangeTo, kind, sort });
    if (q.trim()) p.set('q', q.trim());
    // The group's own key, plus whatever the other filter already narrowed to.
    if (by === 'department') { p.set('department', g.key); if (managerId) p.set('managerId', managerId); }
    else { p.set('managerId', g.key); if (department) p.set('department', department); }
    const to = `/resource-utilization/group?${p.toString()}`;
    if (openTab) openTab(to, { exact: true }); else navigate(to);
  };
  /** Open one employee's work (every ticket and change request behind their row) in its own tab. */
  const openEmployee = (r: { userId: string; name: string }) => {
    const p = new URLSearchParams({ user: r.userId, name: r.name, mode, day, month, from: rangeFrom, to: rangeTo, kind });
    const to = `/resource-utilization/employee?${p.toString()}`;
    if (openTab) openTab(to, { exact: true }); else navigate(to);
  };
  const rows = data?.items ?? [];
  const showTeam = rows.some((r) => r.teamPeople > 0);
  const cols = 7 + (showTicket ? 1 : 0) + (showCr ? 1 : 0) + (showTeam ? 1 : 0);

  return (
    <div className="w-full space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          {groupPage && (
            <Link to="/resource-utilization" className="mb-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
              <ArrowLeft className="size-3.5" /> Resource Utilization
            </Link>
          )}
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <Gauge className="size-6 text-muted-foreground" />
            {groupPage ? <>{fixedBy === 'manager' ? 'Manager' : 'Department'}: {fixedLabel}</> : 'Resource Utilization'}
          </h1>
          <p className="text-sm text-muted-foreground">
            Hours booked on {kind === 'ticket' ? 'tickets' : kind === 'cr' ? 'change requests' : 'tickets and change requests'} against available hours
            {data && <> ({data.workingDays} working days{data.countedTo < data.to && data.countedTo >= data.from && <> up to {fmtDate(new Date(`${data.countedTo}T00:00:00`))}</>} × {data.hoursPerDay} h, less approved leave) · {fmtDate(new Date(`${data.from}T00:00:00`))}{data.to !== data.from && <> – {fmtDate(new Date(`${data.to}T00:00:00`))}</>}</>}.
            {!isAdmin && ' You see yourself and the people who report to you.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={() => setShowCharts((s) => !s)}><BarChart3 className="size-4" /> {showCharts ? 'Hide charts' : 'Show charts'}</Button>
          <Button variant="outline" disabled={!valid} onClick={() => void exportSheet()}><Download className="size-4" /> Export</Button>
          <div className="flex overflow-hidden rounded-md border" role="radiogroup" aria-label="Work counted">
            {UTIL_KINDS.map((k) => (
              <button key={k.value} type="button" role="radio" aria-checked={kind === k.value} onClick={() => setKind(k.value)}
                className={`px-3 py-1.5 text-sm ${kind === k.value ? 'bg-primary text-primary-foreground' : 'bg-background hover:bg-muted'}`}>
                {k.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Period + filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex overflow-hidden rounded-md border">
          {(['day', 'month', 'range'] as Mode[]).map((m) => (
            <button key={m} type="button" onClick={() => setMode(m)}
              className={`px-3 py-1.5 text-sm ${mode === m ? 'bg-primary text-primary-foreground' : 'bg-background hover:bg-muted'}`}>
              {m === 'day' ? 'Date' : m === 'month' ? 'Month' : 'Date range'}
            </button>
          ))}
        </div>
        {mode === 'day' && <Input type="date" value={day} onChange={(e) => setDay(e.target.value)} className="w-40" />}
        {mode === 'month' && <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-40" />}
        {mode === 'range' && (
          <div className="flex items-center gap-1 text-sm">
            <Input type="date" value={rangeFrom} max={rangeTo || undefined} onChange={(e) => setRangeFrom(e.target.value)} className="w-40" />
            <span className="text-muted-foreground">to</span>
            <Input type="date" value={rangeTo} min={rangeFrom || undefined} onChange={(e) => setRangeTo(e.target.value)} className="w-40" />
          </div>
        )}
        {fixedBy !== 'department' && (
          <select value={department} onChange={(e) => setDepartment(e.target.value)} className={selectCls} title="Department">
            <option value="">All departments</option>
            {(data?.departments ?? []).map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        )}
        {fixedBy !== 'manager' && (data?.managers.length ?? 0) > 0 && (isAdmin || (data?.managers.length ?? 0) > 1) && (
          <Combobox value={managerId} options={[{ value: '', label: 'All managers' }, ...(data?.managers ?? []).map((m) => ({ value: m.id, label: m.name }))]}
            onChange={(v) => setManagerId(v)} placeholder="All managers" maxRows={6} className="w-48" />
        )}
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search employee" className="w-full max-w-[12rem]" />
        {!groupPage && (
          <select value={groupBy} onChange={(e) => setGroupBy(e.target.value)} className={selectCls} title="Group by">
            <option value="">No grouping</option><option value="department">Group by department</option><option value="manager">Group by manager</option>
          </select>
        )}
        <select value={sort} onChange={(e) => setSort(e.target.value)} className={selectCls} title="Sort">
          <option value="utilization">Highest utilization</option><option value="booked">Most hours booked</option>
          <option value="available">Most hours available</option><option value="name">Name</option>
        </select>
        {hasFilters && <Button variant="ghost" size="sm" onClick={clear}>Clear filters</Button>}
      </div>
      {!valid && <p className="text-sm text-red-600">Pick a valid period — the end cannot be before the start.</p>}
      {isError && <p className="text-sm text-red-600">Could not load the report.</p>}

      {data && (
        <>
          <div className={`grid gap-3 sm:grid-cols-2 ${kind === 'all' ? 'lg:grid-cols-5' : 'lg:grid-cols-4'}`}>
            <Kpi icon={Users} label="People" value={String(data.summary.people)} />
            <Kpi icon={Clock} label="Hours booked" value={`${h1(data.summary.booked)} h`} sub={`of ${h1(data.summary.available)} h available`} />
            {offDayText(data.summary.booked, data.summary.available) != null
              ? <Kpi icon={Gauge} label="Utilization" value="—" sub={data.summary.booked > 0 ? `${h1(data.summary.booked)} h on a day off` : 'No working hours in this period'} />
              : <Kpi icon={Gauge} label="Utilization" value={`${h1(data.summary.utilization)}%`} tone={bandOf(data.summary.utilization).text} sub={bandOf(data.summary.utilization).label} />}
            {showTicket && <Kpi icon={Ticket} label="Ticket hours" value={`${h1(data.summary.ticketHours)} h`} color={TICKET_COLOR} sub={`${data.summary.tickets} tickets worked`} />}
            {showCr && <Kpi icon={Activity} label="Change request hours" value={`${h1(data.summary.crHours)} h`} color={CR_COLOR} sub="tasks and UAT defects" />}
          </div>

          {showCharts && <UtilizationCharts report={data} kind={kind} />}

          {data.groups.length > 0 && (
            <div className="overflow-hidden rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow className="bg-muted/50 hover:bg-muted/50">
                    <TableHead className="border-r"><HeadLabel icon={Building2}>{data.groupBy === 'manager' ? 'Manager' : 'Department'}</HeadLabel></TableHead>
                    <TableHead className="border-r"><HeadLabel icon={Users}>People</HeadLabel></TableHead>
                    {showTicket && <TableHead className="border-r"><HeadLabel icon={Ticket}>Ticket h</HeadLabel></TableHead>}
                    {showCr && <TableHead className="border-r"><HeadLabel icon={Activity}>CR h</HeadLabel></TableHead>}
                    <TableHead className="border-r"><HeadLabel icon={Clock}>Booked</HeadLabel></TableHead>
                    <TableHead className="border-r"><HeadLabel icon={Clock}>Available</HeadLabel></TableHead>
                    <TableHead className="w-48"><HeadLabel icon={Gauge}>Utilization</HeadLabel></TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {data.groups.map((g) => (
                    <TableRow key={g.label} className="cursor-pointer" title={`Open ${g.label}`} onClick={() => openGroup(g)}>
                      <TableCell className="border-r font-medium">
                        <span className="flex items-center justify-between gap-2">{g.label}<ChevronRight className="size-4 shrink-0 text-muted-foreground" /></span>
                      </TableCell>
                      <TableCell className="border-r">{g.people}</TableCell>
                      {showTicket && <TableCell className="border-r">{h1(g.ticketHours)}</TableCell>}
                      {showCr && <TableCell className="border-r">{h1(g.crHours)}</TableCell>}
                      <TableCell className="border-r">{h1(g.booked)}</TableCell>
                      <TableCell className="border-r">{h1(g.available)}</TableCell>
                      <TableCell><UtilBar pct={g.utilization} booked={g.booked} available={g.available} /></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          <div className="overflow-hidden rounded-lg border">
            <Table className="table-fixed">
              <TableHeader>
                <TableRow className="bg-muted/50 hover:bg-muted/50">
                  <TableHead className="w-[17%] border-r"><HeadLabel icon={User}>Employee</HeadLabel></TableHead>
                  <TableHead className="w-[12%] border-r"><HeadLabel icon={Building2}>Department</HeadLabel></TableHead>
                  <TableHead className="w-[12%] border-r"><HeadLabel icon={User}>Manager</HeadLabel></TableHead>
                  {showTicket && <TableHead className="w-[7%] border-r"><HeadLabel icon={Ticket}>Ticket h</HeadLabel></TableHead>}
                  {showCr && <TableHead className="w-[7%] border-r"><HeadLabel icon={Activity}>CR h</HeadLabel></TableHead>}
                  <TableHead className="w-[7%] border-r"><HeadLabel icon={Clock}>Booked</HeadLabel></TableHead>
                  <TableHead className="w-[8%] border-r"><HeadLabel icon={Clock}>Available</HeadLabel></TableHead>
                  <TableHead className="border-r"><HeadLabel icon={Gauge}>Utilization</HeadLabel></TableHead>
                  <TableHead className={`w-[8%] ${showTeam ? 'border-r' : ''}`}><HeadLabel icon={Hash}>{kind === 'ticket' ? 'Tickets' : kind === 'cr' ? 'CR tasks' : 'Tickets / CR'}</HeadLabel></TableHead>
                  {showTeam && <TableHead className="w-[9%]"><HeadLabel icon={Users}>Team</HeadLabel></TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableRow className="hover:bg-transparent"><TableCell colSpan={cols} className="text-center text-muted-foreground">Loading…</TableCell></TableRow>
                ) : rows.length === 0 ? (
                  <TableRow className="hover:bg-transparent"><TableCell colSpan={cols} className="text-center text-muted-foreground">No people for these filters.</TableCell></TableRow>
                ) : rows.map((r, i) => (
                  <Fragment key={r.userId}>
                    {r.group && (i === 0 || rows[i - 1].group !== r.group) && (
                      <TableRow className="bg-muted/30 hover:bg-muted/30">
                        <TableCell colSpan={cols} className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{r.group}</TableCell>
                      </TableRow>
                    )}
                    <TableRow className="cursor-pointer" onClick={() => openEmployee(r)}>
                      <TableCell className="overflow-hidden border-r" title={`Open ${r.name}'s work`}>
                        <div className="truncate font-medium">{r.name}</div>
                        {r.employeeId && <div className="truncate text-xs text-muted-foreground">{r.employeeId}</div>}
                      </TableCell>
                      <TableCell className="border-r"><span className="block truncate" title={r.department}>{r.department}</span></TableCell>
                      <TableCell className="border-r"><span className="block truncate" title={r.managerName}>{r.managerName || '—'}</span></TableCell>
                      {showTicket && <TableCell className="border-r">{h1(r.ticketHours)}</TableCell>}
                      {showCr && <TableCell className="border-r">{h1(r.crHours)}</TableCell>}
                      <TableCell className="border-r font-medium">{h1(r.booked)}</TableCell>
                      <TableCell className="border-r" title={r.leaveDays ? `${r.leaveDays} leave day(s) deducted` : undefined}>{h1(r.available)}</TableCell>
                      <TableCell className="border-r"><UtilBar pct={r.utilization} booked={r.booked} available={r.available} /></TableCell>
                      <TableCell className={`whitespace-nowrap ${showTeam ? 'border-r' : ''}`}>{kind === 'ticket' ? r.tickets : kind === 'cr' ? r.crTasks : `${r.tickets} / ${r.crTasks}`}</TableCell>
                      {showTeam && (
                        <TableCell title={r.teamPeople ? `${r.teamPeople} people in ${r.name}'s team, ${h1(r.teamBooked)} of ${h1(r.teamAvailable)} h` : undefined}>
                          {r.teamUtilization != null
                            ? <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${bandOf(r.teamUtilization).pill}`}>{h1(r.teamUtilization)}%</span>
                            : <span className="text-muted-foreground">—</span>}
                        </TableCell>
                      )}
                    </TableRow>
                  </Fragment>
                ))}
              </TableBody>
            </Table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground">
              {data.total > 0 ? `${(data.page - 1) * data.pageSize + 1}–${Math.min(data.total, data.page * data.pageSize)} of ${data.total}` : '0 people'}
            </span>
            <div className="flex items-center gap-2">
              <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))} className={selectCls} title="Rows per page">
                {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n} / page</option>)}
              </select>
              <Button variant="outline" size="sm" disabled={data.page <= 1} onClick={() => setPageAt({ key: pageKey, page: data.page - 1 })}>Previous</Button>
              <span className="text-muted-foreground">Page {data.page} of {data.pages}</span>
              <Button variant="outline" size="sm" disabled={data.page >= data.pages} onClick={() => setPageAt({ key: pageKey, page: data.page + 1 })}>Next</Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function UtilBar({ pct, booked, available }: { pct: number; booked: number; available: number }) {
  const b = bandOf(pct);
  const off = offDayText(booked, available);
  if (off != null) {
    return <span className={`text-xs font-semibold ${booked > 0 ? 'text-red-700' : 'text-muted-foreground'}`} title={booked > 0 ? 'Hours booked when there were no working hours (a day off or full leave)' : 'No working hours in this period'}>{off}</span>;
  }
  return (
    <div className="flex items-center gap-2" title={b.label}>
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted"><div className={`h-full ${b.bar}`} style={{ width: `${Math.min(100, pct)}%` }} /></div>
      <span className={`w-12 shrink-0 text-right text-xs font-semibold ${b.text}`}>{h1(pct)}%</span>
    </div>
  );
}

function Kpi({ icon: Icon, label, value, sub, tone, color }: { icon: LucideIcon; label: string; value: string; sub?: string; tone?: string; color?: string }) {
  return (
    <div className="rounded-lg border bg-card p-4" style={color ? { borderTop: `3px solid ${color}` } : undefined}>
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Icon className="size-3.5" /> {label}</div>
      <div className={`mt-1 text-2xl font-bold ${tone ?? ''}`}>{value}</div>
      {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

/** Full column names, shown on hover — a narrow column truncates its heading. */
const HEAD_HINTS: Record<string, string> = {
  'Ticket h': 'Ticket hours',
  'CR h': 'Change request hours',
  Booked: 'Booked hours',
  Available: 'Available hours',
  'Tickets / CR': 'Tickets / CR tasks worked',
  Tickets: 'Tickets worked',
  'CR tasks': 'CR tasks / UAT defects worked',
  Team: 'Team utilization',
};

function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  const label = typeof children === 'string' ? children : undefined;
  return (
    <span title={label && (HEAD_HINTS[label] ?? label)} className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}
