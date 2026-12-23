import { useContext, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Activity, ArrowLeft, Building2, CircleDot, Clock, Download, FileText, Gauge, GitPullRequestArrow, Hash, Layers, Ticket, User, type LucideIcon } from 'lucide-react';
import api from '../../lib/api';
import { useDateFormat } from '@/lib/dateFormat';
import { downloadFile } from '@/lib/download';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { WorkTabsContext, useTabTitle } from '@/components/workTabsContext';
import { bandOf, dayKey, h1, monthRange, offDayText, CR_COLOR, TICKET_COLOR, UTIL_KINDS, type UtilKind, type UtilRow } from './utilizationMeta';

type Mode = 'day' | 'month' | 'range';
interface Item { type: 'ticket' | 'cr'; id: string; number: string; title: string; client: string; status: string; stage: string | null; role: string | null; hours: number }
interface StatusCount { status: string; count: number }
interface EmployeeWork {
  from: string; to: string; countedTo: string; kind: UtilKind; hoursPerDay: number; workingDays: number;
  employee: UtilRow; tickets: Item[]; crs: Item[]; ticketStatusCounts: StatusCount[]; crStatusCounts: StatusCount[];
  /** Every status on the tenant's lists — the filters offer all of them. */
  ticketStatusOptions: string[]; crStatusOptions: string[];
}

/** Done green, rejected red, reopened orange, waiting amber, being worked blue — the dashboard's status colours. */
function statusPill(status: string) {
  const s = status.trim().toLowerCase();
  if (['resolved', 'closed', 'completed', 'implemented'].includes(s)) return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300';
  if (['rejected', 'cancelled', 'canceled'].includes(s)) return 'bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300';
  if (s === 'reopened') return 'bg-orange-100 text-orange-800 dark:bg-orange-950/40 dark:text-orange-300';
  if (/hold|await|pending|waiting/.test(s)) return 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300';
  if (['open', 'assigned', 'in progress', 'new'].includes(s)) return 'bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300';
  return 'bg-slate-100 text-slate-700 dark:bg-slate-800/60 dark:text-slate-300';
}
// Truncated inside its cell (full status on hover), so a long status never runs into the next column.
const Pill = ({ status }: { status: string }) => <span title={status} className={`inline-block max-w-full truncate rounded-full px-2 py-0.5 align-middle text-xs font-semibold whitespace-nowrap ${statusPill(status)}`}>{status}</span>;

/**
 * One employee's tickets and change requests (client request — kept simple): the
 * tickets they are the assigned agent of and the CRs they are an agent of, open at
 * some point in the period, each with its current status and the hours they booked
 * on it then. Opened from an employee row in its own tab, with the period and
 * Tickets / Change requests / All carried over (both changeable here).
 */
export default function EmployeeWorkPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { openTab } = useContext(WorkTabsContext);
  const { fmtDate } = useDateFormat();
  const userId = params.get('user') ?? '';
  const nameHint = params.get('name') ?? '';
  const carried = (k: string) => params.get(k) ?? '';

  const today = dayKey(new Date());
  const [mode, setMode] = useState<Mode>(() => (['day', 'month', 'range'].includes(carried('mode')) ? carried('mode') as Mode : 'month'));
  const [day, setDay] = useState(() => carried('day') || today);
  const [month, setMonth] = useState(() => carried('month') || today.slice(0, 7));
  const [rangeFrom, setRangeFrom] = useState(() => carried('from') || `${today.slice(0, 8)}01`);
  const [rangeTo, setRangeTo] = useState(() => carried('to') || today);
  const [kind, setKind] = useState<UtilKind>(() => (['ticket', 'cr', 'all'].includes(carried('kind')) ? carried('kind') as UtilKind : 'ticket'));
  // Status filters (client request) — '' = every status. Picked from a dropdown or a count chip.
  const [ticketStatus, setTicketStatus] = useState('');
  const [crStatus, setCrStatus] = useState('');

  const period = useMemo(
    () => (mode === 'day' ? { from: day, to: day } : mode === 'month' ? monthRange(month || today.slice(0, 7)) : { from: rangeFrom, to: rangeTo }),
    [mode, day, month, rangeFrom, rangeTo, today],
  );
  const valid = !!userId && !!period.from && !!period.to && period.from <= period.to;
  const query = { ...period, kind };

  const { data, isError } = useQuery<EmployeeWork>({
    queryKey: ['utilization-employee', userId, query],
    queryFn: async () => (await api.get(`/api/utilization/employee/${userId}`, { params: query })).data,
    enabled: valid,
    placeholderData: (prev) => prev,
  });
  const name = data?.employee.name || nameHint;
  useTabTitle(name ? `Utilization · ${name}` : null);

  // Every status can be picked (client request), even one with nothing in it this period.
  const ticketPick = ticketStatus;
  const crPick = crStatus;
  const shownTickets = (data?.tickets ?? []).filter((i) => !ticketPick || i.status === ticketPick);
  const shownCrs = (data?.crs ?? []).filter((i) => !crPick || i.status === crPick);

  const exportSheet = async () => {
    try {
      const p = new URLSearchParams(query);
      if (ticketPick) p.set('ticketStatus', ticketPick);
      if (crPick) p.set('crStatus', crPick);
      await downloadFile(`/api/utilization/employee/${userId}/export?${p.toString()}`, 'utilization-employee.xlsx');
    } catch { toast.error('Could not export'); }
  };
  const go = (to: string) => { if (openTab) openTab(to, { exact: true }); else navigate(to); };
  const showTicket = kind !== 'cr';
  const showCr = kind !== 'ticket';
  const e = data?.employee;
  const stamp = (d: string) => fmtDate(new Date(`${d}T00:00:00`));

  return (
    <div className="w-full space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <Link to="/resource-utilization" className="mb-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="size-3.5" /> Resource Utilization
          </Link>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight"><User className="size-6 text-muted-foreground" /> {name || 'Employee'}</h1>
          {e && data && (
            <p className="text-sm text-muted-foreground">
              {[e.employeeId, e.department, e.managerName && `reports to ${e.managerName}`].filter(Boolean).join(' · ')}
              {' · '}{stamp(data.from)}{data.to !== data.from && <> – {stamp(data.to)}</>}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" disabled={!valid || !data} onClick={() => void exportSheet()}><Download className="size-4" /> Export</Button>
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

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex overflow-hidden rounded-md border">
          {(['day', 'month', 'range'] as Mode[]).map((m) => (
            <button key={m} type="button" onClick={() => setMode(m)}
              className={`px-3 py-1.5 text-sm ${mode === m ? 'bg-primary text-primary-foreground' : 'bg-background hover:bg-muted'}`}>
              {m === 'day' ? 'Date' : m === 'month' ? 'Month' : 'Date range'}
            </button>
          ))}
        </div>
        {mode === 'day' && <Input type="date" value={day} onChange={(ev) => setDay(ev.target.value)} className="w-40" />}
        {mode === 'month' && <Input type="month" value={month} onChange={(ev) => setMonth(ev.target.value)} className="w-40" />}
        {mode === 'range' && (
          <div className="flex items-center gap-1 text-sm">
            <Input type="date" value={rangeFrom} max={rangeTo || undefined} onChange={(ev) => setRangeFrom(ev.target.value)} className="w-40" />
            <span className="text-muted-foreground">to</span>
            <Input type="date" value={rangeTo} min={rangeFrom || undefined} onChange={(ev) => setRangeTo(ev.target.value)} className="w-40" />
          </div>
        )}
      </div>
      {!userId && <p className="text-sm text-red-600">No employee picked — open one from the Resource Utilization table.</p>}
      {userId && period.from > period.to && <p className="text-sm text-red-600">Pick a valid period — the end cannot be before the start.</p>}
      {/* Only when there is nothing to show — a failed refetch (e.g. the backend restarting) keeps the last figures. */}
      {isError && !data && <p className="text-sm text-red-600">Could not load this employee — they may be outside the people you can see.</p>}

      {e && data && (
        <>
          <div className={`grid gap-3 sm:grid-cols-2 ${kind === 'all' ? 'lg:grid-cols-4' : 'lg:grid-cols-3'}`}>
            {showTicket && <CountCard icon={Ticket} color={TICKET_COLOR} label="Tickets assigned" total={data.tickets.length} counts={data.ticketStatusCounts}
              picked={ticketPick} onPick={(s) => setTicketStatus(s === ticketPick ? '' : s)} />}
            {showCr && <CountCard icon={GitPullRequestArrow} color={CR_COLOR} label="Change requests" total={data.crs.length} counts={data.crStatusCounts}
              picked={crPick} onPick={(s) => setCrStatus(s === crPick ? '' : s)} />}
            <Kpi icon={Clock} label="Hours booked" value={`${h1(e.booked)} h`} sub={`of ${h1(e.available)} h available`} />
            {offDayText(e.booked, e.available) != null
              ? <Kpi icon={Gauge} label="Utilization" value="—" sub={e.booked > 0 ? `${h1(e.booked)} h on a day off` : 'No working hours in this period'} />
              : <Kpi icon={Gauge} label="Utilization" value={`${h1(e.utilization)}%`} tone={bandOf(e.utilization).text} sub={bandOf(e.utilization).label} />}
          </div>

          {showTicket && (
            <ItemTable
              title="Tickets assigned" icon={Ticket} items={shownTickets} of={data.tickets.length} onOpen={(i) => go(`/tickets/${i.id}`)}
              titleHeading="Description" empty={ticketPick ? `No ${ticketPick} tickets in this period.` : 'No tickets assigned in this period.'}
              filter={<StatusSelect label="ticket" value={ticketPick} options={data.ticketStatusOptions} counts={data.ticketStatusCounts} total={data.tickets.length} onChange={setTicketStatus} />}
            />
          )}
          {showCr && (
            <ItemTable
              title="Change requests" icon={GitPullRequestArrow} items={shownCrs} of={data.crs.length} onOpen={(i) => go(`/change-requests/${i.id}`)}
              titleHeading="Title" empty={crPick ? `No ${crPick} change requests in this period.` : 'No change requests in this period.'} cr
              filter={<StatusSelect label="change request" value={crPick} options={data.crStatusOptions} counts={data.crStatusCounts} total={data.crs.length} onChange={setCrStatus} />}
            />
          )}
          <p className="text-xs text-muted-foreground">
            Listed: tickets where they are the assigned agent, and change requests where they are the functional or FSD approval agent, open at some point in this period. Hours are what they booked on each in the period.
          </p>
        </>
      )}
    </div>
  );
}

function ItemTable({ title, icon: Icon, items, of, onOpen, titleHeading, empty, cr, filter }: {
  title: string; icon: LucideIcon; items: Item[]; of: number; onOpen: (i: Item) => void; titleHeading: string; empty: string; cr?: boolean;
  /** The list's status filter, beside its heading (client request). */
  filter?: ReactNode;
}) {
  const total = items.reduce((n, i) => n + i.hours, 0);
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex items-center gap-2 text-base font-semibold"><Icon className="size-4 text-muted-foreground" /> {title} <span className="font-normal text-muted-foreground">({items.length === of ? of : `${items.length} of ${of}`})</span></h2>
        {filter}
      </div>
      <div className="overflow-hidden rounded-lg border">
        <Table className="table-fixed">
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              <TableHead className="w-[13%] border-r"><HeadLabel icon={Hash}>{cr ? 'CR' : 'Ticket'}</HeadLabel></TableHead>
              <TableHead className="w-[18%] border-r"><HeadLabel icon={Building2}>Client</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={FileText}>{titleHeading}</HeadLabel></TableHead>
              <TableHead className={`w-[14%] border-r`}><HeadLabel icon={CircleDot}>Status</HeadLabel></TableHead>
              {cr && <TableHead className="w-[12%] border-r"><HeadLabel icon={Layers}>Stage</HeadLabel></TableHead>}
              <TableHead className="w-[9%]"><HeadLabel icon={Activity}>Hours</HeadLabel></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.length === 0 ? (
              <TableRow className="hover:bg-transparent"><TableCell colSpan={cr ? 6 : 5} className="text-center text-muted-foreground">{empty}</TableCell></TableRow>
            ) : items.map((i) => (
              <TableRow key={i.id}>
                <TableCell className="border-r">
                  <button type="button" className="truncate font-medium text-primary hover:underline" title={`Open ${i.number}${i.role ? ` — ${i.role}` : ''}`} onClick={() => onOpen(i)}>{i.number}</button>
                </TableCell>
                <TableCell className="border-r"><span className="block truncate" title={i.client}>{i.client}</span></TableCell>
                <TableCell className="border-r"><span className="block truncate" title={i.title}>{i.title}</span></TableCell>
                <TableCell className="border-r"><Pill status={i.status} /></TableCell>
                {cr && <TableCell className="border-r"><span className="block truncate" title={i.stage ?? ''}>{i.stage}</span></TableCell>}
                <TableCell>{h1(i.hours)}</TableCell>
              </TableRow>
            ))}
            {items.length > 0 && (
              <TableRow className="bg-muted/40 font-semibold hover:bg-muted/40">
                <TableCell colSpan={cr ? 5 : 4} className="border-r">Total — {items.length} {cr ? 'change request' : 'ticket'}{items.length === 1 ? '' : 's'}</TableCell>
                <TableCell>{h1(total)}</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}

/** A status filter for one list: every status on the tenant's list (and any other a record holds), with its count this period. */
function StatusSelect({ label, value, options, counts, total, onChange }: {
  label: string; value: string; options: string[]; counts: StatusCount[]; total: number; onChange: (v: string) => void;
}) {
  const n = (s: string) => counts.find((c) => c.status === s)?.count ?? 0;
  const all = [...options, ...counts.map((c) => c.status).filter((s) => !options.includes(s))];
  return (
    <select value={value} onChange={(ev) => onChange(ev.target.value)} title={`Filter ${label}s by status`}
      className="h-9 rounded-md border border-input bg-background px-2 text-sm">
      <option value="">{`All ${label} statuses (${total})`}</option>
      {all.map((s) => <option key={s} value={s}>{`${s} (${n(s)})`}</option>)}
    </select>
  );
}

function CountCard({ icon: Icon, color, label, total, counts, picked, onPick }: {
  icon: LucideIcon; color: string; label: string; total: number; counts: StatusCount[]; picked: string; onPick: (status: string) => void;
}) {
  return (
    <div className="rounded-lg border bg-card p-4" style={{ borderTop: `3px solid ${color}` }}>
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Icon className="size-3.5" /> {label}</div>
      <div className="mt-1 text-2xl font-bold">{total}</div>
      <div className="mt-1 flex flex-wrap gap-1">
        {counts.length ? counts.map((c) => (
          <button key={c.status} type="button" onClick={() => onPick(c.status)} title={picked === c.status ? 'Show every status' : `Show only ${c.status}`}
            className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusPill(c.status)} ${picked === c.status ? 'ring-2 ring-primary ring-offset-1' : picked ? 'opacity-50' : ''}`}>
            {c.status} {c.count}
          </button>
        ))
          : <span className="text-xs text-muted-foreground">none in this period</span>}
      </div>
    </div>
  );
}

function Kpi({ icon: Icon, label, value, sub, tone }: { icon: LucideIcon; label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Icon className="size-3.5" /> {label}</div>
      <div className={`mt-1 text-2xl font-bold ${tone ?? ''}`}>{value}</div>
      {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
    </div>
  );
}

function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <span title={children} className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}
