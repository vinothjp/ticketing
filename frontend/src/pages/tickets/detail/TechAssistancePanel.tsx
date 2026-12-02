import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, Info, Save, Trash2 } from 'lucide-react';
import api from '../../../lib/api';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { staffLabel } from '@/lib/staffLabel';
import {
  EMPTY_TECH, saveTechChanges, techChangeCount, techChanges, techRows, techShown,
  type NewTechTask, type TechDraft, type TechRow,
} from './techDraft';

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

export const useTechAssistance = (ticketId: string, enabled = true) =>
  useQuery<TechAssistanceData>({
    queryKey: ['ticket-tech', ticketId],
    queryFn: async () => (await api.get(`/api/tickets/${ticketId}/tech-assistance`)).data,
    enabled: enabled && !!ticketId,
  });


/**
 * The Details tab's "Technical assistance" field, beside Module (client
 * request): a box showing whether help is needed and which categories are on
 * the ticket. Clicking it opens the categories in a dialog, where they are
 * ticked and their tasks raised for the category's lead; **Save & close** applies the
 * ticks. Closing any other way with unsaved ticks asks first.
 */
export function TechAssistanceField({
  ticketId, data, settled,
}: { ticketId: string; data: TechAssistanceData; settled: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<TechDraft>(EMPTY_TECH);
  const changes = techChanges(data, draft);
  const count = techChangeCount(changes);
  const save = useMutation({
    mutationFn: () => saveTechChanges(ticketId, changes),
    onSuccess: () => { setDraft(EMPTY_TECH); setOpen(false); toast.success('Technical assistance saved'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error saving technical assistance'),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['ticket-tech', ticketId] });
      qc.invalidateQueries({ queryKey: ['ticket-activity', ticketId] });
      qc.invalidateQueries({ queryKey: ['tickets', ticketId] });
    },
  });
  if (!techShown(data)) return null;
  const close = () => {
    if (count && !window.confirm('Discard your unsaved technical assistance changes?')) return;
    setDraft(EMPTY_TECH);
    setOpen(false);
  };
  // Only categories with live work count as ticked; a completed one is over.
  const on = data.entries.filter((e) => e.status === 'OPEN');
  return (
    <div>
      <div className="mb-1 text-xs text-muted-foreground">Technical assistance</div>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Open technical assistance"
        className="flex w-full items-start gap-2 rounded-md border px-2.5 py-1.5 text-left text-sm hover:bg-accent"
      >
        <Checkbox className="pointer-events-none mt-0.5 border-muted-foreground" checked={on.length > 0} tabIndex={-1} />
        <span className="min-w-0">
          <span className="block text-foreground">{on.length ? 'Needed' : 'Not needed'}</span>
          {on.length > 0 && (
            <span className="block truncate text-xs text-muted-foreground"
              title={on.map((e) => e.label).join(', ')}>
              {on.map((e) => e.label).join(', ')}
            </span>
          )}
        </span>
      </button>

      <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
        {/* No auto-focus: it would land on the first checkbox and look already chosen. */}
        <DialogContent className="flex flex-col overflow-hidden sm:max-w-2xl" onOpenAutoFocus={(e) => e.preventDefault()}>
          <DialogHeader><DialogTitle>Technical assistance</DialogTitle></DialogHeader>
          <div className="-mx-1 overflow-y-auto px-1">
            <TechAssistancePanel ticketId={ticketId} data={data} settled={settled} draft={draft} onDraft={setDraft} />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={close} disabled={save.isPending}>Cancel</Button>
            <Button disabled={save.isPending} onClick={() => (count ? save.mutate() : (setDraft(EMPTY_TECH), setOpen(false)))}>
              <Save className="size-4" /> {save.isPending ? 'Saving…' : 'Save & close'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const LEAD_HINT =
  "Assigned automatically to the technical lead of this category (the starred consultant on the client's product page). "
  + 'The technical lead can assign it to one of their junior consultants or do it themselves.';

/** An ⓘ beside a category: hovering says who it goes to and how it is handed on. */
function LeadHint({ lead }: { lead: TechPerson | undefined }) {
  return (
    <span className="shrink-0 cursor-help text-muted-foreground"
      title={`Assigned to ${lead ? staffLabel(lead) : 'the technical lead'} (technical lead). ${LEAD_HINT}`}>
      <Info className="size-3.5" />
    </span>
  );
}

/** "Assigned to <lead> (technical lead)" with an ⓘ that explains the hand-off. */
function AssignedToLead({ lead }: { lead: TechPerson | undefined }) {
  return (
    <span className="flex min-w-0 items-center gap-1 text-sm text-muted-foreground">
      <span className="truncate">
        <span className="font-medium text-foreground">Assigned to {lead ? staffLabel(lead) : '—'}</span> (technical lead)
      </span>
      <span className="shrink-0 cursor-help" title={LEAD_HINT}><Info className="size-3.5" /></span>
    </span>
  );
}

/**
 * The dialog's body: the ticket's technical assistance categories. Ticking a
 * category opens its Add task (client request) — the task, and the category if
 * it is not on the ticket yet, go out on Save & close, as do consultant
 * withdrawals. A category is ticked while it has live work: completing its
 * task unticks it, and ticking it again raises a new task (no reopen step).
 * Only "Not completed" keeps it ticked, for the follow-up. Mark completed acts
 * at once.
 */
function TechAssistancePanel({
  ticketId, data, settled, draft, onDraft,
}: {
  ticketId: string;
  data: TechAssistanceData;
  settled: boolean;
  draft: TechDraft;
  onDraft: (d: TechDraft) => void;
}) {
  const qc = useQueryClient();
  // The category whose Add task is open, and what is being typed into it.
  const [adding, setAdding] = useState<TechRow | null>(null);
  const [task, setTask] = useState<NewTechTask>({ title: '', description: '', estimate: '', dueDate: '' });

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

  if (!techShown(data)) return null;

  const mayRequest = data.canRequest && !settled;
  const rows = techRows(data, draft);
  const patch = <K extends keyof TechDraft>(key: K, category: string, v: TechDraft[K][string] | undefined) => {
    const next = { ...draft[key] } as Record<string, unknown>;
    if (v === undefined) delete next[category]; else next[category] = v;
    onDraft({ ...draft, [key]: next });
  };
  const pending = (text: string) => (
    <span className="truncate text-xs font-medium text-primary" title={text}>{text}</span>
  );

  // Who may raise a task under this row: the ticket's consultant (who ticks the
  // categories), or the category's own lead once it is on the ticket.
  const mayAdd = (r: TechRow) => !settled && (mayRequest || !!r.entry?.canWork);
  const openAdd = (r: TechRow) => {
    setTask(r.task ?? { title: '', description: '', estimate: '', dueDate: '' });
    setAdding(r);
  };
  const onTick = (r: TechRow) => {
    if (!mayAdd(r)) return;
    // A staged task is taken back by clicking again.
    if (r.task) return patch('tasks', r.category, undefined);
    const e = r.entry;
    if (e && e.status === 'OPEN' && e.openTasks > 0) {
      return toast.error(`${r.label} already has an active task — it has to be Completed or Not completed first`);
    }
    if (e && e.status === 'OPEN' && !r.want) return patch('want', r.category, undefined); // undo a withdraw
    openAdd(r);
  };
  const stage = () => {
    if (!adding) return;
    if (!task.title.trim()) return toast.error('A task needs a title');
    patch('tasks', adding.category, task);
    setAdding(null);
  };

  return (
    <div className="space-y-1">
      <p className="pb-2 text-xs text-muted-foreground">
        Tick a category to raise its task, then Save &amp; close.
      </p>

      {rows.map((r) => {
        const e = r.entry;
        if (!e && r.team.length === 0) {
          return (
            <div key={r.category} className="grid items-center gap-x-3 gap-y-1 px-3 py-2 text-sm sm:grid-cols-[11rem_minmax(0,1fr)]">
              <label className="flex items-center gap-2 text-muted-foreground">
                <Checkbox className="border-muted-foreground" checked={false} disabled />
                <span className="truncate" title={r.label}>{r.label}</span>
              </label>
              <span className="text-xs text-muted-foreground">No technical consultant is set up for this category on the product.</span>
            </div>
          );
        }
        const live = e && e.status === 'OPEN' && r.want ? e : undefined;
        const done = e && e.status === 'COMPLETED' ? e : undefined;
        return (
          <div key={r.category}
            className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-3 py-2 text-sm ${r.want ? 'bg-muted/40' : ''}`}>
            <span className="flex min-w-0 items-center gap-1.5">
              <label className={`flex min-w-0 items-center gap-2 font-medium text-foreground ${mayAdd(r) ? 'cursor-pointer' : 'cursor-not-allowed'}`}
                title={live ? 'Click to add its next task' : 'Tick to raise its task'}>
                <Checkbox
                  className="border-muted-foreground"
                  checked={r.want}
                  disabled={!mayAdd(r)}
                  onCheckedChange={() => onTick(r)}
                />
                <span className="truncate" title={r.label}>{r.label}</span>
              </label>
              {/* Who it goes to, on hover — the client product's starred head (client request). */}
              <LeadHint lead={r.lead} />
            </span>
            {/* One line: state, count, what Save will do, then the action. */}
            <div className="ml-auto flex min-w-0 items-center gap-2 whitespace-nowrap">
              {live && (
                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-bold text-amber-800 uppercase dark:bg-amber-950/40 dark:text-amber-300">
                  Open
                </span>
              )}
              {/* Finished work stays listed, unticked — ticking again raises a new task. */}
              {done && !r.task && (
                <span className="text-xs text-muted-foreground">
                  Completed · {done.taskCount} task{done.taskCount === 1 ? '' : 's'}
                </span>
              )}
              {live && !r.task && (
                <span className="text-xs text-muted-foreground" title={live.reopenNote ?? undefined}>
                  {live.taskCount} task{live.taskCount === 1 ? '' : 's'}
                  {live.openTasks > 0 && ` · ${live.openTasks} open`}
                </span>
              )}
              {r.task && pending(`New task “${r.task.title}” — added when you save`)}
              {e && !r.want && pending('Withdrawn when you save')}
              <span className="ml-auto flex items-center gap-1">
                {r.task && (
                  <Button size="sm" variant="ghost" onClick={() => openAdd(r)}>Edit</Button>
                )}
                {live && !settled && live.status === 'OPEN' && live.canWork && !r.task && (
                  <Button size="sm" variant="outline" disabled={act.isPending}
                    onClick={() => act.mutate(() => api.post(`${base}/${live.id}/complete`))}>
                    <CheckCircle2 className="size-4" /> Mark completed
                  </Button>
                )}
                {live && mayRequest && live.taskCount === 0 && !r.task && (
                  <Button size="icon" variant="ghost" className="size-8 text-destructive hover:text-destructive" title="Withdraw"
                    onClick={() => patch('want', r.category, false)}>
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </span>
            </div>
          </div>
        );
      })}

      {mayRequest && data.categories.length === 0 && (
        <p className="px-3 text-xs text-muted-foreground">No technical assistance category applies to this ticket’s product.</p>
      )}

      <Dialog open={!!adding} onOpenChange={(o) => { if (!o) setAdding(null); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Add task · {adding?.label}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Title</label>
              <Input value={task.title} onChange={(e) => setTask({ ...task, title: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Description</label>
              <Textarea rows={3} value={task.description} onChange={(e) => setTask({ ...task, description: e.target.value })}
                placeholder="What does this task involve?" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Estimated hours</label>
                <Input type="number" min="0" step="0.25" inputMode="decimal" value={task.estimate}
                  onChange={(e) => setTask({ ...task, estimate: e.target.value })} placeholder="e.g. 2" />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Due date</label>
                <Input type="date" value={task.dueDate} onChange={(e) => setTask({ ...task, dueDate: e.target.value })} />
              </div>
            </div>
            <AssignedToLead lead={adding?.lead} />
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAdding(null)}>Cancel</Button>
            <Button onClick={stage} disabled={!task.title.trim()}>Add</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
