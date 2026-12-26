import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarClock, Plus, Trash2 } from 'lucide-react';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Combobox } from '@/components/ui/combobox';
import {
  SLOT_LENGTHS, buildColumns, hhmm, slotLengthLabel, type PlannerBreak, type PlannerColumn, type PlannerTemplate,
} from './plannerMeta';

/**
 * The Organization screen's **Resource planner template** (client request): the
 * working day, the slot length and the breaks the planner's columns are cut
 * from. Admins edit; the preview shows the columns as they will read.
 */
export default function PlannerTemplateButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <CalendarClock className="size-4" /> Resource planner template
      </Button>
      <PlannerTemplateDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

function PlannerTemplateDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const saved = useQuery<{ template: PlannerTemplate; columns: PlannerColumn[] }>({
    queryKey: ['resource-planner-template'],
    queryFn: async () => (await api.get('/api/resource-planner/template')).data,
    enabled: open,
  });
  const [t, setT] = useState<PlannerTemplate | null>(null);
  // Hydrated from the saved template each time the dialog opens.
  useEffect(() => { if (open && saved.data) setT(structuredClone(saved.data.template)); }, [open, saved.data]);
  useEffect(() => { if (!open) setT(null); }, [open]);

  const preview = useMemo(() => (t ? buildColumns(t) : []), [t]);
  const save = useMutation({
    mutationFn: async () => (await api.put('/api/resource-planner/template', t)).data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['resource-planner-template'] });
      qc.invalidateQueries({ queryKey: ['resource-planner'] });
      toast.success('Resource planner template saved');
      onOpenChange(false);
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not save the template'),
  });

  const setBreak = (i: number, patch: Partial<PlannerBreak>) =>
    t && setT({ ...t, breaks: t.breaks.map((b, k) => (k === i ? { ...b, ...patch } : b)) });
  let slotNo = 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader><DialogTitle>Resource planner template</DialogTitle></DialogHeader>
        {!t ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <div className="min-h-0 space-y-5 overflow-y-auto pr-1">
            <p className="text-sm text-muted-foreground">
              The planner shows each working day as slots of this length, with the breaks as columns nothing can be planned in.
            </p>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="rp-start">Working day starts</label>
                <Input id="rp-start" type="time" value={t.dayStart} onChange={(e) => setT({ ...t, dayStart: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="rp-end">Working day ends</label>
                <Input id="rp-end" type="time" value={t.dayEnd} onChange={(e) => setT({ ...t, dayEnd: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Slot length</label>
                <Combobox
                  value={String(t.slotMinutes)}
                  options={SLOT_LENGTHS.map((m) => ({ value: String(m), label: slotLengthLabel(m) }))}
                  onChange={(v) => v && setT({ ...t, slotMinutes: Number(v) })}
                  maxRows={8}
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium">Breaks</span>
                <Button size="sm" variant="outline" disabled={t.breaks.length >= 10}
                  onClick={() => setT({ ...t, breaks: [...t.breaks, { name: '', from: '', to: '' }] })}>
                  <Plus className="size-4" /> Add break
                </Button>
              </div>
              {t.breaks.length === 0 ? (
                <p className="text-xs text-muted-foreground">No breaks — the whole day is slots.</p>
              ) : (
                <div className="overflow-hidden rounded-lg border">
                  <div className="grid grid-cols-[minmax(0,1fr)_8rem_8rem_2.5rem] gap-2 bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground">
                    <span>Name</span><span>From</span><span>To</span><span />
                  </div>
                  {t.breaks.map((b, i) => (
                    <div key={i} className="grid grid-cols-[minmax(0,1fr)_8rem_8rem_2.5rem] items-center gap-2 border-t px-3 py-1.5">
                      <Input aria-label="Break name" value={b.name} placeholder="e.g. Lunch" onChange={(e) => setBreak(i, { name: e.target.value })} />
                      <Input aria-label="From" type="time" value={b.from} onChange={(e) => setBreak(i, { from: e.target.value })} />
                      <Input aria-label="To" type="time" value={b.to} onChange={(e) => setBreak(i, { to: e.target.value })} />
                      <Button size="icon" variant="ghost" className="size-8 text-destructive hover:text-destructive" title="Remove break"
                        onClick={() => setT({ ...t, breaks: t.breaks.filter((_, k) => k !== i) })}>
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <span className="text-sm font-medium">Preview</span>
              {preview.length === 0 ? (
                <p className="text-xs text-destructive">The working day must end after it starts.</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {preview.map((c, i) => (
                    <span key={i} className={`rounded-md border px-2 py-1 text-xs ${c.kind === 'break' ? 'bg-muted text-muted-foreground' : ''}`}>
                      {c.kind === 'break' ? `${c.label} ${hhmm(c.from)}–${hhmm(c.to)}` : <><b>Slot {++slotNo}</b> · {c.label}</>}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={!t || save.isPending}>{save.isPending ? 'Saving…' : 'Save template'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
