import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Truck } from 'lucide-react';
import { toast } from 'sonner';
import api from '../../lib/api';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import TaskTransports from './TaskTransports';
import { useTaskTransports, useTrInvalidate } from './trQueries';
import { TR_DEAD } from './transportMeta';

/**
 * The Details tab's "TR required" box (client request): Transport Requests raised
 * on the ticket itself, not on a task — SAP S/4HANA tickets only. It sits under
 * "Assign to Technical team". Ticking it marks the ticket TR required (TR pending
 * on TR Review) and opens the window to add its TRs; their status is moved on TR
 * Review only. The ticket resolves once every live TR is Imported to PRD.
 */
export default function TicketTransportsField({ ticketId, number, withLabel }: {
  ticketId: string; number: string;
  /** No Technical assistance field above it: give the box its own heading. */
  withLabel: boolean;
}) {
  const { data } = useTaskTransports('TICKET', ticketId);
  const invalidate = useTrInvalidate();
  const [open, setOpen] = useState(false);
  const setRequired = useMutation({
    mutationFn: (required: boolean) => api.post(`/api/transports/ticket/${ticketId}/required`, { required }),
    onSuccess: (_r, required) => { invalidate(); if (!required) { setOpen(false); toast.success('Marked TR not required'); } },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not change TR required'),
  });
  if (!data?.applies) return null;
  const on = data.trRequired || data.rows.length > 0;
  // Read-only viewers see the box only once it means something.
  if (!on && !data.canAdd) return null;
  const live = data.rows.filter((r) => !TR_DEAD.includes(r.status));
  const inPrd = live.filter((r) => r.status === 'PRD').length;
  const summary = !on ? null : live.length ? `${live.length} TR · ${inPrd}/${live.length} PRD` : 'TR pending — add the TR';

  const openBox = () => {
    if (!data.trRequired && data.canAdd) setRequired.mutate(true);
    setOpen(true);
  };

  return (
    <div className={withLabel ? undefined : 'mt-2'}>
      {withLabel && <div className="mb-1 text-xs text-muted-foreground">Transport Requests</div>}
      <button type="button" onClick={openBox} title="Transport Requests raised on this ticket (not on a task)"
        className="group flex w-full items-start gap-2 text-left text-sm">
        <Checkbox className="pointer-events-none mt-0.5 border-muted-foreground" checked={on} tabIndex={-1} />
        <span className="min-w-0"><span className="block text-foreground group-hover:text-primary">TR required</span></span>
      </button>
      {summary && (
        <button type="button" onClick={() => setOpen(true)}
          className="ml-6 mt-0.5 text-xs text-muted-foreground underline-offset-2 hover:text-primary hover:underline">
          {summary}
        </button>
      )}
      {open && (
        <Dialog open onOpenChange={(o) => !o && setOpen(false)}>
          <DialogContent className="sm:max-w-3xl">
            <DialogHeader><DialogTitle className="flex items-center gap-2"><Truck className="size-4" /> Transport Requests · {number}</DialogTitle></DialogHeader>
            <p className="text-sm text-muted-foreground">TRs raised on the ticket itself. Add them here; their status is moved on TR Review.</p>
            <TaskTransports kind="TICKET" taskId={ticketId} ticked readOnly />
            <DialogFooter>
              {data.canAdd && data.trRequired && !live.length && (
                <Button variant="ghost" className="mr-auto" disabled={setRequired.isPending} onClick={() => setRequired.mutate(false)}>
                  Mark TR not required
                </Button>
              )}
              <Button variant="outline" onClick={() => setOpen(false)}>Close</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
