import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

/** One reopen of a CR task or UAT defect, as the server returns it. */
export interface ReopenEntry { reason: string; actorName?: string | null; createdAt: string }

/**
 * Taking a Completed task or a Fixed defect back to work asks why (client
 * request). Save sends the move with the reason; the server refuses it without.
 */
export default function ReopenReasonDialog({ title, onClose, save, onSaved, onError }: {
  title: string; onClose: () => void;
  save: (reason: string) => Promise<unknown>; onSaved: () => void; onError: (e: any) => void;
}) {
  const [reason, setReason] = useState('');
  const m = useMutation({ mutationFn: () => save(reason.trim()), onSuccess: onSaved, onError });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Why is it being reopened? <span className="text-destructive">*</span></label>
          <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. The fix failed on retest" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!reason.trim() || m.isPending} onClick={() => m.mutate()}>{m.isPending ? 'Saving…' : 'Reopen'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Time entries and reopens in one list, oldest first — the item's history in the clock dialog. */
export function TimeAndReopens({ logs, reopens, total, fmtDateTime }: {
  logs: { id: string; hours: number; note?: string | null; userName?: string | null; createdAt: string }[];
  reopens: ReopenEntry[]; total: number; fmtDateTime: (v: string) => string;
}) {
  const rows = [
    ...logs.map((l) => ({ at: l.createdAt, key: l.id, left: `${l.userName || '—'}${l.note ? ` · ${l.note}` : ''}`, right: `${l.hours} h`, reopen: false })),
    ...reopens.map((r, i) => ({ at: r.createdAt, key: `r${i}`, left: `Reopened by ${r.actorName || '—'} — ${r.reason}`, right: '', reopen: true })),
  ].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
  if (!rows.length) return null;
  return (
    <ul className="divide-y rounded-md border text-sm">
      {rows.map((r) => (
        <li key={r.key} className={`flex justify-between gap-3 px-3 py-1.5 ${r.reopen ? 'bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200' : ''}`}>
          <span className="min-w-0 whitespace-normal break-words">{r.left}</span>
          <span className="shrink-0 text-muted-foreground">{r.right ? `${r.right} · ` : ''}{fmtDateTime(r.at)}</span>
        </li>
      ))}
      <li className="flex justify-between px-3 py-1.5 font-medium"><span>Total</span><span>{total} h</span></li>
    </ul>
  );
}
