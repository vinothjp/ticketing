import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, Plus, RotateCcw, Trash2 } from 'lucide-react';
import api from '../../../lib/api';
import { useConfirm } from '@/hooks/useConfirm';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { staffLabel } from '@/lib/staffLabel';

export interface TechPerson { id: string; username: string; name?: string | null }
export interface TechEntry {
  id: string;
  category: string;
  label: string;
  status: 'OPEN' | 'COMPLETED';
  consultantUserId: string;
  consultantName: string | null;
  reopenCount: number;
  reopenNote: string | null;
  /** The viewer is this category's technical consultant (or an Admin). */
  canWork: boolean;
  taskTeam: TechPerson[];
  taskCount: number;
  openTasks: number;
  unclosedTasks: number;
}
export interface TechAssistanceData {
  enabled: boolean;
  /** The viewer is the ticket's consultant (or an Admin). */
  canRequest: boolean;
  categories: { value: string; label: string; team: TechPerson[] }[];
  functionalTeam: TechPerson[];
  entries: TechEntry[];
}

export const useTechAssistance = (ticketId: string) =>
  useQuery<TechAssistanceData>({
    queryKey: ['ticket-tech', ticketId],
    queryFn: async () => (await api.get(`/api/tickets/${ticketId}/tech-assistance`)).data,
  });

/**
 * The ticket's technical assistance: the functional consultant ticks it as
 * needed and names a technical consultant per category; that consultant raises
 * the tasks and marks the category completed. Each button acts at once, like
 * Add task beside it.
 */
export default function TechAssistancePanel({
  ticketId, data, settled, onAddTask,
}: {
  ticketId: string;
  data: TechAssistanceData;
  settled: boolean;
  onAddTask: (entryId: string) => void;
}) {
  const qc = useQueryClient();
  const { confirm, ConfirmDialog } = useConfirm();
  const [ticked, setTicked] = useState(false);
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [reopening, setReopening] = useState<TechEntry | null>(null);
  const [note, setNote] = useState('');

  const base = `/api/tickets/${ticketId}/tech-assistance`;
  const act = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error updating technical assistance'),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['ticket-tech', ticketId] });
      qc.invalidateQueries({ queryKey: ['ticket-activity', ticketId] });
      qc.invalidateQueries({ queryKey: ['tickets', ticketId] });
    },
  });

  if (!data.enabled && data.entries.length === 0) return null;

  const mayRequest = data.canRequest && !settled;
  const onTicket = new Set(data.entries.map((e) => e.category));
  const addable = data.categories.filter((c) => !onTicket.has(c.value));
  const needed = ticked || data.entries.length > 0;
  const options = (team: TechPerson[]) => team.map((u) => ({ value: u.id, label: staffLabel(u) }));

  return (
    <div className="space-y-3 rounded-lg border p-3">
      <label className="flex w-fit items-center gap-2 text-sm font-medium">
        <Checkbox
          className="border-muted-foreground"
          checked={needed}
          disabled={!mayRequest || data.entries.length > 0}
          onCheckedChange={(v) => setTicked(v === true)}
        />
        Technical assistance needed
      </label>

      {needed && data.entries.map((e) => (
        <div key={e.id} className="flex flex-wrap items-center gap-2 rounded-md bg-muted/40 px-3 py-2 text-sm">
          <span className="w-44 truncate font-medium text-foreground" title={e.label}>{e.label}</span>
          {mayRequest && e.status === 'OPEN' ? (
            <div className="w-60">
              <Combobox
                value={e.consultantUserId}
                options={options(data.categories.find((c) => c.value === e.category)?.team ?? [])}
                onChange={async (v) => {
                  if (!v || v === e.consultantUserId) return;
                  const ok = await confirm({ title: `Hand ${e.label} to another consultant?`, confirmText: 'Hand over' });
                  if (ok) act.mutate(() => api.patch(`${base}/${e.id}`, { consultantUserId: v }));
                }}
                placeholder={e.consultantName ?? 'Technical consultant'}
                maxRows={5}
              />
            </div>
          ) : (
            <span className="w-60 truncate text-muted-foreground">{e.consultantName ?? '—'}</span>
          )}
          <span className={`rounded px-1.5 py-0.5 text-xs font-bold uppercase ${
            e.status === 'COMPLETED'
              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
              : 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
          }`}>
            {e.status === 'COMPLETED' ? 'Completed' : 'Open'}
          </span>
          <span className="text-xs text-muted-foreground" title={e.reopenNote ?? undefined}>
            {e.taskCount} task{e.taskCount === 1 ? '' : 's'}
            {e.openTasks > 0 && ` · ${e.openTasks} open`}
            {e.unclosedTasks > 0 && ` · ${e.unclosedTasks} to close`}
            {e.reopenCount > 0 && ` · reopened ${e.reopenCount}×`}
          </span>
          <span className="ml-auto flex gap-1">
            {!settled && e.status === 'OPEN' && e.canWork && (
              <>
                <Button size="sm" variant="ghost" onClick={() => onAddTask(e.id)}>
                  <Plus className="size-4" /> Task
                </Button>
                <Button size="sm" variant="outline" disabled={act.isPending}
                  onClick={() => act.mutate(() => api.post(`${base}/${e.id}/complete`))}>
                  <CheckCircle2 className="size-4" /> Mark completed
                </Button>
              </>
            )}
            {mayRequest && e.status === 'COMPLETED' && (
              <Button size="sm" variant="outline" onClick={() => { setNote(''); setReopening(e); }}>
                <RotateCcw className="size-4" /> Reopen
              </Button>
            )}
            {mayRequest && e.taskCount === 0 && (
              <Button size="icon" variant="ghost" className="size-8 text-destructive hover:text-destructive" title="Withdraw"
                onClick={() => act.mutate(() => api.delete(`${base}/${e.id}`))}>
                <Trash2 className="size-4" />
              </Button>
            )}
          </span>
        </div>
      ))}

      {needed && mayRequest && addable.map((c) => {
        const pick = picks[c.value] ?? c.team[0]?.id ?? '';
        return (
          <div key={c.value} className="flex flex-wrap items-center gap-2 px-3 text-sm">
            <span className="w-44 truncate text-foreground" title={c.label}>{c.label}</span>
            {c.team.length === 0 ? (
              <span className="text-xs text-muted-foreground">
                No technical consultant is set up for this category on the product.
              </span>
            ) : (
              <>
                <div className="w-60">
                  <Combobox
                    value={pick}
                    options={options(c.team)}
                    onChange={(v) => { if (v) setPicks((p) => ({ ...p, [c.value]: v })); }}
                    placeholder="Technical consultant"
                    maxRows={5}
                  />
                </div>
                <Button size="sm" variant="outline" disabled={!pick || act.isPending}
                  onClick={() => act.mutate(() => api.post(base, { category: c.value, consultantUserId: pick }))}>
                  Request
                </Button>
              </>
            )}
          </div>
        );
      })}

      {needed && mayRequest && data.categories.length === 0 && (
        <p className="px-3 text-xs text-muted-foreground">No technical assistance category applies to this ticket’s product.</p>
      )}

      {ConfirmDialog}

      <Dialog open={!!reopening} onOpenChange={(o) => { if (!o) setReopening(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Reopen {reopening?.label}</DialogTitle></DialogHeader>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">What has to be reworked?</label>
            <Textarea rows={3} autoFocus value={note} onChange={(e) => setNote(e.target.value)} />
            <p className="text-xs text-muted-foreground">It goes back to {reopening?.consultantName ?? 'the same consultant'}.</p>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setReopening(null)}>Cancel</Button>
            <Button disabled={!note.trim() || act.isPending}
              onClick={() => {
                const id = reopening!.id;
                act.mutate(() => api.post(`${base}/${id}/reopen`, { note: note.trim() }));
                setReopening(null);
              }}>
              Reopen
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
