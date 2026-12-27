import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import FreshOnNavigate from '@/lib/FreshOnNavigate';
import { useSyncListParams } from '@/lib/listState';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpDown, Plus, Search } from 'lucide-react';
import api from '@/lib/api';
import { cn } from '@/lib/utils';
import { useDateFormat } from '@/lib/dateFormat';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  BUG_SEVERITIES, BUG_SEVERITY_LABEL, BUG_SEVERITY_META, BUG_STATUS_LABEL, BUG_STATUS_PILL,
  type BugAccess, type BugListItem,
} from './bugMeta';
import ScreenHelp from '@/components/ScreenHelp';

type View = 'open' | 'OPEN' | 'IN_PROGRESS' | 'FIXED' | 'CLOSED' | 'all';
type SortKey = 'newest' | 'oldest' | 'severity';

/**
 * Ticketing Bug Reporting (client request) — laid out like the ticket list:
 * views with counts, a filter row, then one row per bug with its severity bar.
 * A reporter sees their own bugs; the developer and Admins see every one.
 */
export default function BugListPage() {
  return <FreshOnNavigate><BugList /></FreshOnNavigate>;
}

const VIEWS: View[] = ['open', 'OPEN', 'IN_PROGRESS', 'FIXED', 'CLOSED', 'all'];

// The view, search, severity and sort live in the address (useSyncListParams),
// so coming back from a bug restores them.
function BugList() {
  const navigate = useNavigate();
  const [sp] = useSearchParams();
  const { fmtDateTime } = useDateFormat();
  const [view, setView] = useState<View>(() => (VIEWS.includes(sp.get('view') as View) ? sp.get('view') as View : 'open'));
  const [q, setQ] = useState(() => sp.get('q') ?? '');
  const [severity, setSeverity] = useState(() => sp.get('severity') || 'all');
  const [sort, setSort] = useState<SortKey>(() => {
    const v = sp.get('sort');
    return v === 'oldest' || v === 'severity' ? v : 'newest';
  });
  useSyncListParams(
    { view, q: q.trim() ? q : '', severity, sort },
    { view: 'open', severity: 'all', sort: 'newest' },
  );

  const { data: bugs = [], isLoading } = useQuery<BugListItem[]>({
    queryKey: ['bug-reports'],
    queryFn: async () => (await api.get('/api/bug-reports')).data,
  });
  const { data: access } = useQuery<BugAccess>({
    queryKey: ['bug-reports', 'access'],
    queryFn: async () => (await api.get('/api/bug-reports/access')).data,
  });

  const views: { key: View; label: string; count: number }[] = useMemo(() => [
    { key: 'open', label: 'All open', count: bugs.filter((b) => b.status !== 'CLOSED').length },
    { key: 'OPEN', label: 'Open', count: bugs.filter((b) => b.status === 'OPEN').length },
    { key: 'IN_PROGRESS', label: 'In Progress', count: bugs.filter((b) => b.status === 'IN_PROGRESS').length },
    { key: 'FIXED', label: 'Fixed', count: bugs.filter((b) => b.status === 'FIXED').length },
    { key: 'CLOSED', label: 'Closed', count: bugs.filter((b) => b.status === 'CLOSED').length },
    { key: 'all', label: 'All', count: bugs.length },
  ], [bugs]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const rows = bugs.filter((b) =>
      (view === 'all' || (view === 'open' ? b.status !== 'CLOSED' : b.status === view))
      && (severity === 'all' || b.severity === severity)
      && (!needle || [b.bugNumber, b.subject, b.screen, b.description, b.reportedByName].some((v) => v?.toLowerCase().includes(needle))));
    return [...rows].sort((a, b) => {
      if (sort === 'severity') {
        const d = (BUG_SEVERITY_META[a.severity]?.rank ?? 9) - (BUG_SEVERITY_META[b.severity]?.rank ?? 9);
        if (d) return d;
      }
      const t = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      return sort === 'oldest' ? t : -t;
    });
  }, [bugs, view, severity, q, sort]);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Ticketing Bug Reporting</h1>
          <p className="text-sm text-muted-foreground">
            {access && !access.seesAll ? 'Bugs you reported · ' : ''}{shown.length} of {bugs.length}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ScreenHelp />
          <Button asChild>
            <Link to="/bug-reports/new"><Plus className="size-4" /> Report a bug</Link>
          </Button>
        </div>
      </div>

      {/* Views (segmented), as the ticket list's. */}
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
            <span className={cn(
              'rounded-full px-1.5 text-xs',
              v.key === 'FIXED' && v.count > 0
                ? 'bg-amber-200 font-semibold text-amber-900 dark:bg-amber-500/30 dark:text-amber-200'
                : view === v.key ? 'bg-primary/15' : 'bg-muted text-muted-foreground',
            )}>{v.count}</span>
          </button>
        ))}
      </div>

      {/* Search, then filters and sort — one row, wrapping rather than scrolling. */}
      <div className="mb-5 flex flex-wrap items-center gap-2 py-3">
        <div className="relative w-full max-w-xs">
          <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search bug ID, subject, screen…" className="pl-8" />
        </div>
        <Select value={severity} onValueChange={(v) => { if (v) setSeverity(v); }}>
          <SelectTrigger className="min-w-36"><SelectValue placeholder="All severities" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All severities</SelectItem>
            {BUG_SEVERITIES.map((s) => <SelectItem key={s} value={s}>{BUG_SEVERITY_LABEL[s]}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={sort} onValueChange={(v) => { if (v) setSort(v as SortKey); }}>
          <SelectTrigger className="min-w-44">
            <span className="flex min-w-0 items-center gap-2 truncate whitespace-nowrap">
              <ArrowUpDown className="size-4 text-muted-foreground" />
              <SelectValue placeholder="Newest first" />
            </span>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="newest">Newest first</SelectItem>
            <SelectItem value="oldest">Oldest first</SelectItem>
            <SelectItem value="severity">Severity</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {isLoading ? (
        <p className="text-muted-foreground">Loading...</p>
      ) : (
        <div className="divide-y border-y">
          {shown.length === 0 && <p className="p-6 text-center text-muted-foreground">No bugs match this view.</p>}
          {shown.map((b) => {
            const sev = BUG_SEVERITY_META[b.severity] ?? BUG_SEVERITY_META.LOW;
            const sep = <span className="text-border">|</span>;
            return (
              <div
                key={b.id}
                onClick={() => navigate(`/bug-reports/${b.id}`)}
                className="flex cursor-pointer items-stretch gap-3 px-1 py-3 transition-colors hover:bg-accent/40"
              >
                <div className={`w-1 shrink-0 rounded-full ${sev.bar}`} />
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="line-clamp-1 text-sm font-medium text-primary hover:underline" title={b.subject}>
                      <span className="text-muted-foreground">#{b.bugNumber}</span> {b.subject}
                    </span>
                    <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${BUG_STATUS_PILL[b.status] ?? ''}`}>
                      {BUG_STATUS_LABEL[b.status] ?? b.status}
                    </span>
                    {b.reopenedCount > 0 && (
                      <span className="shrink-0 rounded-full border border-orange-500/30 bg-orange-500/10 px-2 py-0.5 text-[11px] font-medium text-orange-700 dark:text-orange-300">
                        Reopened {b.reopenedCount}×
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span>Severity : <span className="text-foreground">{BUG_SEVERITY_LABEL[b.severity] ?? b.severity}</span></span>
                    {sep}
                    <span className="max-w-[18rem] truncate" title={b.screen}>Screen : <span className="text-foreground">{b.screen}</span></span>
                    {sep}
                    <span>Reported by : <span className="text-foreground">{b.reportedByName}</span></span>
                    {sep}
                    <span>Reported on : <span className="text-foreground">{fmtDateTime(b.createdAt)}</span></span>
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
