import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Info } from 'lucide-react';
import api from '../../../lib/api';
import { useDateFormat } from '@/lib/dateFormat';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useWorklogs, useWorklogInvalidate } from './ticketQueries';

/** Mirrors `TIME_LOG_DAILY_MAX` in tickets.service.ts — the server enforces it. */
const DAILY_MAX = 9;

const n2 = (n: number) => String(Number((Number(n) || 0).toFixed(2)));
const hrs = (n: number) => `${n2(n)} ${Number(n2(n)) === 1 ? 'hr' : 'hrs'}`;

/**
 * The Log time card (client request): on a ticket charged by its estimate, once
 * the estimate is saved, the time actually spent is logged here as often as
 * needed — a record beside the estimate, never charged to the client's support
 * hours. Up to 9 hours a day per person on the ticket (checked by the server).
 * Each entry also lands in History. Entries are not edited or deleted.
 */
export function TimeLogCard({ ticketId, estimate, canLog }: {
  ticketId: string;
  estimate: number;
  /** The agent, functional lead or an Admin, on a ticket still being worked. */
  canLog: boolean;
}) {
  const { fmtDateTime } = useDateFormat();
  const qc = useQueryClient();
  const invalidate = useWorklogInvalidate(ticketId);
  const { data: worklogs = [] } = useWorklogs(ticketId);
  const [hours, setHours] = useState('');
  const [note, setNote] = useState('');

  const entries = worklogs
    .filter((w) => w.timeLog)
    .sort((a, b) => (b.createdAt ?? b.workDate).localeCompare(a.createdAt ?? a.workDate));
  const total = entries.reduce((s, w) => s + Number(w.hours), 0);
  const over = total > estimate;

  const log = useMutation({
    mutationFn: (body: { hours: number; note: string }) => api.post(`/api/tickets/${ticketId}/time-logs`, body),
    onSuccess: (_r, body) => {
      invalidate();
      qc.invalidateQueries({ queryKey: ['ticket-activity', ticketId] });
      setHours('');
      setNote('');
      toast.success(`${hrs(body.hours)} logged`);
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error logging time'),
  });

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const h = Number(hours);
    if (!(h > 0)) { toast.error('Enter the hours spent (more than 0)'); return; }
    if (h > DAILY_MAX) { toast.error(`At most ${DAILY_MAX} hours a day per person on this ticket`); return; }
    if (!note.trim()) { toast.error('Say what the time was spent on'); return; }
    log.mutate({ hours: h, note: note.trim() });
  };

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex items-center gap-1 text-sm font-medium text-foreground">
          Log time
          <span
            className="cursor-help text-muted-foreground"
            title={`Record the time spent on this ticket, as often as you like — up to ${DAILY_MAX} hours a day per person. The client's support hours are charged the estimated hours only.`}
          >
            <Info className="size-3.5" />
          </span>
        </div>
        <div>
          <div className="mb-1.5 flex justify-between gap-2 text-xs text-muted-foreground">
            <span>Logged <span className="font-medium text-foreground">{hrs(total)}</span> of <span className="font-medium text-foreground">{hrs(estimate)}</span> estimated</span>
            <span className="whitespace-nowrap">Charged: <span className="font-medium text-foreground">{hrs(estimate)}</span></span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-muted">
            <div
              className={`h-full rounded-full ${over ? 'bg-amber-500' : 'bg-primary'}`}
              style={{ width: `${Math.min(100, estimate > 0 ? (total / estimate) * 100 : 0)}%` }}
            />
          </div>
          {over && (
            <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-300">
              {hrs(total - estimate)} over the estimate — the client is still charged {hrs(estimate)}.
            </p>
          )}
        </div>
        {canLog && (
          <form onSubmit={submit} className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
            <div>
              <label htmlFor="tl-hours" className="mb-1 block text-xs text-muted-foreground">Hours</label>
              <Input
                id="tl-hours" type="number" min={0} max={DAILY_MAX} step="0.25" inputMode="decimal" placeholder="0"
                value={hours} onChange={(e) => setHours(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="tl-note" className="mb-1 block text-xs text-muted-foreground">What was done</label>
              <Textarea
                id="tl-note" rows={1} className="min-h-9" placeholder="e.g. Checked the GL posting config"
                value={note} onChange={(e) => setNote(e.target.value)}
              />
            </div>
            <div className="col-span-2 flex justify-end">
              <Button type="submit" size="sm" disabled={log.isPending}>Log time</Button>
            </div>
          </form>
        )}
        <div className="border-t">
          {entries.length ? entries.map((w) => (
            <div key={w.id} className="flex gap-3 border-b py-2 text-xs last:border-b-0">
              <div className="min-w-12 font-medium whitespace-nowrap text-foreground">{hrs(Number(w.hours))}</div>
              <div className="min-w-0">
                <div className="break-words text-foreground">{w.note}</div>
                <div className="text-muted-foreground">{w.consultantName ?? '—'} · {fmtDateTime(w.createdAt ?? w.workDate)}</div>
              </div>
            </div>
          )) : (
            <p className="pt-2 text-xs text-muted-foreground">No time logged yet.</p>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
