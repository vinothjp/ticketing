import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import FreshOnNavigate from '@/lib/FreshOnNavigate';
import { useOnChange, useSyncListParams } from '@/lib/listState';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Search, ChevronLeft, ChevronRight, Download,
  Hash, AlignLeft, User, Milestone, Building2 } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import api from '../../lib/api';
import { blobErrorMessage, downloadFilePost } from '../../lib/download';
import { monthKey, monthLabel, monthRange } from '../tickets/ticketHelpers';
import { useAuth } from '../../context/AuthContext';
import ImportExportBar from '@/components/ImportExportBar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

/**
 * A column heading: its icon, then its label. Muted and small, so the headings
 * read as chrome and the values below them carry the weight. Mirrors the task
 * grid on the ticket detail screen.
 */
function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}

import { cn } from '@/lib/utils';
import {
  crBuckets, CR_TILE_TONE,
  type ChangeRequestSummary, type CrBucket, type CrTileTone,
  hidesCab, shownStage, stagesFor,
} from './changeRequestMeta';
import ScreenHelp from '@/components/ScreenHelp';

const PAGE_SIZE = 10;

// A clickable summary tile that toggles its bucket filter.
function StatCard({ label, value, active, onClick, tone }: { label: string; value: number; active: boolean; onClick: () => void; tone: CrTileTone }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'min-w-24 rounded-lg border px-4 py-3 text-left transition-colors',
        CR_TILE_TONE[tone].tile,
        // The tile filtering the list keeps a ring, now that every tile is tinted.
        active && 'ring-2 ring-primary ring-offset-1 ring-offset-background',
      )}
    >
      <div className={cn('text-2xl font-bold', CR_TILE_TONE[tone].value)}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </button>
  );
}

// Search, filters, tile and page live in the address (useSyncListParams), so
// coming back from a CR restores them.
export default function ChangeRequestListPage() {
  return <FreshOnNavigate><ChangeRequestList /></FreshOnNavigate>;
}

const BUCKETS: CrBucket[] = ['OPEN', 'AWAITING', 'COMPLETED', 'REJECTED'];

function ChangeRequestList() {
  const navigate = useNavigate();
  const { user } = useAuth();
  // Commercial is the Admins' only — anyone else reads Planning (client request).
  const hideCab = hidesCab(user?.roles);
  const [params] = useSearchParams();
  const [search, setSearch] = useState(() => params.get('q') ?? '');
  // Filters on the stage as this viewer sees it, so a non-Admin's "Planning"
  // also finds CRs sitting at Commercial (hidden from them).
  // A dashboard tile opens the list on its stage and month (?stage=&month=).
  const [stageFilter, setStageFilter] = useState(() => params.get('stage') || 'all');
  // The month the CR was created in ('all' = every month).
  const [monthFilter, setMonthFilter] = useState(() => (/^\d{4}-\d{2}$/.test(params.get('month') ?? '') ? params.get('month')! : 'all'));
  // The summary tile picked, if any — applied on top of the Stage dropdown.
  const [bucket, setBucket] = useState<CrBucket | 'all'>(() => {
    const v = params.get('tile') as CrBucket;
    return BUCKETS.includes(v) ? v : 'all';
  });
  const [page, setPage] = useState(() => Math.max(1, Number(params.get('page')) || 1));

  const { data: crs = [], isLoading } = useQuery<ChangeRequestSummary[]>({
    queryKey: ['change-requests', 'all'],
    queryFn: async () => (await api.get('/api/change-requests')).data,
  });
  const stageOpts = stagesFor(null, hideCab);

  useOnChange(JSON.stringify([search, stageFilter, monthFilter, bucket]), () => setPage(1));

  // Months that have CRs, newest first, plus the current one.
  const monthOptions = Array.from(new Set([monthKey(new Date()), ...crs.map((c) => monthKey(new Date(c.createdAt)))]))
    .sort().reverse();

  // Tile counts across the whole dataset (independent of the active filters),
  // so the summary stays a stable overview.
  const bucketCounts = useMemo(() => {
    const m = new Map<CrBucket, number>();
    for (const c of crs) for (const b of crBuckets(c)) m.set(b, (m.get(b) ?? 0) + 1);
    return m;
  }, [crs]);
  const TILES: { key: CrBucket; label: string; tone: CrTileTone }[] = [
    { key: 'OPEN', label: 'Open', tone: 'blue' },
    { key: 'AWAITING', label: 'Awaiting approval', tone: 'amber' },
    { key: 'COMPLETED', label: 'Completed', tone: 'green' },
    { key: 'REJECTED', label: 'Rejected / Cancelled', tone: 'red' },
  ];

  // A small list filtered on every render — cheap, and no memo for the React
  // compiler to second-guess.
  const term = search.trim().toLowerCase();
  const filtered = crs.filter((c) => {
      const matchesSearch = !term
        || c.crNumber.toLowerCase().includes(term)
        || c.title.toLowerCase().includes(term)
        || (c.customer ?? '').toLowerCase().includes(term)
        || (c.projectName ?? '').toLowerCase().includes(term);
      const matchesStage = stageFilter === 'all' || shownStage(c.stage, hideCab) === stageFilter;
      const matchesBucket = bucket === 'all' || crBuckets(c).includes(bucket);
      const matchesMonth = monthFilter === 'all' || monthKey(new Date(c.createdAt)) === monthFilter;
      return matchesSearch && matchesStage && matchesMonth && matchesBucket;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const paged = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  useSyncListParams(
    { q: search.trim() ? search : '', stage: stageFilter, month: monthFilter, tile: bucket, page: isLoading ? page : currentPage },
    { stage: 'all', month: 'all', tile: 'all', page: 1 },
  );

  const isAdmin = !!user?.roles.includes('Admin');
  const qc = useQueryClient();

  // Export what the list is showing (client request): its search, stage, month
  // and tile, in its order — the server reads the rows through the list's own
  // visibility rule, so the ids only narrow it.
  const exportSheet = useMutation({
    mutationFn: () => {
      const [from, to] = monthFilter === 'all' ? [undefined, undefined] : monthRange(monthFilter);
      return downloadFilePost('/api/change-requests/export', { ids: filtered.map((c) => c.id), from, to }, 'change-requests.xlsx');
    },
    onError: async (e) => toast.error(await blobErrorMessage(e, 'Export failed')),
  });

  return (
    <div>
      <div className="mb-6 flex items-center justify-between max-md:flex-wrap max-md:gap-3">
        <h1 className="text-2xl font-bold text-foreground">Change Request</h1>
        {/* Only an Admin raises a CR for a customer (customers raise their own). */}
        <div className="flex items-center gap-2">
          <ScreenHelp />
          {isAdmin && (
            <Button onClick={() => navigate('/change-requests/new')}>
              <Plus className="size-4" /> New Change Request
            </Button>
          )}
        </div>
      </div>

      {crs.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          <StatCard label="Total" value={crs.length} tone="indigo" active={bucket === 'all'} onClick={() => setBucket('all')} />
          {TILES.map((t) => (
            <StatCard
              key={t.key}
              label={t.label}
              tone={t.tone}
              value={bucketCounts.get(t.key) ?? 0}
              active={bucket === t.key}
              onClick={() => setBucket(bucket === t.key ? 'all' : t.key)}
            />
          ))}
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-xs">
          <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter by number, title, customer..." className="pl-8" />
        </div>
        <Select value={stageFilter} onValueChange={setStageFilter}>
          <SelectTrigger className="w-44"><SelectValue placeholder="All Stages" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Stages</SelectItem>
            {stageOpts.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={monthFilter} onValueChange={setMonthFilter}>
          <SelectTrigger className="w-44"><SelectValue placeholder="All months" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All months</SelectItem>
            {monthOptions.map((m) => <SelectItem key={m} value={m}>{monthLabel(m)}</SelectItem>)}
          </SelectContent>
        </Select>
        <span className="text-sm text-muted-foreground">
          {filtered.length} change request{filtered.length === 1 ? '' : 's'}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {/* Admin only: the template is the New Change Request form's fields. */}
          {isAdmin && (
            <ImportExportBar
              noun="change requests"
              templateName="change-request-import-template.xlsx"
              templateUrl="/api/change-requests/import-template"
              importUrl="/api/change-requests/import"
              onImported={() => qc.invalidateQueries({ queryKey: ['change-requests'] })}
            />
          )}
          <Button variant="outline" onClick={() => exportSheet.mutate()}
            disabled={filtered.length === 0 || exportSheet.isPending}>
            <Download className="size-4" /> {exportSheet.isPending ? 'Exporting…' : 'Export'}
          </Button>
        </div>
      </div>

      {isLoading ? (
        <p className="text-muted-foreground">Loading...</p>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          {/* table-fixed + percentage columns: the table is always exactly as wide
              as its container, so the list can never scroll sideways however long
              a value is. Every cell clips, and its content truncates with a title. */}
          <Table className="table-fixed">
            <TableHeader>
              <TableRow className="bg-muted/50 hover:bg-muted/50">
                {/* No Status column (client request) — the client in its place. */}
                <TableHead className="w-[11%] overflow-hidden border-r"><HeadLabel icon={Hash}>CR no</HeadLabel></TableHead>
                <TableHead className="w-[34%] overflow-hidden border-r"><HeadLabel icon={AlignLeft}>Title</HeadLabel></TableHead>
                <TableHead className="w-[20%] overflow-hidden border-r"><HeadLabel icon={Building2}>Client</HeadLabel></TableHead>
                <TableHead className="w-[18%] overflow-hidden border-r"><HeadLabel icon={User}>Functional agent</HeadLabel></TableHead>
                <TableHead className="w-[17%] overflow-hidden"><HeadLabel icon={Milestone}>Stage</HeadLabel></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paged.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-muted-foreground">No change requests match your filters.</TableCell>
                </TableRow>
              )}
              {paged.map((c) => {
                const client = c.changeSource === 'INTERNAL' ? 'Internal change' : c.customer?.trim() || null;
                return (
                <TableRow key={c.id} className="cursor-pointer" onClick={() => navigate(`/change-requests/${c.id}`)}>
                  <TableCell className="overflow-hidden border-r">
                    <code className="block truncate rounded bg-muted px-1.5 py-0.5 text-xs" title={c.crNumber}>{c.crNumber}</code>
                  </TableCell>
                  <TableCell className="overflow-hidden border-r font-medium text-foreground">
                    <span className="block truncate" title={c.title}>{c.title}</span>
                  </TableCell>
                  <TableCell className="overflow-hidden border-r">
                    {client
                      ? <span className={cn('block truncate', c.changeSource === 'INTERNAL' && 'text-muted-foreground')} title={client}>{client}</span>
                      : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell className="overflow-hidden border-r">
                    {c.functionalAgentName
                      ? <span className="block truncate" title={c.functionalAgentName}>{c.functionalAgentName}</span>
                      : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell className="overflow-hidden">
                    {c.stage
                      ? <span className="inline-block max-w-full truncate rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary" title={shownStage(c.stage, hideCab)}>{shownStage(c.stage, hideCab)}</span>
                      : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                </TableRow>
                );
              })}
            </TableBody>
          </Table>

          <div className="flex items-center justify-between border-t px-4 py-3">
            <span className="text-sm text-muted-foreground">Page {currentPage} of {totalPages}</span>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={currentPage <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                <ChevronLeft className="size-4" /> Prev
              </Button>
              <Button size="sm" variant="outline" disabled={currentPage >= totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))}>
                Next <ChevronRight className="size-4" />
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
