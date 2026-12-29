import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlignLeft, Building2, Check, ChevronLeft, ChevronRight, CircleDot, Download, GitBranch, Hash, History, Layers, PlusCircle, Search, Server, User, X,
  type LucideIcon,
} from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { useTrInvalidate } from './trQueries';
import api from '../../lib/api';
import { blobErrorMessage, downloadFilePost } from '../../lib/download';
import { useDateFormat } from '@/lib/dateFormat';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { DEPLOYMENT_MODELS, deploymentModelLabel } from '@/components/DeploymentModelChoice';
import { AddTrForm, TrHistoryDialog, TrPill, TrRowActions, type TrRow } from './TrParts';
import { Combobox } from '@/components/ui/combobox';
import { HardHat } from 'lucide-react';
import { TR_STATUS_LABELS, TR_STATUS_ORDER, TR_TILE, trTypeLabel, type TrStatusOrPending } from './transportMeta';
import ScreenHelp from '@/components/ScreenHelp';

const PAGE_SIZE = 25;

/** A column heading: its icon, then its label (copied per page, as the list screens do). */
function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}

/**
 * TR Review (client request): every Transport Request on SAP S/4HANA ticket
 * tasks and Change Request implementation tasks, with a "TR pending" row for
 * each task marked TR required that has none yet. Each TR moves DEV → Released →
 * QA → QA passed → PRD, a step at a time, by whoever that step belongs to —
 * the server says which moves the viewer may make (`moves`).
 */
export default function TransportReviewPage({ side = 'provider' }: {
  /**
   * `customer` — the client's Customer admin (client request: the provider's
   * screen, like the CR screens): their company's TRs only, read-only except
   * Approve / Reject on those awaiting them.
   */
  side?: 'provider' | 'customer';
}) {
  const customer = side === 'customer';
  const { fmtDateTime } = useDateFormat();
  const invalidate = useTrInvalidate();
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [deciding, setDeciding] = useState<{ ids: string[]; approve: boolean } | null>(null);
  const [historyOf, setHistoryOf] = useState<TrRow | null>(null);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<TrStatusOrPending | 'all'>('all');
  const [source, setSource] = useState<'all' | 'TICKET_TASK' | 'CR_TASK' | 'TICKET'>('all');
  const [client, setClient] = useState('all');
  const [deploy, setDeploy] = useState('all');
  const [page, setPage] = useState(1);
  const [addFor, setAddFor] = useState<TrRow | null>(null);

  const { data, isLoading } = useQuery<{ rows: TrRow[]; basisConfigured?: boolean }>({
    queryKey: ['transports', side],
    queryFn: async () => (await api.get(customer ? '/api/my-transports' : '/api/transports')).data,
  });
  const rows = data?.rows ?? [];
  const clients = [...new Set(rows.map((r) => r.clientName).filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b));

  const term = search.trim().toLowerCase();
  // Everything but the status — the tiles count over this, so a tile's figure is the list it opens.
  const scoped = rows.filter((r) =>
    (source === 'all' || r.task.kind === source)
    && (client === 'all' || r.clientName === client)
    && (deploy === 'all' || r.deploymentModel === deploy)
    && (!term || [r.trNumber, r.description, r.source.number, r.source.title, r.task.title, r.task.assigneeName, r.agentName, r.clientName]
      .some((v) => (v ?? '').toLowerCase().includes(term))));
  const filtered = scoped.filter((r) => status === 'all' || r.status === status);
  const count = (s: TrStatusOrPending) => scoped.filter((r) => r.status === s).length;

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const paged = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPage(1); };

  const sourceLink = (r: TrRow) => (r.task.kind === 'CR_TASK'
    ? `/${customer ? 'my-change-requests' : 'change-requests'}/${r.source.id}`
    : `/tickets/${r.source.id}${customer || r.task.kind === 'TICKET' ? '' : '?tab=tasks'}`);
  // The customer's tiles: no "TR pending" — that is the provider's own to-do.
  const tileStatuses = customer ? TR_STATUS_ORDER.filter((s) => s !== 'PENDING') : TR_STATUS_ORDER;
  const decidable = paged.filter((r) => r.canDecide);
  const tickedRows = rows.filter((r) => ticked.has(r.id) && r.canDecide);
  const toggle = (id: string, on: boolean) => setTicked((t) => { const n = new Set(t); if (on) n.add(id); else n.delete(id); return n; });
  // Provider: TR no · Source · Task · Client · Deployment · Consultant · Basis · Type · Status · actions.
  // Customer: tick · TR no · Source · Task · Agent · Deployment · Type · Status · actions — the agent is the
  // ticket's (or the CR's functional agent), never the task's consultant or Basis (client request).
  const cols = customer ? 9 : 10;
  // The export, both sides: exactly the rows the filters show — the provider's
  // "TR pending" rows included (the customer's list has none).
  const exportSheet = useMutation({
    mutationFn: () => downloadFilePost(customer ? '/api/my-transports/export' : '/api/transports/export',
      { ids: (customer ? filtered.filter((r) => !r.pending) : filtered).map((r) => r.id) }, 'tr-review.xlsx'),
    onError: async (e) => toast.error(await blobErrorMessage(e, 'Could not export the TRs')),
  });
  // The TR's Basis consultant: an Admin or the starred Basis lead hands it on (client request).
  const setBasis = useMutation({
    mutationFn: (v: { id: string; userId: string }) => api.post(`/api/transports/${v.id}/basis`, { userId: v.userId }),
    onSuccess: () => { invalidate(); toast.success('Basis consultant assigned'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not assign the Basis consultant'),
  });

  return (
    <div>
      <div className="mb-6 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-foreground">TR Review</h1>
        <ScreenHelp />
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        {(['all', ...tileStatuses] as const).map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => reset(setStatus)(status === s && s !== 'all' ? 'all' : s)}
            className={cn('min-w-24 rounded-lg border px-4 py-3 text-left transition-colors hover:bg-muted/40',
              status === s && 'ring-2 ring-primary ring-offset-1 ring-offset-background')}
          >
            <div className={cn('text-2xl font-bold', s === 'all' ? 'text-foreground' : TR_TILE[s])}>{s === 'all' ? scoped.length : count(s)}</div>
            <div className="text-xs text-muted-foreground">{s === 'all' ? 'All' : TR_STATUS_LABELS[s]}</div>
          </button>
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="relative w-full min-w-44 max-w-xs sm:w-auto sm:flex-1">
          <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => reset(setSearch)(e.target.value)} placeholder="Filter by TR no, ticket, CR, task, consultant..." className="pl-8" />
        </div>
        <Select value={source} onValueChange={(v) => { if (v) reset(setSource)(v as typeof source); }}>
          <SelectTrigger className="w-40"><SelectValue placeholder="All sources" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All sources</SelectItem>
            <SelectItem value="TICKET">Tickets (raised on the ticket)</SelectItem>
            <SelectItem value="TICKET_TASK">Ticket tasks</SelectItem>
            <SelectItem value="CR_TASK">Implementation tasks</SelectItem>
          </SelectContent>
        </Select>
        {/* A customer sees their own company only. */}
        {!customer && (
          <Select value={client} onValueChange={(v) => { if (v) reset(setClient)(v); }}>
            <SelectTrigger className="w-40"><SelectValue placeholder="All clients" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All clients</SelectItem>
              {clients.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <Select value={deploy} onValueChange={(v) => { if (v) reset(setDeploy)(v); }}>
          <SelectTrigger className="w-48"><SelectValue placeholder="All deployment models" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All deployment models</SelectItem>
            {DEPLOYMENT_MODELS.map((d) => <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <span className="text-sm whitespace-nowrap text-muted-foreground">{filtered.length} of {rows.length}</span>
        <Button variant="outline" className="shrink-0" disabled={exportSheet.isPending || filtered.length === 0} onClick={() => exportSheet.mutate()}>
          <Download className="size-4" /> {exportSheet.isPending ? 'Exporting…' : 'Export'}
        </Button>
        {customer && tickedRows.length > 0 && (
          <div className="ml-auto flex items-center gap-2">
            <span className="text-sm font-medium text-foreground">{tickedRows.length} selected</span>
            <Button size="sm" variant="outline" className="text-emerald-700 hover:text-emerald-700 dark:text-emerald-400"
              onClick={() => setDeciding({ ids: tickedRows.map((r) => r.id), approve: true })}>
              <Check className="size-4" /> Approve
            </Button>
            <Button size="sm" variant="outline" className="text-destructive hover:text-destructive"
              onClick={() => setDeciding({ ids: tickedRows.map((r) => r.id), approve: false })}>
              <X className="size-4" /> Reject
            </Button>
          </div>
        )}
      </div>

      {!customer && data && !data.basisConfigured && (
        <p className="mb-3 text-sm text-muted-foreground">
          No “basis” technical assistance category exists yet, so only Admins can import TRs to QA and PRD.
        </p>
      )}

      {isLoading ? (
        <p className="text-muted-foreground">Loading...</p>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/50 hover:bg-muted/50">
                  {customer && (
                    <TableHead className="w-px border-r">
                      <Checkbox aria-label="Select every TR awaiting you on this page" disabled={!decidable.length}
                        checked={decidable.length > 0 && decidable.every((r) => ticked.has(r.id))}
                        onCheckedChange={(v) => setTicked((t) => { const n = new Set(t); for (const r of decidable) { if (v === true) n.add(r.id); else n.delete(r.id); } return n; })} />
                    </TableHead>
                  )}
                  <TableHead className="border-r"><HeadLabel icon={Hash}>TR no</HeadLabel></TableHead>
                  <TableHead className="border-r"><HeadLabel icon={GitBranch}>Source</HeadLabel></TableHead>
                  <TableHead className="w-full border-r"><HeadLabel icon={AlignLeft}>Task</HeadLabel></TableHead>
                  {customer && <TableHead className="border-r"><HeadLabel icon={User}>Agent</HeadLabel></TableHead>}
                  {!customer && <TableHead className="border-r"><HeadLabel icon={Building2}>Client</HeadLabel></TableHead>}
                  <TableHead className="border-r"><HeadLabel icon={Server}>Deployment</HeadLabel></TableHead>
                  {!customer && <TableHead className="border-r"><HeadLabel icon={User}>Consultant</HeadLabel></TableHead>}
                  {!customer && <TableHead className="border-r"><HeadLabel icon={HardHat}>Basis</HeadLabel></TableHead>}
                  <TableHead className="border-r"><HeadLabel icon={Layers}>Type</HeadLabel></TableHead>
                  <TableHead className="border-r"><HeadLabel icon={CircleDot}>Status</HeadLabel></TableHead>
                  <TableHead className="w-px" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {paged.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={cols} className="text-center text-muted-foreground">
                      {rows.length ? 'No TRs match your filters.'
                        : customer ? 'No Transport Requests for your company yet.' : 'No Transport Requests yet — mark an S/4HANA task TR required to start.'}
                    </TableCell>
                  </TableRow>
                ) : paged.map((r) => (
                  <TableRow key={r.id}>
                    {customer && (
                      <TableCell className="w-px border-r">
                        {r.canDecide && <Checkbox aria-label={`Select ${r.trNumber}`} checked={ticked.has(r.id)} onCheckedChange={(v) => toggle(r.id, v === true)} />}
                      </TableCell>
                    )}
                    <TableCell className="border-r whitespace-nowrap">
                      {r.trNumber
                        ? <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{r.trNumber}</code>
                        : <span className="text-muted-foreground">—</span>}
                    </TableCell>
                    <TableCell className="border-r whitespace-nowrap">
                      <Link to={sourceLink(r)} className="text-primary hover:underline" title={r.source.title}>{r.task.kind === 'TICKET' ? r.source.number : `${r.source.number} / ${r.task.code}`}</Link>
                      <span className="ml-1.5 rounded border px-1 text-[10px] font-semibold text-muted-foreground">{r.task.kind === 'CR_TASK' ? 'CR' : 'Ticket'}</span>
                    </TableCell>
                    <TableCell className="w-full border-r">
                      {r.task.kind === 'TICKET'
                        ? <span className="block max-w-60 truncate text-muted-foreground" title={r.task.title}>Raised on the ticket</span>
                        : <span className="block max-w-60 truncate text-foreground" title={r.task.title}>{r.task.title}</span>}
                      {r.description && <span className="block max-w-60 truncate text-xs text-muted-foreground" title={r.description}>{r.description}</span>}
                    </TableCell>
                    {customer && <TableCell className="border-r"><span className="block max-w-40 truncate" title={r.agentName ?? ''}>{r.agentName ?? <span className="text-muted-foreground">Unassigned</span>}</span></TableCell>}
                    {!customer && <TableCell className="border-r"><span className="block max-w-32 truncate" title={r.clientName ?? ''}>{r.clientName ?? <span className="text-muted-foreground">Internal</span>}</span></TableCell>}
                    <TableCell className="border-r whitespace-nowrap">{deploymentModelLabel(r.deploymentModel) ?? <span className="text-muted-foreground">—</span>}</TableCell>
                    {!customer && <TableCell className="border-r"><span className="block max-w-32 truncate" title={r.task.assigneeName ?? ''}>{r.task.assigneeName ?? <span className="text-muted-foreground">Unassigned</span>}</span></TableCell>}
                    {!customer && (
                      <TableCell className="border-r">
                        {r.canReassignBasis ? (
                            <Combobox bare size="sm" className="w-40" value={r.basis?.userId ?? ''} placeholder="No Basis team" maxRows={6}
                              options={r.basisTeam.map((u) => ({ value: u.id, label: u.name ?? 'Unknown' }))}
                              disabled={setBasis.isPending}
                              onChange={(v) => { if (v && v !== r.basis?.userId) setBasis.mutate({ id: r.id, userId: v }); }} />
                          ) : r.basis
                            ? <span className="block max-w-32 truncate" title={r.basis.name ?? ''}>{r.basis.name}</span>
                            : <span className="text-muted-foreground" title="No Basis team is set up for this client product">—</span>}
                      </TableCell>
                    )}
                    <TableCell className="border-r whitespace-nowrap">{r.trType ? trTypeLabel(r.trType) : <span className="text-muted-foreground">—</span>}</TableCell>
                    {/* When it last moved sits under the status (no column of its own). */}
                    <TableCell className="border-r">
                      <TrPill status={r.status} />
                      {r.statusChangedAt && <span className="mt-1 block text-xs whitespace-nowrap text-muted-foreground">{fmtDateTime(r.statusChangedAt)}</span>}
                    </TableCell>
                    <TableCell className="w-px whitespace-nowrap">
                      {customer ? (
                        <div className="flex items-center justify-end">
                          {r.canDecide && (
                            <>
                              <Button size="icon" variant="ghost" className="size-8 text-emerald-700 dark:text-emerald-400" title={r.status === 'QA_APPROVAL' ? 'Approve — the Basis team can then import it to QA' : 'Approve — the Basis team can then import it to production'}
                                onClick={() => setDeciding({ ids: [r.id], approve: true })}><Check className="size-4" /></Button>
                              <Button size="icon" variant="ghost" className="size-8 text-destructive hover:text-destructive" title="Reject — the TR ends as Rejected; the consultant raises a new one"
                                onClick={() => setDeciding({ ids: [r.id], approve: false })}><X className="size-4" /></Button>
                            </>
                          )}
                          <Button size="icon" variant="ghost" className="size-8" title="Status history" onClick={() => setHistoryOf(r)}><History className="size-4" /></Button>
                        </div>
                      ) : r.pending ? (
                        <div className="flex justify-end">
                          <Button size="icon" variant="ghost" className="size-8 disabled:opacity-40" disabled={!r.canAdd}
                            title={r.canAdd ? 'Add the TR' : 'Added by the task’s consultant, its functional side or an Admin'}
                            onClick={() => setAddFor(r)}>
                            <PlusCircle className="size-4" />
                          </Button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-end">
                          {/* Several TRs per task or ticket (client request): add another beside this one. */}
                          {r.canAdd && (
                            <Button size="icon" variant="ghost" className="size-8" onClick={() => setAddFor(r)}
                              title={`Add another TR to ${r.task.kind === 'TICKET' ? r.source.number : `${r.source.number} / ${r.task.code}`}`}>
                              <PlusCircle className="size-4" />
                            </Button>
                          )}
                          <TrRowActions row={r} />
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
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

      <p className="mt-3 text-xs text-muted-foreground">
        {customer
          ? 'A TR waits for your approval twice: once it is released, before it is imported to your QA system, and once it has passed testing in QA, before it is imported to your production system. Rejecting ends the TR as Rejected, with your reason; the consultant raises a new TR for the fix.'
          : 'Path: Created (DEV) → Released → (Awaiting customer approval (QA) → Customer approved (QA), where the client approves TRs) → Imported to QA → QA passed → (Awaiting customer approval (PRD) → Customer approved (PRD)) → Imported to PRD. QA failed and a customer rejection (before QA or before production) end the TR as Rejected — final, like Cancelled; raise a new TR for the fix. TRs are raised on a task (several per task) or on the ticket itself, and their status is moved here only. The consultant releases, the Basis team imports to QA and PRD, the functional consultant records the QA result; an Admin may make any move but the customer’s approval.'}
      </p>

      {deciding && (
        <DecideDialog ids={deciding.ids} approve={deciding.approve} rows={rows}
          onClose={() => setDeciding(null)}
          onDone={() => { invalidate(); setTicked(new Set()); setDeciding(null); }} />
      )}
      {historyOf && <TrHistoryDialog row={historyOf} onClose={() => setHistoryOf(null)} />}

      {addFor && (
        <Dialog open onOpenChange={(o) => !o && setAddFor(null)}>
          <DialogContent className="sm:max-w-2xl">
            <DialogHeader><DialogTitle>Add TR · {addFor.task.kind === 'TICKET' ? `${addFor.source.number} (on the ticket)` : `${addFor.source.number} / ${addFor.task.code} ${addFor.task.title}`}</DialogTitle></DialogHeader>
            <AddTrForm kind={addFor.task.kind} taskId={addFor.task.id} onAdded={() => setAddFor(null)} />
            <DialogFooter><Button variant="outline" onClick={() => setAddFor(null)}>Close</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

/** The Customer admin's Approve / Reject on one or more TRs. A rejection says why. */
function DecideDialog({ ids, approve, rows, onClose, onDone }: {
  ids: string[]; approve: boolean; rows: TrRow[]; onClose: () => void; onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const picked = rows.filter((r) => ids.includes(r.id));
  const names = picked.map((r) => r.trNumber).join(', ');
  // Which approval: before QA, before production, or (several ticked) a mix of both.
  const stages = new Set(picked.map((r) => (r.status === 'QA_APPROVAL' ? 'QA' : 'PRD')));
  const target = stages.size > 1 ? 'your QA or production system' : stages.has('QA') ? 'your QA system' : 'your production system';
  const m = useMutation({
    mutationFn: () => api.post('/api/my-transports/decide', { ids, decision: approve ? 'APPROVE' : 'REJECT', reason: reason.trim() || undefined }),
    onSuccess: () => { toast.success(`${names} ${approve ? 'approved' : 'rejected'}`); onDone(); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not save your decision'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{approve ? 'Approve' : 'Reject'} {ids.length === 1 ? names : `${ids.length} TRs`}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {approve
              ? `${names} will be imported to ${target} by our Basis team.`
              : `${names} ends as Rejected — the consultant raises a new TR for the fix.`}
          </p>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">
              {approve ? 'Comment' : 'Reason'} {approve ? <span className="font-normal text-muted-foreground">(optional)</span> : <span className="text-destructive">*</span>}
            </label>
            <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={approve ? '' : `Why the TR should not go to ${target.replace('your ', '')}`} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant={approve ? 'default' : 'destructive'} disabled={m.isPending || (!approve && !reason.trim())} onClick={() => m.mutate()}>
            {m.isPending ? 'Saving…' : approve ? 'Approve' : 'Reject'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
