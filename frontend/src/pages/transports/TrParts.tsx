import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowRightCircle, History, Plus } from 'lucide-react';
import api from '../../lib/api';
import { useDateFormat } from '@/lib/dateFormat';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTrInvalidate } from './trQueries';
import { TR_FINAL, TR_REMARKS_REQUIRED, TR_TYPES, trLabel, trPill, type TrStatus, type TrTaskKind } from './transportMeta';

/** One row as `GET api/transports` and `GET api/transports/task` return it. */
export interface TrRow {
  id: string;
  pending: boolean;
  trNumber: string | null;
  trType: string | null;
  description: string | null;
  status: string;
  statusChangedAt: string | null;
  createdByName: string | null;
  createdAt: string | null;
  events: { id: string; fromStatus: string | null; toStatus: string; remarks: string | null; actorName: string | null; at: string }[];
  task: { kind: TrTaskKind; id: string; code: string; title: string; status: string; assigneeName: string | null };
  source: { id: string; number: string; title: string };
  clientName: string | null;
  productName: string | null;
  deploymentModel: string | null;
  /** The customer's list only: the ticket's assigned agent (a CR's functional agent). */
  agentName?: string | null;
  /** The status moves this viewer may make (the server's answer). */
  moves: TrStatus[];
  /** The viewer may add a TR to this row's task or ticket (a "TR pending" row, or another TR beside this one). */
  canAdd: boolean;
  /** The client product needs the customer's approval before QA and before PRD. */
  approvalRequired: boolean;
  /** The customer's own list: Approve / Reject is open on this TR. */
  canDecide: boolean;
  /** The TR's Basis consultant (the starred Basis lead by default). */
  basis: { userId: string; name: string | null } | null;
  /** The client product's Basis team, starred lead first — who it may be handed to. */
  basisTeam: { id: string; name: string | null }[];
  /** An Admin or the starred Basis lead may reassign it. */
  canReassignBasis: boolean;
}

export function TrPill({ status }: { status: string }) {
  return <span className={`rounded px-1.5 py-0.5 text-xs font-bold whitespace-nowrap uppercase ${trPill(status)}`}>{trLabel(status)}</span>;
}

/** Move status · Status history — the row actions, on TR Review and in a task's list. */
export function TrRowActions({ row }: { row: TrRow }) {
  const [moving, setMoving] = useState(false);
  const [history, setHistory] = useState(false);
  if (row.pending) return null;
  const title = row.moves.length ? 'Move status' : row.status === 'REJECTED'
    ? 'Rejected — final. Raise a new TR for the fix' : TR_FINAL.includes(row.status)
      ? 'Nothing further — this TR is settled' : 'The next step is someone else’s';
  return (
    <div className="flex items-center justify-end">
      <Button size="icon" variant="ghost" className="size-8 disabled:opacity-40" title={title} disabled={!row.moves.length} onClick={() => setMoving(true)}>
        <ArrowRightCircle className="size-4" />
      </Button>
      <Button size="icon" variant="ghost" className="size-8" title="Status history" onClick={() => setHistory(true)}>
        <History className="size-4" />
      </Button>
      {moving && <MoveTrDialog row={row} onClose={() => setMoving(false)} />}
      {history && <TrHistoryDialog row={row} onClose={() => setHistory(false)} />}
    </div>
  );
}

export function MoveTrDialog({ row, onClose }: { row: TrRow; onClose: () => void }) {
  const invalidate = useTrInvalidate();
  const [to, setTo] = useState<TrStatus>(row.moves[0]);
  const [remarks, setRemarks] = useState('');
  const needsRemarks = TR_REMARKS_REQUIRED.includes(to);
  const m = useMutation({
    mutationFn: () => api.post(`/api/transports/${row.id}/move`, { status: to, remarks: remarks.trim() || undefined }),
    // The server may take it a step further (Released / QA passed → Awaiting customer approval).
    onSuccess: (res) => { invalidate(); toast.success(`${row.trNumber} → ${trLabel(res.data?.status ?? to)}`); onClose(); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not move the TR'),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Move {row.trNumber}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {row.source.number} / {row.task.code} · now <TrPill status={row.status} />
          </p>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">New status</label>
            <Select value={to} onValueChange={(v) => { if (v) setTo(v as TrStatus); }}>
              <SelectTrigger className="w-full"><SelectValue placeholder="Pick a status" /></SelectTrigger>
              <SelectContent>{row.moves.map((s) => <SelectItem key={s} value={s}>{s === 'REJECTED' ? 'Rejected (QA failed)' : trLabel(s)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Remarks {needsRemarks ? <span className="text-destructive">*</span> : <span className="font-normal text-muted-foreground">(optional)</span>}</label>
            <Textarea rows={3} value={remarks} onChange={(e) => setRemarks(e.target.value)}
              placeholder={to === 'REJECTED' ? 'What failed in testing' : to === 'CANCELLED' ? 'Why the TR is dropped' : ''} />
          </div>
          {to === 'REJECTED' && (
            <p className="text-xs text-muted-foreground">Rejected is final — it does not go back to DEV. The consultant raises a new TR for the fix.</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={m.isPending || (needsRemarks && !remarks.trim())} onClick={() => m.mutate()}>{m.isPending ? 'Moving…' : 'Move'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function TrHistoryDialog({ row, onClose }: { row: TrRow; onClose: () => void }) {
  const { fmtDateTime } = useDateFormat();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>Status history · {row.trNumber}</DialogTitle></DialogHeader>
        <ol className="divide-y rounded-lg border">
          {row.events.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
              <TrPill status={e.toStatus} />
              <span className="text-foreground">{e.actorName ?? '—'}</span>
              <span className="text-muted-foreground">{fmtDateTime(e.at)}</span>
              {e.remarks && <span className="basis-full text-xs text-muted-foreground">“{e.remarks}”</span>}
            </li>
          ))}
        </ol>
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** TR number · type · description · Add TR — one row, for a task marked TR required. */
export function AddTrForm({ kind, taskId, onAdded }: { kind: TrTaskKind; taskId: string; onAdded?: () => void }) {
  const invalidate = useTrInvalidate();
  const [no, setNo] = useState('');
  const [type, setType] = useState<string>('WORKBENCH');
  const [desc, setDesc] = useState('');
  const m = useMutation({
    mutationFn: () => api.post('/api/transports', { taskKind: kind, taskId, trNumber: no.trim(), trType: type, description: desc.trim() || undefined }),
    onSuccess: () => { invalidate(); toast.success(`${no.trim().toUpperCase()} added as Created (DEV)`); setNo(''); setDesc(''); onAdded?.(); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not add the TR'),
  });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input className="w-44 font-mono uppercase placeholder:font-sans placeholder:normal-case" value={no} onChange={(e) => setNo(e.target.value)} placeholder="TR number e.g. S4DK900150" maxLength={20} />
      <Select value={type} onValueChange={(v) => { if (v) setType(v); }}>
        <SelectTrigger className="w-36"><SelectValue placeholder="Type" /></SelectTrigger>
        <SelectContent>{TR_TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}</SelectContent>
      </Select>
      <Input className="min-w-40 flex-1" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="Short description" maxLength={500} />
      <Button size="sm" disabled={!no.trim() || m.isPending} onClick={() => m.mutate()}>
        <Plus className="size-4" /> {m.isPending ? 'Adding…' : 'Add TR'}
      </Button>
    </div>
  );
}
