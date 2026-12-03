import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Plus, Search, ChevronLeft, ChevronRight,
  Hash, AlignLeft, User, Tag, Flag, Milestone, CircleDot } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import api from '../../lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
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
  crStatusVariant, crPriorityVariant, crApprovalMeta, crOptionsQuery, crBuckets, CR_TILE_TONE,
  type ChangeRequestSummary, type CrOption, type CrBucket, type CrTileTone,
} from './changeRequestMeta';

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

export default function ChangeRequestListPage() {
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  // The summary tile picked, if any — applied on top of the Status dropdown.
  const [bucket, setBucket] = useState<CrBucket | 'all'>('all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [page, setPage] = useState(1);

  const { data: crs = [], isLoading } = useQuery<ChangeRequestSummary[]>({
    queryKey: ['change-requests', 'all'],
    queryFn: async () => (await api.get('/api/change-requests')).data,
  });
  const { data: statusOpts = [] } = useQuery<CrOption[]>(crOptionsQuery('status'));
  const { data: priorityOpts = [] } = useQuery<CrOption[]>(crOptionsQuery('priority'));

  useEffect(() => { setPage(1); }, [search, statusFilter, priorityFilter, bucket]);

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

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return crs.filter((c) => {
      const matchesSearch = !term
        || c.crNumber.toLowerCase().includes(term)
        || c.title.toLowerCase().includes(term)
        || (c.customer ?? '').toLowerCase().includes(term)
        || (c.projectName ?? '').toLowerCase().includes(term);
      const matchesStatus = statusFilter === 'all' || c.status === statusFilter;
      const matchesPriority = priorityFilter === 'all' || c.priority === priorityFilter;
      const matchesBucket = bucket === 'all' || crBuckets(c).includes(bucket);
      return matchesSearch && matchesStatus && matchesPriority && matchesBucket;
    });
  }, [crs, search, statusFilter, priorityFilter, bucket]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const paged = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-foreground">Change Management</h1>
        <Button onClick={() => navigate('/change-requests/new')}>
          <Plus className="size-4" /> New Change Request
        </Button>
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
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            {statusOpts.filter((o) => o.isActive).map((o) => <SelectItem key={o.id} value={o.value}>{o.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={priorityFilter} onValueChange={setPriorityFilter}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Priorities</SelectItem>
            {priorityOpts.filter((o) => o.isActive).map((o) => <SelectItem key={o.id} value={o.value}>{o.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <span className="text-sm text-muted-foreground">
          {filtered.length} change request{filtered.length === 1 ? '' : 's'}
        </span>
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
                <TableHead className="w-[9%] overflow-hidden border-r"><HeadLabel icon={Hash}>Number</HeadLabel></TableHead>
                <TableHead className="w-[25%] overflow-hidden border-r"><HeadLabel icon={AlignLeft}>Title</HeadLabel></TableHead>
                <TableHead className="w-[14%] overflow-hidden border-r"><HeadLabel icon={User}>Change Owner</HeadLabel></TableHead>
                <TableHead className="w-[12%] overflow-hidden border-r"><HeadLabel icon={Tag}>Category</HeadLabel></TableHead>
                <TableHead className="w-[9%] overflow-hidden border-r"><HeadLabel icon={Flag}>Priority</HeadLabel></TableHead>
                <TableHead className="w-[12%] overflow-hidden border-r"><HeadLabel icon={Milestone}>Stage</HeadLabel></TableHead>
                <TableHead className="w-[13%] overflow-hidden border-r"><HeadLabel icon={CircleDot}>Status</HeadLabel></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paged.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground">No change requests match your filters.</TableCell>
                </TableRow>
              )}
              {paged.map((c) => {
                // While a CR is awaiting/rejected by the customer, that's the one
                // status that matters — it replaces the workflow status entirely.
                const appr = c.approvalStatus === 'PENDING' || c.approvalStatus === 'REJECTED'
                  ? crApprovalMeta(c.approvalStatus) : null;
                return (
                <TableRow key={c.id} className="cursor-pointer" onClick={() => navigate(`/change-requests/${c.id}`)}>
                  <TableCell className="overflow-hidden border-r">
                    <code className="block truncate rounded bg-muted px-1.5 py-0.5 text-xs" title={c.crNumber}>{c.crNumber}</code>
                  </TableCell>
                  <TableCell className="overflow-hidden border-r font-medium text-foreground">
                    <span className="block truncate" title={c.title}>{c.title}</span>
                  </TableCell>
                  <TableCell className="overflow-hidden border-r">
                    {c.changeOwner
                      ? <span className="block truncate" title={c.changeOwner}>{c.changeOwner}</span>
                      : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell className="overflow-hidden border-r">
                    {c.crCategory
                      ? <span className="block truncate" title={c.crCategory}>{c.crCategory}</span>
                      : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell className="overflow-hidden border-r">
                    {c.priority
                      ? <Badge variant={crPriorityVariant(c.priority)} className="max-w-full truncate" title={c.priority}>{c.priority}</Badge>
                      : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell className="overflow-hidden border-r">
                    {c.stage
                      ? <span className="inline-block max-w-full truncate rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary" title={c.stage}>{c.stage}</span>
                      : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell className="overflow-hidden border-r">
                    {appr ? (
                      <span className={`inline-block max-w-full truncate rounded-full border px-2 py-0.5 text-xs font-medium ${appr.cls}`} title={appr.label}>
                        {appr.label}
                      </span>
                    ) : (
                      <Badge variant={crStatusVariant(c.status)} className="max-w-full truncate" title={c.status}>{c.status}</Badge>
                    )}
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
