import { Fragment, useContext, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Activity, ArrowLeft, CalendarDays, ChevronDown, ChevronRight, Clock, Download, FileText, Gauge, Hash, Ticket, User, type LucideIcon } from 'lucide-react';
import api from '../../lib/api';
import { useDateFormat } from '@/lib/dateFormat';
import { downloadFile } from '@/lib/download';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { WorkTabsContext, useTabTitle } from '@/components/workTabsContext';
import { bandOf, dayKey, h1, monthRange, offDayText, CR_COLOR, TICKET_COLOR, UTIL_KINDS, type UtilKind, type UtilRow } from './utilizationMeta';

type Mode = 'day' | 'month' | 'range';
interface Entry { date: string; task: string; hours: number; note: string | null }
interface Work { type: 'ticket' | 'cr'; id: string; number: string; title: string; client: string; hours: number; entries: Entry[] }
interface Leave { requestNumber: string; kind: 'LEAVE' | 'PERMISSION'; leaveType: string | null; fromDate: string; toDate: string; dayPart: string; minutes: number; startTime: string | null; endTime: string | null }
interface EmployeeWork {
  from: string; to: string; countedTo: string; kind: UtilKind; hoursPerDay: number; workingDays: number;
  employee: UtilRow; leaves: Leave[]; items: Work[];
}

/**
 * One employee's work behind their Resource Utilization row (client request):
 * every ticket and change request they booked time on in the period, each
 * expanding to its entries. Opened from an employee row in its own tab, with the
 * period and Tickets / Change requests / All carried over (both changeable here).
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
  const [open, setOpen] = useState<Set<string>>(new Set());

  const period = useMemo(
    () => (mode === 'day' ? { from: day, to: day } : mode === 'month' ? monthRange(month || today.slice(0, 7)) : { from: rangeFrom, to: rangeTo }),
    [mode, day, month, rangeFrom, rangeTo, today],
  );
  const valid = !!userId && !!period.from && !!period.to && period.from <= period.to;
  const query = { ...period, kind };

  const { data, isLoading, isError } = useQuery<EmployeeWork>({
    queryKey: ['utilization-employee', userId, query],
    queryFn: async () => (await api.get(`/api/utilization/employee/${userId}`, { params: query })).data,
    enabled: valid,
    placeholderData: (prev) => prev,
  });
  const name = data?.employee.name || nameHint;
  useTabTitle(name ? `Utilization · ${name}` : null);

  const exportSheet = async () => {
    try {
      await downloadFile(`/api/utilization/employee/${userId}/export?${new URLSearchParams(query).toString()}`, 'utilization-employee.xlsx');
    } catch { toast.error('Could not export'); }
  };
  const go = (to: string) => { if (openTab) openTab(to, { exact: true }); else navigate(to); };
  const toggle = (key: string) => setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  const showTicket = kind !== 'cr';
  const showCr = kind !== 'ticket';
  const e = data?.employee;
  const stamp = (d: string) => fmtDate(new Date(`${d}T00:00:00`));
  const totalEntries = (data?.items ?? []).reduce((n, w) => n + w.entries.length, 0);

  return (
    <div className="w-full space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <Link to="/resource-utilization" className="mb-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="size-3.5" /> Resource Utilization
          </Link>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight"><User className="size-6 text-muted-foreground" /> {name || 'Employee'}</h1>
          {e && (
            <p className="text-sm text-muted-foreground">
              {[e.employeeId, e.department, e.managerName && `reports to ${e.managerName}`].filter(Boolean).join(' · ')}
              {data && <> · {data.workingDays} working days{data.countedTo < data.to && data.countedTo >= data.from && <> up to {stamp(data.countedTo)}</>} × {data.hoursPerDay} h · {stamp(data.from)}{data.to !== data.from && <> – {stamp(data.to)}</>}</>}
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
      {isError && <p className="text-sm text-red-600">Could not load this employee's work — they may be outside the people you can see.</p>}

      {e && data && (
        <>
          <div className={`grid gap-3 sm:grid-cols-2 ${kind === 'all' ? 'lg:grid-cols-5' : 'lg:grid-cols-4'}`}>
            <Kpi icon={Clock} label="Hours booked" value={`${h1(e.booked)} h`} sub={`of ${h1(e.available)} h available`} />
            {offDayText(e.booked, e.available) != null
              ? <Kpi icon={Gauge} label="Utilization" value="—" sub={e.booked > 0 ? `${h1(e.booked)} h on a day off` : 'No working hours in this period'} />
              : <Kpi icon={Gauge} label="Utilization" value={`${h1(e.utilization)}%`} tone={bandOf(e.utilization).text} sub={bandOf(e.utilization).label} />}
            {showTicket && <Kpi icon={Ticket} label="Ticket hours" value={`${h1(e.ticketHours)} h`} color={TICKET_COLOR} sub={`${e.tickets} tickets worked`} />}
            {showCr && <Kpi icon={Activity} label="Change request hours" value={`${h1(e.crHours)} h`} color={CR_COLOR} sub={`${e.crTasks} CR tasks / defects`} />}
            <Kpi icon={CalendarDays} label="Leave & permission" value={`${e.leaveDays} day${e.leaveDays === 1 ? '' : 's'}`}
              sub={data.leaves.some((l) => l.kind === 'PERMISSION') ? `+ ${h1(data.leaves.filter((l) => l.kind === 'PERMISSION').reduce((n, l) => n + l.minutes, 0) / 60)} h permission` : 'approved, in this period'} />
          </div>

          {data.leaves.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-muted-foreground">Approved:</span>
              {data.leaves.map((l) => (
                <span key={l.requestNumber} className="rounded-full bg-muted px-2.5 py-0.5 text-xs">
                  {l.kind === 'PERMISSION'
                    ? `Permission ${stamp(l.fromDate)} ${l.startTime ?? ''}–${l.endTime ?? ''} (${h1(l.minutes / 60)} h)`
                    : `${l.leaveType ?? 'Leave'} ${stamp(l.fromDate)}${l.toDate !== l.fromDate ? ` – ${stamp(l.toDate)}` : ''}${l.dayPart !== 'FULL' ? ' (half day)' : ''}`}
                </span>
              ))}
            </div>
          )}

          <div className="overflow-hidden rounded-lg border">
            <Table className="table-fixed">
              <TableHeader>
                <TableRow className="bg-muted/50 hover:bg-muted/50">
                  <TableHead className="w-[16%] border-r"><HeadLabel icon={Hash}>{kind === 'ticket' ? 'Ticket' : kind === 'cr' ? 'Change request' : 'Ticket / CR'}</HeadLabel></TableHead>
                  <TableHead className="w-[18%] border-r"><HeadLabel icon={User}>Client</HeadLabel></TableHead>
                  <TableHead className="border-r"><HeadLabel icon={FileText}>{kind === 'ticket' ? 'Description' : kind === 'cr' ? 'Title' : 'Description / title'}</HeadLabel></TableHead>
                  <TableHead className="w-[10%] border-r"><HeadLabel icon={Hash}>Entries</HeadLabel></TableHead>
                  <TableHead className="w-[10%]"><HeadLabel icon={Clock}>Hours</HeadLabel></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                  <TableRow className="hover:bg-transparent"><TableCell colSpan={5} className="text-center text-muted-foreground">Loading…</TableCell></TableRow>
                ) : data.items.length === 0 ? (
                  <TableRow className="hover:bg-transparent"><TableCell colSpan={5} className="text-center text-muted-foreground">No time booked in this period.</TableCell></TableRow>
                ) : data.items.map((w) => {
                  const key = `${w.type}:${w.id}`;
                  const isOpen = open.has(key);
                  return (
                    <Fragment key={key}>
                      <TableRow className="cursor-pointer" onClick={() => toggle(key)} title={isOpen ? 'Hide the entries' : 'Show the entries'}>
                        <TableCell className="border-r">
                          <span className="flex items-center gap-1.5">
                            {isOpen ? <ChevronDown className="size-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-4 shrink-0 text-muted-foreground" />}
                            <button type="button" className="truncate font-medium text-primary hover:underline" title={`Open ${w.number}`}
                              onClick={(ev) => { ev.stopPropagation(); go(w.type === 'ticket' ? `/tickets/${w.id}` : `/change-requests/${w.id}`); }}>
                              {w.number}
                            </button>
                            {kind === 'all' && <span className="shrink-0 rounded px-1 text-[10px] font-semibold text-white" style={{ background: w.type === 'ticket' ? TICKET_COLOR : CR_COLOR }}>{w.type === 'ticket' ? 'Ticket' : 'CR'}</span>}
                          </span>
                        </TableCell>
                        <TableCell className="border-r"><span className="block truncate" title={w.client}>{w.client}</span></TableCell>
                        <TableCell className="border-r"><span className="block truncate" title={w.title}>{w.title}</span></TableCell>
                        <TableCell className="border-r">{w.entries.length}</TableCell>
                        <TableCell className="font-medium">{h1(w.hours)}</TableCell>
                      </TableRow>
                      {isOpen && (
                        <TableRow className="bg-muted/20 hover:bg-muted/20">
                          <TableCell colSpan={5} className="p-0">
                            <table className="w-full table-fixed text-sm">
                              <thead>
                                <tr className="text-left text-xs text-muted-foreground">
                                  <th className="w-[16%] py-1.5 pr-2 pl-10 font-medium">Date</th>
                                  <th className="w-[34%] px-2 py-1.5 font-medium">Task</th>
                                  <th className="px-2 py-1.5 font-medium">Note</th>
                                  <th className="w-[10%] px-2 py-1.5 font-medium">Hours</th>
                                </tr>
                              </thead>
                              <tbody>
                                {w.entries.map((en, i) => (
                                  <tr key={i} className="border-t border-border/60">
                                    <td className="py-1.5 pr-2 pl-10 whitespace-nowrap">{stamp(en.date)}</td>
                                    <td className="px-2 py-1.5"><span className="block truncate" title={en.task}>{en.task}</span></td>
                                    <td className="px-2 py-1.5 text-muted-foreground"><span className="block truncate" title={en.note ?? undefined}>{en.note || '—'}</span></td>
                                    <td className="px-2 py-1.5">{h1(en.hours)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </TableCell>
                        </TableRow>
                      )}
                    </Fragment>
                  );
                })}
                {data.items.length > 0 && (
                  <TableRow className="bg-muted/40 font-semibold hover:bg-muted/40">
                    <TableCell colSpan={3} className="border-r">Total — {data.items.length} {kind === 'ticket' ? 'ticket' : kind === 'cr' ? 'change request' : 'ticket / change request'}{data.items.length === 1 ? '' : 's'}</TableCell>
                    <TableCell className="border-r">{totalEntries}</TableCell>
                    <TableCell>{h1(e.booked)}</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </>
      )}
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

function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: string }) {
  return (
    <span title={children} className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}
