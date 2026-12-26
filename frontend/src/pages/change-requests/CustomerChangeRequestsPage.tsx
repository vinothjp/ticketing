import { useMemo, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import FreshOnNavigate from '@/lib/FreshOnNavigate';
import { useSyncListParams } from '@/lib/listState';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlignLeft, ChevronLeft, ChevronRight, Hash, Milestone, Plus, Search, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { CR_TILE_TONE, stagesFor, type CrTileTone } from './changeRequestMeta';
import { monthKey, monthLabel } from '../tickets/ticketHelpers';
import api from '../../lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { INACTIVE_CLIENT_HINT, useClientInactive } from '@/lib/clientStatus';
import ScreenHelp from '@/components/ScreenHelp';

const PAGE_SIZE = 10;

/** A column heading: its icon, then its label (copied per page, as the list screens do). */
function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}

interface CR {
  id: string;
  crNumber: string;
  title: string;
  description?: string | null;
  priority?: string | null;
  approvalStatus: 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED';
  approvalReason?: string | null;
  billing?: string | null;
  approvals?: { status: string; kind: string }[];
  createdByName?: string | null;
  createdAt: string;
  stage?: string | null;
}

// A clickable summary tile that filters the list.
function StatCard({ label, value, active, onClick, tone }: { label: string; value: number; active: boolean; onClick: () => void; tone: CrTileTone }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn('min-w-28 rounded-lg border px-4 py-3 text-left transition-colors', CR_TILE_TONE[tone].tile,
        active && 'ring-2 ring-primary ring-offset-1 ring-offset-background')}
    >
      <div className={cn('text-2xl font-bold', CR_TILE_TONE[tone].value)}>{value}</div>
      <div className="text-xs text-muted-foreground">{label}</div>
    </button>
  );
}

// Search, filters and page live in the address (useSyncListParams), so coming
// back from a CR restores them.
export default function CustomerChangeRequestsPage() {
  return <FreshOnNavigate><CustomerChangeRequests /></FreshOnNavigate>;
}

const STATE_FILTERS = ['all', 'NONE', 'PENDING', 'APPROVED', 'REJECTED'] as const;

function CustomerChangeRequests() {
  const [params] = useSearchParams();
  const clientInactive = useClientInactive();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [rejectFor, setRejectFor] = useState<CR | null>(null);
  const [reason, setReason] = useState('');
  const [filter, setFilter] = useState<(typeof STATE_FILTERS)[number]>(() => {
    const v = params.get('tile') as (typeof STATE_FILTERS)[number];
    return STATE_FILTERS.includes(v) ? v : 'all';
  });

  const { data: crs = [], isLoading } = useQuery<CR[]>({
    queryKey: ['my-change-requests'],
    queryFn: async () => (await api.get('/api/my-change-requests')).data,
  });
  // Where each CR stands for the customer: a commercial approval waiting on
  // them reads as awaiting; a free one, or one whose amount they approved, as approved.
  const stateOf = (cr: CR): CR['approvalStatus'] => {
    const ap = cr.approvals ?? [];
    if (ap.some((a) => a.status === 'PENDING')) return 'PENDING';
    if (cr.billing === 'FREE' || ap.some((a) => a.kind === 'QUOTE' && a.status === 'APPROVED')) return 'APPROVED';
    if (cr.billing && ap[0]?.status === 'REJECTED') return 'REJECTED';
    return cr.billing ? 'NONE' : cr.approvalStatus;
  };
  const counts = useMemo(() => {
    const c = { total: crs.length, NONE: 0, PENDING: 0, APPROVED: 0, REJECTED: 0 } as Record<string, number>;
    for (const cr of crs) { const s = stateOf(cr); c[s] = (c[s] ?? 0) + 1; }
    return c;
  }, [crs]); // eslint-disable-line react-hooks/exhaustive-deps
  // The provider's list layout (client request), less Client and Functional agent.
  // A dashboard tile opens this list on one stage and month (?stage=&month=).
  const [search, setSearch] = useState(() => params.get('q') ?? '');
  const [stageFilter, setStageFilter] = useState(() => params.get('stage') || 'all');
  const [monthFilter, setMonthFilter] = useState(() => (/^\d{4}-\d{2}$/.test(params.get('month') ?? '') ? params.get('month')! : 'all'));
  const [page, setPage] = useState(() => Math.max(1, Number(params.get('page')) || 1));
  // Any filter change starts again from the first page.
  const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1); };
  const stageOpts = stagesFor(null);
  const monthOptions = Array.from(new Set([monthKey(new Date()), ...crs.map((c) => monthKey(new Date(c.createdAt)))])).sort().reverse();
  const term = search.trim().toLowerCase();
  const visible = (filter === 'all' ? crs : crs.filter((cr) => stateOf(cr) === filter))
    .filter((cr) => !term || cr.crNumber.toLowerCase().includes(term) || cr.title.toLowerCase().includes(term))
    .filter((cr) => stageFilter === 'all' || (cr.stage ?? 'Submission') === stageFilter)
    .filter((cr) => monthFilter === 'all' || monthKey(new Date(cr.createdAt)) === monthFilter);
  const totalPages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const paged = visible.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  useSyncListParams(
    { q: search.trim() ? search : '', tile: filter, stage: stageFilter, month: monthFilter, page: isLoading ? page : currentPage },
    { tile: 'all', stage: 'all', month: 'all', page: 1 },
  );
  // An older CR (sent for approval before the commercial flow) is decided from the list.
  const decides = (cr: CR) => cr.approvalStatus === 'PENDING' && !cr.billing;
  const showActions = paged.some(decides);
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['my-change-requests'] });
    qc.invalidateQueries({ queryKey: ['notifications'] });
  };

  const approve = useMutation({
    mutationFn: (id: string) => api.post(`/api/my-change-requests/${id}/approve`),
    onSuccess: () => { invalidate(); toast.success('Change request approved'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error'),
  });
  const reject = useMutation({
    mutationFn: (v: { id: string; reason: string }) => api.post(`/api/my-change-requests/${v.id}/reject`, { reason: v.reason }),
    onSuccess: () => { invalidate(); setRejectFor(null); setReason(''); toast.success('Change request rejected'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error'),
  });

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Change Request</h1>
          <p className="text-sm text-muted-foreground">Raise a change request, and review and approve the ones sent to you.</p>
        </div>
        <div className="flex items-center gap-2">
          <ScreenHelp />
          {clientInactive ? (
            // A disabled button swallows hover, so the hint sits on a wrapper.
            <span title={INACTIVE_CLIENT_HINT} className="cursor-not-allowed">
              <Button disabled><Plus className="size-4" /> New change request</Button>
            </span>
          ) : (
            <Button onClick={() => navigate('/my-change-requests/new')}>
              <Plus className="size-4" /> New change request
            </Button>
          )}
        </div>
      </div>

      {/* Summary tiles (click to filter) */}
      <div className="mb-6 flex flex-wrap gap-3">
        <StatCard label="Total" tone="indigo" value={counts.total} active={filter === 'all'} onClick={() => reset(setFilter)('all')} />
        <StatCard label="With provider" tone="blue" value={counts.NONE} active={filter === 'NONE'} onClick={() => reset(setFilter)('NONE')} />
        <StatCard label="Awaiting approval" tone="amber" value={counts.PENDING} active={filter === 'PENDING'} onClick={() => reset(setFilter)('PENDING')} />
        <StatCard label="Approved" tone="green" value={counts.APPROVED} active={filter === 'APPROVED'} onClick={() => reset(setFilter)('APPROVED')} />
        <StatCard label="Rejected" tone="red" value={counts.REJECTED} active={filter === 'REJECTED'} onClick={() => reset(setFilter)('REJECTED')} />
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-xs">
          <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => reset(setSearch)(e.target.value)} placeholder="Filter by number or title..." className="pl-8" />
        </div>
        <Select value={stageFilter} onValueChange={reset(setStageFilter)}>
          <SelectTrigger className="w-44"><SelectValue placeholder="All Stages" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Stages</SelectItem>
            {stageOpts.map((st) => <SelectItem key={st} value={st}>{st}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={monthFilter} onValueChange={reset(setMonthFilter)}>
          <SelectTrigger className="w-44"><SelectValue placeholder="All months" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All months</SelectItem>
            {monthOptions.map((m) => <SelectItem key={m} value={m}>{monthLabel(m)}</SelectItem>)}
          </SelectContent>
        </Select>
        <span className="text-sm text-muted-foreground">
          {visible.length} change request{visible.length === 1 ? '' : 's'}
        </span>
      </div>

      {isLoading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <Table className="table-fixed">
            <TableHeader>
              <TableRow className="bg-muted/50 hover:bg-muted/50">
                <TableHead className="w-[16%] overflow-hidden border-r"><HeadLabel icon={Hash}>CR no</HeadLabel></TableHead>
                <TableHead className="overflow-hidden border-r"><HeadLabel icon={AlignLeft}>Title</HeadLabel></TableHead>
                <TableHead className={cn('w-[20%] overflow-hidden', showActions && 'border-r')}><HeadLabel icon={Milestone}>Stage</HeadLabel></TableHead>
                {showActions && <TableHead className="w-48" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {paged.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={showActions ? 4 : 3} className="text-center text-muted-foreground">
                    {crs.length === 0 ? 'No change requests yet.' : 'No change requests match your filters.'}
                  </TableCell>
                </TableRow>
              ) : paged.map((cr) => (
                <TableRow key={cr.id} className="cursor-pointer" onClick={() => navigate(`/my-change-requests/${cr.id}`)}>
                  <TableCell className="overflow-hidden border-r">
                    <code className="block truncate rounded bg-muted px-1.5 py-0.5 text-xs" title={cr.crNumber}>{cr.crNumber}</code>
                  </TableCell>
                  <TableCell className="overflow-hidden border-r font-medium text-foreground">
                    <span className="block truncate" title={cr.title}>{cr.title}</span>
                  </TableCell>
                  <TableCell className={cn('overflow-hidden', showActions && 'border-r')}>
                    <span className="inline-block max-w-full truncate rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary" title={cr.stage ?? 'Submission'}>
                      {cr.stage ?? 'Submission'}
                    </span>
                  </TableCell>
                  {showActions && (
                    <TableCell className="whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      {decides(cr) && (
                        <div className="flex justify-end gap-2">
                          <Button size="sm" variant="outline" onClick={() => { setRejectFor(cr); setReason(''); }}>Reject</Button>
                          <Button size="sm" onClick={() => approve.mutate(cr.id)} disabled={approve.isPending}>Approve</Button>
                        </div>
                      )}
                    </TableCell>
                  )}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t px-4 py-3">
              <span className="text-sm text-muted-foreground">Page {currentPage} of {totalPages}</span>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft className="size-4" /> Prev</Button>
                <Button variant="outline" size="sm" disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}>Next <ChevronRight className="size-4" /></Button>
              </div>
            </div>
          )}
        </div>
      )}

      <Dialog open={!!rejectFor} onOpenChange={(o) => !o && setRejectFor(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Reject change request</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">The provider will be notified with your reason.</p>
          <Textarea rows={4} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this change request being rejected?" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectFor(null)}>Cancel</Button>
            <Button variant="destructive" disabled={!reason.trim() || reject.isPending}
              onClick={() => rejectFor && reject.mutate({ id: rejectFor.id, reason: reason.trim() })}>
              Reject &amp; notify
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
