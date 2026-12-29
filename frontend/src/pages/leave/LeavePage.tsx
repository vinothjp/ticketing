import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import FreshOnNavigate from '@/lib/FreshOnNavigate';
import { useSyncListParams } from '@/lib/listState';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  CalendarClock, CalendarDays, CircleDot, CircleSlash, Clock, Download, FileText, Hash, Plus, Tag, User, type LucideIcon,
} from 'lucide-react';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { useDateFormat } from '@/lib/dateFormat';
import { downloadFile } from '@/lib/download';
import ImportExportBar from '@/components/ImportExportBar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Combobox } from '@/components/ui/combobox';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useOptionValues } from '@/lib/optionLists';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import {
  KIND_LABEL, LEAVE_TYPES, LOP_HINT, LOP_PILL, STATUSES, STATUS_LABEL, STATUS_PILL, dayDate, lopText, minutesText,
  type LeaveRow, type LeaveSummary,
} from './leaveMeta';
import ScreenHelp from '@/components/ScreenHelp';

interface Page { items: LeaveRow[]; total: number; page: number; pageSize: number; pages: number }
interface Person { id: string; name: string; employeeId?: string | null }

const selectCls = 'h-9 rounded-md border border-input bg-background px-2 text-sm';

/**
 * Leave & Permission list (client request). Tabs: My requests, Awaiting my
 * approval (what the viewer may decide — the Organization screen says whether
 * that is the direct manager only or every level above), My team (everyone
 * beneath a manager, at every level) and, for an Admin, All. Filtering,
 * paging and the export run on the server; the export carries the filters on
 * screen. Import is the Admin's.
 */
// The tab, filters and page live in the address (useSyncListParams), so coming
// back from a request restores them.
export default function LeavePage() {
  return <FreshOnNavigate><LeaveList /></FreshOnNavigate>;
}

function LeaveList() {
  const { user } = useAuth();
  const isAdmin = !!user?.roles?.includes('Admin');
  const { fmtDate } = useDateFormat();
  const navigate = useNavigate();
  const leaveTypes = useOptionValues('leaveType', LEAVE_TYPES);
  const qc = useQueryClient();
  const [params] = useSearchParams();

  const { data: summary } = useQuery<LeaveSummary>({
    queryKey: ['leave', 'summary'],
    queryFn: async () => (await api.get('/api/leave-requests/summary')).data,
  });
  const { data: people = [] } = useQuery<Person[]>({
    queryKey: ['leave', 'people'],
    queryFn: async () => (await api.get('/api/leave-requests/people')).data,
  });
  const hasTeam = isAdmin || (summary?.teamSize ?? 0) > 0;

  const [tab, setTabRaw] = useState(() => params.get('tab') ?? 'mine');
  const scope = tab === 'approvals' ? 'approvals' : tab === 'team' && hasTeam ? 'team' : tab === 'all' && isAdmin ? 'all' : 'mine';
  const wide = scope !== 'mine';

  const p = (k: string) => params.get(k) ?? '';
  const [q, setQ] = useState(() => p('q'));
  const [debounced, setDebounced] = useState(() => p('q').trim());
  const [status, setStatus] = useState(() => p('status'));
  const [kind, setKind] = useState(() => p('kind'));
  const [leaveType, setLeaveType] = useState(() => p('leaveType'));
  const [userId, setUserId] = useState(() => p('userId'));
  const [from, setFrom] = useState(() => p('from'));
  const [to, setTo] = useState(() => p('to'));
  const [pageSize, setPageSize] = useState(() => {
    const n = Number(p('size'));
    return [10, 25, 50, 100].includes(n) ? n : 25;
  });
  // The page belongs to the filters it was picked under: change any and it is page 1 again.
  // Until it is first set it is the page the address arrived with.
  const [urlPage] = useState(() => Math.max(1, Number(p('page')) || 1));
  const [pageAt, setPageAt] = useState<{ key: string; page: number } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const filters = useMemo(() => ({
    scope, ...(debounced ? { q: debounced } : {}), ...(status ? { status } : {}), ...(kind ? { kind } : {}),
    ...(leaveType ? { leaveType } : {}), ...(userId && wide ? { userId } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}),
  }), [scope, debounced, status, kind, leaveType, userId, wide, from, to]);

  const pageKey = JSON.stringify([filters, pageSize]);
  if (!pageAt) setPageAt({ key: pageKey, page: urlPage });
  const page = !pageAt ? urlPage : pageAt.key === pageKey ? pageAt.page : 1;
  const setPage = (fn: (p: number) => number) => setPageAt({ key: pageKey, page: fn(page) });

  const { data, isLoading } = useQuery<Page>({
    queryKey: ['leave', 'list', filters, page, pageSize],
    queryFn: async () => (await api.get('/api/leave-requests', { params: { ...filters, page, pageSize } })).data,
    placeholderData: (prev) => prev,
  });
  const rows = data?.items ?? [];

  const exportSheet = async () => {
    try {
      await downloadFile(`/api/leave-requests/export?${new URLSearchParams(filters as Record<string, string>).toString()}`, 'leave-permission.xlsx');
    } catch { toast.error('Could not export'); }
  };

  const setTab = (v: string) => {
    setTabRaw(v);
    setUserId('');
  };
  useSyncListParams(
    { tab, q: q.trim() ? q : '', status, kind, leaveType, userId, from, to, size: pageSize, page },
    { tab: 'mine', size: 25, page: 1 },
  );
  const hasFilters = !!(q || status || kind || leaveType || userId || from || to);
  const clear = () => { setQ(''); setStatus(''); setKind(''); setLeaveType(''); setUserId(''); setFrom(''); setTo(''); };
  const cols = wide ? 9 : 8;

  return (
    <div className="w-full space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
          <CalendarClock className="size-6 text-muted-foreground" /> Leave &amp; Permission
        </h1>
        <p className="text-sm text-muted-foreground">
          Apply for leave or permission — past dates too, to record earlier ones. Your manager or an Admin approves; an Admin's own goes to the Admins.
          {summary?.permissionLimitHours != null && <> Permission allowed: <b>{summary.permissionLimitHours} h</b> a month.</>}
        </p>
      </div>
        <ScreenHelp />
      </div>

      {/* The tabs and New request share one row (client request) — no gap under the heading. */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tabs value={scope} onValueChange={setTab} className="max-md:max-w-full">
          <TabsList>
            <TabsTrigger value="mine">My requests</TabsTrigger>
            {(summary?.awaitingMe ?? 0) > 0 || hasTeam || isAdmin ? (
              <TabsTrigger value="approvals">
                Awaiting my approval
                {(summary?.awaitingMe ?? 0) > 0 && (
                  <span className="ml-1.5 rounded-full bg-amber-500 px-1.5 text-[11px] font-semibold text-white">{summary!.awaitingMe}</span>
                )}
              </TabsTrigger>
            ) : null}
            {hasTeam && <TabsTrigger value="team">{isAdmin ? 'Everyone' : 'My team'}</TabsTrigger>}
            {isAdmin && <TabsTrigger value="all">All requests</TabsTrigger>}
          </TabsList>
        </Tabs>
        <Button onClick={() => navigate('/leave/new')}><Plus className="size-4" /> New request</Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search employee, number or reason" className="w-full max-w-xs" />
        {wide && (
          <Combobox
            value={userId}
            options={[{ value: '', label: 'All employees' }, ...people.map((m) => ({ value: m.id, label: m.employeeId ? `${m.name} · ${m.employeeId}` : m.name }))]}
            onChange={(v) => setUserId(v)} placeholder="All employees" maxRows={6} className="w-56"
          />
        )}
        <select value={kind} onChange={(e) => setKind(e.target.value)} className={selectCls} title="Type">
          <option value="">Leave &amp; permission</option><option value="LEAVE">Leave</option><option value="PERMISSION">Permission</option>
        </select>
        <select value={leaveType} onChange={(e) => setLeaveType(e.target.value)} className={selectCls} title="Leave type">
          <option value="">All leave types</option>
          {leaveTypes.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        {scope !== 'approvals' && (
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={selectCls} title="Status">
            <option value="">All statuses</option>
            {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
          </select>
        )}
        <div className="flex items-center gap-1 text-sm max-md:w-full">
          <Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="w-40 max-md:w-auto max-md:min-w-0 max-md:flex-1" title="From" />
          <span className="text-muted-foreground">to</span>
          <Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="w-40 max-md:w-auto max-md:min-w-0 max-md:flex-1" title="To" />
        </div>
        {hasFilters && <Button variant="ghost" size="sm" onClick={clear}>Clear filters</Button>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={() => void exportSheet()}><Download className="size-4" /> Export</Button>
          {isAdmin && (
            <ImportExportBar
              noun="leave and permission records"
              templateUrl="/api/leave-requests/import-template"
              templateName="leave-permission-import-template.xlsx"
              importUrl="/api/leave-requests/import"
              onImported={() => void qc.invalidateQueries({ queryKey: ['leave'] })}
            />
          )}
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border">
        <Table className="table-fixed">
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              <TableHead className="w-[9%] border-r"><HeadLabel icon={Hash}>Request</HeadLabel></TableHead>
              {wide && <TableHead className="w-[15%] border-r"><HeadLabel icon={User}>Employee</HeadLabel></TableHead>}
              <TableHead className="w-[11%] border-r"><HeadLabel icon={Tag}>Type</HeadLabel></TableHead>
              <TableHead className="w-[18%] border-r"><HeadLabel icon={CalendarDays}>Dates</HeadLabel></TableHead>
              <TableHead className="w-[9%] border-r"><HeadLabel icon={Clock}>Duration</HeadLabel></TableHead>
              <TableHead className="w-[9%] border-r" title={LOP_HINT}><HeadLabel icon={CircleSlash}>LOP</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={FileText}>Reason</HeadLabel></TableHead>
              <TableHead className="w-[12%] border-r"><HeadLabel icon={User}>Approver / decided by</HeadLabel></TableHead>
              {/* No Actions column (client request): a row click opens the request, where it is approved, rejected or cancelled. */}
              <TableHead className="w-[10%]"><HeadLabel icon={CircleDot}>Status</HeadLabel></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow className="hover:bg-transparent"><TableCell colSpan={cols} className="text-center text-muted-foreground">Loading…</TableCell></TableRow>
            ) : rows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={cols} className="text-center text-muted-foreground">
                  {scope === 'approvals' ? 'Nothing is waiting for your approval.' : 'No requests for these filters.'}
                </TableCell>
              </TableRow>
            ) : rows.map((r) => (
              <TableRow key={r.id} className="cursor-pointer" onClick={() => navigate(`/leave/${r.id}`)}>
                <TableCell className="border-r font-medium">{r.requestNumber}</TableCell>
                {wide && (
                  <TableCell className="overflow-hidden border-r" title={r.employeeName}>
                    <div className="truncate font-medium">{r.employeeName}</div>
                    {r.employeeId && <div className="truncate text-xs text-muted-foreground">{r.employeeId}</div>}
                  </TableCell>
                )}
                <TableCell className="overflow-hidden border-r">
                  <div className="truncate">{KIND_LABEL[r.kind]}</div>
                  {r.leaveType && <div className="truncate text-xs text-muted-foreground">{r.leaveType}</div>}
                </TableCell>
                <TableCell className="overflow-hidden border-r">
                  <div className="truncate">
                    {fmtDate(dayDate(r.fromDate))}{r.toDate !== r.fromDate && <> – {fmtDate(dayDate(r.toDate))}</>}
                  </div>
                  {r.kind === 'PERMISSION' && <div className="truncate text-xs text-muted-foreground">{r.startTime} – {r.endTime}</div>}
                </TableCell>
                <TableCell className="whitespace-nowrap border-r">
                  {r.kind === 'LEAVE' ? `${r.days} day${r.days === 1 ? '' : 's'}` : minutesText(r.minutes)}
                </TableCell>
                <TableCell className="whitespace-nowrap border-r">
                  {lopText(r)
                    ? <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${LOP_PILL}`} title={LOP_HINT}>{lopText(r)}</span>
                    : <span className="text-muted-foreground">—</span>}
                </TableCell>
                <TableCell className="border-r"><span className="block truncate" title={r.reason}>{r.reason}</span></TableCell>
                <TableCell className="overflow-hidden border-r">
                  <span className="block truncate" title={r.decidedByName ?? r.approverNote}>{r.decidedByName ?? (r.approverNote || '—')}</span>
                </TableCell>
                <TableCell>
                  <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_PILL[r.status] ?? ''}`}>{STATUS_LABEL[r.status] ?? r.status}</span>
                  {r.status === 'APPROVED' && r.cancelRequestStatus === 'PENDING' && (
                    <div className="mt-1 text-xs font-medium text-amber-700">Cancellation requested</div>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="text-muted-foreground">
          {data && data.total > 0
            ? `${(data.page - 1) * data.pageSize + 1}–${Math.min(data.total, data.page * data.pageSize)} of ${data.total}`
            : '0 requests'}
        </span>
        <div className="flex items-center gap-2">
          <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))} className={selectCls} title="Rows per page">
            {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n} / page</option>)}
          </select>
          <Button variant="outline" size="sm" disabled={!data || data.page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <span className="text-muted-foreground">Page {data?.page ?? 1} of {data?.pages ?? 1}</span>
          <Button variant="outline" size="sm" disabled={!data || data.page >= data.pages} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      </div>
    </div>
  );
}

function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}
