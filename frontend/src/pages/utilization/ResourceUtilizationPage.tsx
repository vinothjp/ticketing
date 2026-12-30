import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Navigate } from 'react-router-dom';
import { ArrowDown, ArrowUp, ArrowUpDown, Download, Gauge } from 'lucide-react';
import api from '../../lib/api';
import { useDateFormat } from '@/lib/dateFormat';
import { downloadFile } from '@/lib/download';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Combobox } from '@/components/ui/combobox';
import { dayKey, monthRange, statusDot, UTIL_KINDS, type UtilKind, type UtilReport, type UtilRow } from './utilizationMeta';
import ScreenHelp from '@/components/ScreenHelp';

type Mode = 'day' | 'month' | 'range';
const selectCls = 'h-9 rounded-md border border-input bg-background px-2 text-sm';

/** A count column: a total, or one status of tickets / change requests. */
interface Col { key: string; label: string; get: (r: UtilRow) => number; total?: boolean; dot?: string }

/**
 * Resource Utilization (client request — reworked to counts only): one row per
 * person with the tickets assigned to them in the period and how many sit in each
 * status (and the same for change requests) — every status on the Option List as a
 * column, scrolling sideways with the employee column held. Sorting is by clicking
 * a count heading; filtering, sorting, paging and the export all run on the server.
 */
export default function ResourceUtilizationPage() {
  const { fmtDate } = useDateFormat();
  const today = dayKey(new Date());
  const [mode, setMode] = useState<Mode>('month');
  const [day, setDay] = useState(today);
  const [month, setMonth] = useState(today.slice(0, 7));
  const [rangeFrom, setRangeFrom] = useState(`${today.slice(0, 8)}01`);
  const [rangeTo, setRangeTo] = useState(today);
  const [department, setDepartment] = useState('');
  const [managerId, setManagerId] = useState('');
  const [q, setQ] = useState('');
  // Tickets / Change requests / All (client request) — Tickets by default.
  const [kind, setKind] = useState<UtilKind>('ticket');
  // A clicked count heading: most first, a second click least first (client request). None = by name.
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);
  const [pageSize, setPageSize] = useState(5);

  const period = useMemo(
    () => (mode === 'day' ? { from: day, to: day } : mode === 'month' ? monthRange(month || today.slice(0, 7)) : { from: rangeFrom, to: rangeTo }),
    [mode, day, month, rangeFrom, rangeTo, today],
  );
  const valid = !!period.from && !!period.to && period.from <= period.to;
  const filters = useMemo(() => ({
    ...period, kind, ...(department ? { department } : {}), ...(managerId ? { managerId } : {}), ...(q.trim() ? { q: q.trim() } : {}),
    ...(sort ? { sort: sort.key, dir: sort.dir } : {}),
  }), [period, kind, department, managerId, q, sort]);

  // The page belongs to the filters it was picked under: change any and it is page 1 again.
  const pageKey = JSON.stringify([filters, pageSize]);
  const [pageAt, setPageAt] = useState({ key: '', page: 1 });
  const page = pageAt.key === pageKey ? pageAt.page : 1;

  // Admins, Managers, account and project managers only (client request) — anyone else goes back to Tickets.
  const { data: access } = useQuery<{ allowed: boolean }>({
    queryKey: ['utilization-access'],
    queryFn: async () => (await api.get('/api/utilization/access')).data,
  });

  const { data, isLoading, isError } = useQuery<UtilReport>({
    queryKey: ['utilization', filters, page, pageSize],
    queryFn: async () => (await api.get('/api/utilization', { params: { ...filters, page, pageSize } })).data,
    enabled: valid && !!access?.allowed,
    placeholderData: (prev) => prev,
  });

  const exportSheet = async () => {
    try {
      await downloadFile(`/api/utilization/export?${new URLSearchParams(filters as Record<string, string>).toString()}`, 'resource-utilization.xlsx');
    } catch { toast.error('Could not export'); }
  };
  const pickKind = (k: UtilKind) => { if (k === kind) return; setKind(k); setSort(null); };
  const sortBy = (key: string) => setSort((s) => (s?.key === key ? { key, dir: s.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: 'desc' }));

  const ticketCols: Col[] = (data?.ticketStatuses ?? []).map((s) => ({ key: `t:${s}`, label: s, get: (r) => r.ticketCounts[s] ?? 0, dot: statusDot(s) }));
  const crCols: Col[] = (data?.crStatuses ?? []).map((s) => ({ key: `c:${s}`, label: s, get: (r) => r.crCounts[s] ?? 0, dot: statusDot(s) }));
  const showTicket = kind !== 'cr';
  const showCr = kind !== 'ticket';
  const cols: Col[] = [
    ...(showTicket ? [{ key: 'tickets', label: 'Total tickets', get: (r: UtilRow) => r.tickets, total: true }, ...ticketCols] : []),
    ...(showCr ? [{ key: 'crs', label: 'Total CRs', get: (r: UtilRow) => r.crs, total: true }, ...crCols] : []),
  ];
  const rows = data?.items ?? [];
  const span = 2 + cols.length;
  const what = kind === 'ticket' ? 'Tickets' : kind === 'cr' ? 'Change requests' : 'Tickets and change requests';

  if (access && !access.allowed) return <Navigate to="/tickets" replace />;

  return (
    <div className="w-full space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight"><Gauge className="size-6 text-muted-foreground" /> Resource Utilization</h1>
        <p className="text-sm text-muted-foreground">
          {what} assigned to each person in the period, by current status
          {data && <> · {fmtDate(new Date(`${data.from}T00:00:00`))}{data.to !== data.from && <> – {fmtDate(new Date(`${data.to}T00:00:00`))}</>}</>}.
          {data && !data.isAdmin && ' You see yourself and the people who report to you.'}
        </p>
      </div>
        <ScreenHelp />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" disabled={!valid} onClick={() => void exportSheet()}><Download className="size-4" /> Export</Button>
        <div className="flex overflow-hidden rounded-md border" role="radiogroup" aria-label="Work counted">
          {UTIL_KINDS.map((k) => (
            <button key={k.value} type="button" role="radio" aria-checked={kind === k.value} onClick={() => pickKind(k.value)}
              className={`px-3 py-1.5 text-sm ${kind === k.value ? 'bg-primary text-primary-foreground' : 'bg-background hover:bg-muted'}`}>
              {k.label}
            </button>
          ))}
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
        {mode === 'day' && <Input type="date" value={day} onChange={(e) => setDay(e.target.value)} className="w-40" />}
        {mode === 'month' && <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-40" />}
        {mode === 'range' && (
          <div className="flex items-center gap-1 text-sm">
            <Input type="date" value={rangeFrom} max={rangeTo || undefined} onChange={(e) => setRangeFrom(e.target.value)} className="w-40" />
            <span className="text-muted-foreground">to</span>
            <Input type="date" value={rangeTo} min={rangeFrom || undefined} onChange={(e) => setRangeTo(e.target.value)} className="w-40" />
          </div>
        )}
        <select value={department} onChange={(e) => setDepartment(e.target.value)} className={selectCls} title="Department">
          <option value="">All departments</option>
          {(data?.departments ?? []).map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
        {/* Typeable, five names tall before it scrolls (client request). */}
        {(data?.managers.length ?? 0) > 0 && (data?.isAdmin || (data?.managers.length ?? 0) > 1) && (
          <Combobox value={managerId} options={[{ value: '', label: 'All managers' }, ...(data?.managers ?? []).map((m) => ({ value: m.id, label: m.name }))]}
            onChange={(v) => { if (v !== managerId) setManagerId(v); }} placeholder="All managers" maxRows={5} className="w-52" />
        )}
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search employee" className="w-full max-w-[13rem]" />
        {(department || managerId || q) && <Button variant="ghost" size="sm" onClick={() => { setDepartment(''); setManagerId(''); setQ(''); }}>Clear filters</Button>}
      </div>
      {!valid && <p className="text-sm text-red-600">Pick a valid period — the end cannot be before the start.</p>}
      {isError && !data && <p className="text-sm text-red-600">Could not load the report.</p>}

      {data && (
        <div className="overflow-hidden rounded-lg border">
          {/* Every status is a column (client request), so the grid scrolls sideways; the employee column stays put. */}
          <div className="overflow-x-auto">
            <table className="w-max min-w-full border-separate border-spacing-0 text-sm">
              <thead>
                {kind === 'all' && (
                  <tr className="bg-muted/50">
                    <th className="sticky left-0 z-20 border-r border-b bg-muted px-3 py-1.5" colSpan={2} />
                    <th className="border-r border-b px-3 py-1.5 text-center text-xs font-semibold" colSpan={ticketCols.length + 1}>Tickets</th>
                    <th className="border-b px-3 py-1.5 text-center text-xs font-semibold" colSpan={crCols.length + 1}>Change requests</th>
                  </tr>
                )}
                <tr className="bg-muted/50">
                  <th className="sticky left-0 z-20 w-56 min-w-56 border-r border-b bg-muted px-3 py-2.5 text-left text-xs font-semibold text-muted-foreground">Employee</th>
                  <th className="min-w-40 border-r border-b px-3 py-2.5 text-left text-xs font-semibold text-muted-foreground">Manager</th>
                  {cols.map((c) => {
                    const on = sort?.key === c.key;
                    const Icon = !on ? ArrowUpDown : sort!.dir === 'desc' ? ArrowDown : ArrowUp;
                    return (
                      <th key={c.key} className="border-r border-b px-3 py-2.5 text-right last:border-r-0">
                        <button type="button" onClick={() => sortBy(c.key)}
                          title={on ? (sort!.dir === 'desc' ? 'Most first — click for least first' : 'Least first — click for most first') : `Sort by ${c.label}`}
                          className={`inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold ${on ? 'text-primary' : 'text-muted-foreground hover:text-foreground'}`}>
                          {c.dot && <span className={`size-2 shrink-0 rounded-full ${c.dot}`} />}
                          {c.label}
                          <Icon className={`size-3.5 shrink-0 ${on ? '' : 'opacity-40'}`} />
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {isLoading ? (
                  <tr><td colSpan={span} className="px-3 py-6 text-center text-muted-foreground">Loading…</td></tr>
                ) : rows.length === 0 ? (
                  <tr><td colSpan={span} className="px-3 py-6 text-center text-muted-foreground">No people for these filters.</td></tr>
                ) : rows.map((r) => (
                  <tr key={r.userId} className="hover:bg-muted/30">
                    <td className="sticky left-0 z-10 w-56 min-w-56 max-w-56 border-r border-b bg-background px-3 py-2.5">
                      <div className="truncate font-medium" title={r.name}>{r.name}</div>
                      {/* Department beside the employee code (client request). */}
                      <div className="truncate text-xs text-muted-foreground" title={[r.employeeId, r.department].filter(Boolean).join(' · ')}>
                        {[r.employeeId, r.department].filter(Boolean).join(' · ')}
                      </div>
                    </td>
                    <td className="max-w-48 border-r border-b px-3 py-2.5"><span className="block truncate" title={r.managerName}>{r.managerName || '—'}</span></td>
                    {cols.map((c) => {
                      const v = c.get(r);
                      return <td key={c.key} className={`border-r border-b px-3 py-2.5 text-right tabular-nums last:border-r-0 ${c.total ? 'font-semibold' : ''} ${v ? '' : 'text-muted-foreground/40'}`}>{v}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2.5 text-sm">
            <span className="text-muted-foreground">
              {data.total > 0 ? `${(data.page - 1) * data.pageSize + 1}–${Math.min(data.total, data.page * data.pageSize)} of ${data.total}` : '0 people'}
            </span>
            <div className="flex items-center gap-2">
              <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))} className={selectCls} title="Rows per page">
                {[5, 10, 25, 50, 100].map((n) => <option key={n} value={n}>{n} / page</option>)}
              </select>
              <Button variant="outline" size="sm" disabled={data.page <= 1} onClick={() => setPageAt({ key: pageKey, page: data.page - 1 })}>Previous</Button>
              <span className="text-muted-foreground">Page {data.page} of {data.pages}</span>
              <Button variant="outline" size="sm" disabled={data.page >= data.pages} onClick={() => setPageAt({ key: pageKey, page: data.page + 1 })}>Next</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
