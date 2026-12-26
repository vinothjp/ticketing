import { useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import FreshOnNavigate from '@/lib/FreshOnNavigate';
import { useOnChange, useSyncListParams } from '@/lib/listState';
import { ArrowRight, ArrowUpDown, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Download, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import api from '../../lib/api';
import { downloadFile, blobErrorMessage } from '../../lib/download';
import { useAuth } from '../../context/AuthContext';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import ImportExportBar from '@/components/ImportExportBar';
import { monthLabel, monthRange } from '../tickets/ticketHelpers';
import { useSspDate, type SspTicket, sspStatusPill } from './sspTicketMeta';
import ScreenHelp from '@/components/ScreenHelp';

type ViewKey = 'all' | 'mine';
type SortKey = 'newest' | 'oldest';

interface ListResponse {
  rows: SspTicket[];
  page: number;
  pageSize: number;
  total: number;
  counts: { all: number; mine: number };
}
interface Facets { customers: string[]; products: string[]; employees: string[]; months: string[]; total: number }

const PAGE_SIZES = [25, 50, 100];

/**
 * SSP Closed Tickets — tickets closed in the previous system (client request),
 * laid out as the Tickets screen is. Read-only history: no assigning, status or
 * priority edits, no New request. There are tens of thousands of them, so the
 * filtering, counting and paging happen on the server rather than in the page.
 * Tickets closed in this app are never here — they stay on Tickets.
 */
export default function SspTicketListPage() {
  return <FreshOnNavigate><SspTicketList /></FreshOnNavigate>;
}

// The view, filters, sort and page live in the address (useSyncListParams), so
// coming back from a ticket restores them.
function SspTicketList() {
  const [sp] = useSearchParams();
  const pick = (k: string, fallback: string) => sp.get(k) || fallback;
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const isAdmin = !!user?.roles.includes('Admin');
  const isCustomer = (!!user?.roles.includes('Customer') || !!user?.roles.includes('CustomerAdmin')) && !isAdmin;
  const { fmtDay } = useSspDate();

  const [view, setView] = useState<ViewKey>(() => (pick('view', 'all') === 'mine' ? 'mine' : 'all'));
  const [customer, setCustomer] = useState(() => pick('customer', 'all'));
  const [product, setProduct] = useState(() => pick('product', 'all'));
  const [employee, setEmployee] = useState(() => pick('employee', 'all'));
  const [status, setStatus] = useState(() => pick('status', 'all'));
  const [sort, setSort] = useState<SortKey>(() => (pick('sort', 'newest') === 'oldest' ? 'oldest' : 'newest'));
  const [search, setSearch] = useState(() => pick('q', ''));
  const [q, setQ] = useState(() => pick('q', '').trim());
  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  // The month and the date range are one filter, as on the Tickets screen: the
  // range applies, picking a month fills it, typing a date makes it "custom".
  const day = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '');
  const [dateFrom, setDateFrom] = useState(() => day(pick('from', '')));
  const [dateTo, setDateTo] = useState(() => day(pick('to', '')));
  const [month, setMonth] = useState(() => {
    const m = pick('month', '');
    if (/^\d{4}-\d{2}$/.test(m)) return m;
    return dateFrom || dateTo ? 'custom' : 'all';
  });
  const badRange = !!dateFrom && !!dateTo && dateFrom > dateTo;
  const pickMonth = (v: string) => {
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

  const [page, setPage] = useState(() => Math.max(1, Number(pick('page', '1')) || 1));
  const [pageSize, setPageSize] = useState(() => {
    const n = Number(pick('size', '50'));
    return PAGE_SIZES.includes(n) ? n : 50;
  });

  const params = useMemo(() => {
    const p: Record<string, string> = { view, sort };
    if (q) p.q = q;
    if (!badRange && dateFrom) p.from = dateFrom;
    if (!badRange && dateTo) p.to = dateTo;
    if (customer !== 'all') p.customer = customer;
    if (product !== 'all') p.product = product;
    if (employee !== 'all') p.employee = employee;
    if (status !== 'all') p.status = status;
    return p;
  }, [view, sort, q, dateFrom, dateTo, badRange, customer, product, employee, status]);
  // Any filter change starts again at page one.
  const paramsKey = JSON.stringify(params);
  useOnChange(JSON.stringify([paramsKey, pageSize]), () => setPage(1));
  useSyncListParams(
    {
      view, sort, q: search.trim() ? search : '', from: dateFrom, to: dateTo,
      month: /^\d{4}-\d{2}$/.test(month) ? month : '',
      customer, product, employee, status, page, size: pageSize,
    },
    { view: 'all', sort: 'newest', customer: 'all', product: 'all', employee: 'all', status: 'all', page: 1, size: 50 },
  );

  const { data: facets } = useQuery<Facets>({
    queryKey: ['ssp-tickets', 'facets'],
    queryFn: async () => (await api.get('/api/ssp-tickets/facets')).data,
  });
  const { data, isLoading, isFetching } = useQuery<ListResponse>({
    queryKey: ['ssp-tickets', 'list', params, page, pageSize],
    queryFn: async () => (await api.get('/api/ssp-tickets', { params: { ...params, page, pageSize } })).data,
    placeholderData: keepPreviousData,
    enabled: !badRange,
  });
  const rows = badRange ? [] : data?.rows ?? [];
  const total = badRange ? 0 : data?.total ?? 0;
  const counts = badRange ? { all: 0, mine: 0 } : data?.counts ?? { all: 0, mine: 0 };
  const pages = Math.max(1, Math.ceil(total / pageSize));

  // Customers have no "Assigned tickets" — as on the Tickets screen.
  const views: { key: ViewKey; label: string; count: number }[] = [
    { key: 'all', label: 'All tickets', count: counts.all },
    ...(isCustomer ? [] : [{ key: 'mine' as const, label: 'Assigned tickets', count: counts.mine }]),
  ];

  const exportSheet = useMutation({
    mutationFn: () => downloadFile(`/api/ssp-tickets/export?${new URLSearchParams(params)}`, 'ssp-closed-tickets.xlsx'),
    onError: async (e) => toast.error(await blobErrorMessage(e, 'Export failed')),
  });

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">SSP closed tickets</h1>
          <p className="text-sm text-muted-foreground">
            Tickets closed or rejected in the previous system · {total.toLocaleString()} of {(facets?.total ?? 0).toLocaleString()}
          </p>
        </div>
        <div className="flex items-center gap-2 max-md:flex-wrap">
          <ScreenHelp />
          {isAdmin && (
            <ImportExportBar
              noun="SSP closed tickets"
              templateName="ssp-closed-tickets-template.xlsx"
              templateUrl="/api/ssp-tickets/import-template"
              importUrl="/api/ssp-tickets/import"
              onImported={() => qc.invalidateQueries({ queryKey: ['ssp-tickets'] })}
            />
          )}
          <Button variant="outline" onClick={() => exportSheet.mutate()} disabled={total === 0 || exportSheet.isPending}>
            <Download className="size-4" /> {exportSheet.isPending ? 'Exporting…' : 'Export'}
          </Button>
        </div>
      </div>

      {/* Period — above the views, right-aligned, since it scopes their counts. */}
      <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
        {badRange && <span className="text-xs text-destructive">From is after To</span>}
        <Select value={month} onValueChange={pickMonth}>
          <SelectTrigger className="w-44">
            <span className="flex items-center gap-2">
              <CalendarDays className="size-4 text-muted-foreground" />
              <SelectValue placeholder="All months" />
            </span>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All months</SelectItem>
            {(facets?.months ?? []).map((m) => <SelectItem key={m} value={m}>{monthLabel(m)}</SelectItem>)}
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
            aria-label="Ticket date from"
            title="Ticket date from"
          />
          <ArrowRight className="size-3.5 shrink-0 text-muted-foreground" />
          <Input
            type="date"
            value={dateTo}
            onChange={(e) => setRange(dateFrom, e.target.value)}
            className="h-auto w-auto border-0 px-0 shadow-none focus-visible:ring-0"
            aria-label="Ticket date to"
            title="Ticket date to"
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
            onClick={() => setView(v.key)}
            className={cn(
              'flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-sm transition-colors hover:bg-accent',
              view === v.key ? 'bg-primary/10 font-medium text-primary' : 'text-muted-foreground',
            )}
          >
            {v.label}
            <span className={cn('rounded-full px-1.5 text-xs', view === v.key ? 'bg-primary/15' : 'bg-muted text-muted-foreground')}>
              {v.count.toLocaleString()}
            </span>
          </button>
        ))}
      </div>

      {/* Search + filters + sort — equal widths, wrapping rather than scrolling. */}
      <div className="mb-5 flex flex-wrap items-center gap-2 py-3">
        <div className="relative min-w-52 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search number, description, customer…"
            className="pl-8"
          />
        </div>
        {!isCustomer && (
          <SearchableSelect value={customer} onChange={setCustomer} options={facets?.customers ?? []} allLabel="All customers" className="min-w-36 flex-1" />
        )}
        <Select value={product} onValueChange={(v) => { if (v) setProduct(v); }}>
          <SelectTrigger className="min-w-36 flex-1"><SelectValue placeholder="All products" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All products</SelectItem>
            {(facets?.products ?? []).map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)}
          </SelectContent>
        </Select>
        <SearchableSelect value={employee} onChange={setEmployee} options={facets?.employees ?? []} allLabel="All employees" className="min-w-36 flex-1" />
        {/* Closed and Rejected — the finished statuses carried over from SSP. */}
        <Select value={status} onValueChange={(v) => { if (v) setStatus(v); }}>
          <SelectTrigger className="min-w-36 flex-1"><SelectValue placeholder="All statuses" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="Closed">Closed</SelectItem>
            <SelectItem value="Rejected">Rejected</SelectItem>
          </SelectContent>
        </Select>
        <div className="min-w-44 flex-1">
          <Select value={sort} onValueChange={(v) => { if (v) setSort(v as SortKey); }}>
            <SelectTrigger className="w-full">
              <span className="flex min-w-0 items-center gap-2 truncate whitespace-nowrap">
                <ArrowUpDown className="size-4 text-muted-foreground" />
                <SelectValue />
              </span>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="newest">Newest first</SelectItem>
              <SelectItem value="oldest">Oldest first</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {isLoading ? (
        <p className="text-muted-foreground">Loading...</p>
      ) : (
        <div className={cn('divide-y border-y', isFetching && 'opacity-70')}>
          {rows.length === 0 && (
            <p className="p-6 text-center text-muted-foreground">
              {(facets?.total ?? 0) === 0 ? 'No SSP tickets have been imported yet.' : 'No tickets match this view.'}
            </p>
          )}
          {rows.map((t) => {
            const sep = <span className="text-border">|</span>;
            const description = t.description.replace(/\s+/g, ' ').trim();
            return (
              <div
                key={t.id}
                onClick={() => navigate(`/ssp-closed-tickets/${t.id}`)}
                className="flex cursor-pointer items-stretch gap-3 px-1 py-3 transition-colors hover:bg-accent/40"
              >
                <div className="w-1 shrink-0 rounded-full bg-slate-400" />
                <div className="min-w-0 flex-1">
                  {/* Number + description, one line, with the hover preview. */}
                  <div className="group/tt relative inline-block max-w-full align-top">
                    <span className="line-clamp-1 text-sm font-medium text-primary hover:underline">
                      <span className="text-muted-foreground">#{t.ticketNumber}</span>{' '}
                      {description || '—'}
                    </span>
                    <div className="pointer-events-none absolute top-full left-0 z-20 mt-1 hidden w-[26rem] max-w-[88vw] rounded-lg border bg-card p-3 text-left shadow-lg group-hover/tt:block">
                      <dl className="space-y-1.5 text-xs">
                        <div className="flex gap-2"><dt className="w-24 shrink-0 font-medium text-muted-foreground">Request ID</dt><dd className="text-foreground">#{t.ticketNumber}</dd></div>
                        <div className="flex gap-2"><dt className="w-24 shrink-0 font-medium text-muted-foreground">Product</dt><dd className="text-foreground">{t.productName || '—'}</dd></div>
                        <div className="flex gap-2"><dt className="w-24 shrink-0 font-medium text-muted-foreground">Module</dt><dd className="text-foreground">{t.moduleNames.join(', ') || '—'}</dd></div>
                        <div className="flex gap-2"><dt className="w-24 shrink-0 font-medium text-muted-foreground">Description</dt><dd className="line-clamp-5 whitespace-pre-wrap text-muted-foreground">{t.description || '—'}</dd></div>
                      </dl>
                    </div>
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span>Ticket Date : <span className="text-foreground">{fmtDay(t.ticketDate)}</span></span>
                    {sep}
                    <span>Committed Date : <span className="text-foreground">{t.committedDate ? fmtDay(t.committedDate) : '—'}</span></span>
                    {sep}
                    <span className="inline-flex items-center gap-1.5">
                      Status :
                      <span className={cn('rounded-full border px-2 py-0.5 text-[11px] font-medium', sspStatusPill(t.status))}>
                        {t.status}
                      </span>
                    </span>
                  </div>

                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span>Customer : <span className="text-foreground">{t.customerName}</span></span>
                    {sep}
                    {t.productName && (<><span>Product : <span className="text-foreground">{t.productName}</span></span>{sep}</>)}
                    {t.moduleNames.length > 0 && (<><span>Module : <span className="text-foreground">{t.moduleNames.join(', ')}</span></span>{sep}</>)}
                    <span>Assigned To : <span className="text-foreground">{t.employeeName || 'Unassigned'}</span></span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Paging — the only part the Tickets screen doesn't need. */}
      {total > 0 && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
          <div className="flex items-center gap-2">
            Rows per page
            <Select value={String(pageSize)} onValueChange={(v) => { if (v) setPageSize(Number(v)); }}>
              <SelectTrigger className="h-8 w-20"><SelectValue /></SelectTrigger>
              <SelectContent>
                {PAGE_SIZES.map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <span className="tabular-nums">
              {((page - 1) * pageSize + 1).toLocaleString()}–{Math.min(page * pageSize, total).toLocaleString()} of {total.toLocaleString()}
            </span>
            <Button variant="outline" size="icon" className="size-8" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} aria-label="Previous page">
              <ChevronLeft className="size-4" />
            </Button>
            <span className="tabular-nums">Page {page} of {pages}</span>
            <Button variant="outline" size="icon" className="size-8" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} aria-label="Next page">
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// A select with a type-to-search box, as the Tickets screen's customer filter.
// Options are plain names here (SSP's own text).
function SearchableSelect({
  value, onChange, options, allLabel, className,
}: {
  value: string;
  onChange: (value: string) => void;
  options: string[];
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

  const filtered = query ? options.filter((o) => o.toLowerCase().includes(query.toLowerCase())) : options;
  const pick = (v: string) => { onChange(v); setOpen(false); setQuery(''); };

  return (
    <div ref={ref} className={cn('relative', className)}>
      <div className="flex h-9 items-center gap-1 rounded-md border bg-background px-3 text-sm focus-within:ring-2 focus-within:ring-ring">
        <input
          value={open ? query : (value === 'all' ? '' : value)}
          placeholder={allLabel}
          onFocus={() => { setOpen(true); setQuery(''); }}
          onChange={(e) => { setOpen(true); setQuery(e.target.value); }}
          className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
        />
        <ChevronDown className="size-4 shrink-0 opacity-50" />
      </div>
      {open && (
        <div className="absolute left-0 z-50 mt-1 max-h-60 w-64 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md">
          <button type="button" onClick={() => pick('all')} className="block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-accent">
            {allLabel}
          </button>
          {filtered.map((o) => (
            <button
              key={o}
              type="button"
              onClick={() => pick(o)}
              className={cn('block w-full truncate rounded px-2 py-1.5 text-left text-sm hover:bg-accent', o === value && 'bg-accent')}
              title={o}
            >
              {o}
            </button>
          ))}
          {filtered.length === 0 && <div className="px-2 py-1.5 text-sm text-muted-foreground">No matches</div>}
        </div>
      )}
    </div>
  );
}
