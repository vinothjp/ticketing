import { useMemo, useState, type ReactNode, type SyntheticEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlignLeft, ArrowDown, ArrowUp, AtSign, Calendar, ChevronDown, ChevronRight, CircleDot, Clock, ListTree, Pencil, Plus, Timer, Trash2, Truck, Info,
  type LucideIcon,
} from 'lucide-react';
import api from '../../../lib/api';
import { useAuth } from '../../../context/AuthContext';
import { useDateFormat } from '@/lib/dateFormat';
import { useConfirm } from '@/hooks/useConfirm';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { DateField } from '@/components/ui/date-field';
import { Combobox } from '@/components/ui/combobox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { dateVal, type ChangeRequest } from '../changeRequestMeta';
import ReopenReasonDialog, { TimeAndReopens, type ReopenEntry } from './ReopenReasonDialog';
import { Checkbox } from '@/components/ui/checkbox';
import { hasDeploymentModel } from '@/components/DeploymentModelChoice';
import TaskTransports, { TaskTransportsDialog } from '../../transports/TaskTransports';
import { trPill, trSummary } from '../../transports/transportMeta';

interface CrTask {
  id: string;
  taskNumber: number;
  title: string;
  description?: string | null;
  status: string;
  assigneeUserId?: string | null;
  assigneeName?: string | null;
  dueDate?: string | null;
  parentTaskId?: string | null;
  sortOrder?: number;
  /** Hours booked — a parent's is the sum beneath it. */
  timeSpent?: number;
  timeLogs?: TimeLog[];
  /** Each time it was taken back out of Completed, and why. */
  reopens?: ReopenEntry[];
  /** SAP S/4HANA: the task needs Transport Requests (TR Review). */
  trRequired?: boolean;
  /** Each of its TRs' statuses — the TR column. */
  transportStatuses?: string[];
}
interface TimeLog { id: string; hours: number; note?: string | null; userName?: string | null; createdAt: string }
type StaffUser = { id: string; username: string; name?: string | null; isActive?: boolean };

// Completed books the time the task took (client request — like a UAT defect's
// Fixed); hours can also be logged while it is worked.
const STATUSES = [
  { value: 'OPEN', label: 'Open' },
  { value: 'IN_PROGRESS', label: 'In progress' },
  { value: 'DONE', label: 'Completed' },
  { value: 'CANCELLED', label: 'Cancelled' },
];
const statusLabel = (s: string) => STATUSES.find((x) => x.value === s)?.label ?? s;
// The ticket task grid's palette.
const statusPill = (s: string) =>
  s === 'DONE' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
  : s === 'IN_PROGRESS' ? 'bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300'
  : s === 'CANCELLED' ? 'bg-muted text-muted-foreground line-through'
  : 'bg-muted text-foreground';

type Row = { task: CrTask; depth: number; wbs: string; hasChildren: boolean; first: boolean; last: boolean };

/**
 * The tasks as a WBS tree, flattened in pre-order (1, 1.1, 1.1.1, 1.2, 2 …) —
 * the Projects WBS numbering. Siblings sort by sortOrder, then task number; a
 * task whose parent is gone is treated as top-level.
 */
function wbsRows(tasks: CrTask[]): Row[] {
  const ids = new Set(tasks.map((t) => t.id));
  const kids = new Map<string | null, CrTask[]>();
  for (const t of tasks) {
    const p = t.parentTaskId && ids.has(t.parentTaskId) ? t.parentTaskId : null;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p)!.push(t);
  }
  const out: Row[] = [];
  const walk = (parent: string | null, depth: number, prefix: string) => {
    const list = (kids.get(parent) ?? []).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.taskNumber - b.taskNumber);
    list.forEach((t, i) => {
      const wbs = prefix ? `${prefix}.${i + 1}` : String(i + 1);
      out.push({ task: t, depth, wbs, hasChildren: (kids.get(t.id)?.length ?? 0) > 0, first: i === 0, last: i === list.length - 1 });
      walk(t.id, depth + 1, wbs);
    });
  };
  walk(null, 0, '');
  return out;
}
const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

const blank = { title: '', description: '', assigneeUserId: '', dueDate: '', status: 'OPEN', parentTaskId: '', logHours: '', reopenNote: '', trRequired: false };
/** Leaving Completed for Open / In progress is a reopen. */
const isReopen = (from?: string, to?: string) => from === 'DONE' && (to === 'OPEN' || to === 'IN_PROGRESS');

/**
 * The Implementation stage's tasks as a WBS tree (client request — the Projects
 * WBS rules): WBS · task · assignee · due · status, with expand / collapse and
 * ↑ ↓ + ✎ 🗑 per row. A parent's status is derived from its sub-tasks (never
 * set by hand). The functional agent and Admins add, edit, reorder and delete;
 * an assignee moves their own task's status.
 */
export default function CrTasksPanel({ cr, readOnly = false, schedule }: {
  cr: ChangeRequest; readOnly?: boolean;
  /** The Implementation schedule as it stands on screen — `unsaved` while it differs from the record. */
  schedule?: { start: string; end: string; unsaved: boolean };
}) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const { fmtDate, fmtDateTime } = useDateFormat();
  // Completing a task asks for its hours first (client request); Log time books more while it is worked.
  const [completing, setCompleting] = useState<CrTask | null>(null);
  const [timeFor, setTimeFor] = useState<CrTask | null>(null);
  // Completed → back to work asks why (client request).
  const [reopening, setReopening] = useState<{ task: CrTask; status: string } | null>(null);
  const { confirm, ConfirmDialog } = useConfirm();
  const [editing, setEditing] = useState<CrTask | 'new' | null>(null);
  const [form, setForm] = useState(blank);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  // SAP S/4HANA (client request — TR Review): tasks can be marked TR required;
  // the TR cell opens the task's Transport Requests.
  const usesTransports = hasDeploymentModel(cr.productName);
  const [trFor, setTrFor] = useState<{ task: CrTask; wbs: string } | null>(null);
  const key = ['cr-tasks', cr.id];

  const isAdmin = !!user?.roles.includes('Admin');
  const manager = isAdmin || (!!cr.functionalAgentUserId && cr.functionalAgentUserId === user?.id);

  const { data: tasks = [] } = useQuery<CrTask[]>({
    queryKey: key,
    queryFn: async () => (await api.get(`/api/change-requests/${cr.id}/tasks`)).data,
  });
  // Who a task may go to (client request): the client's consultants for the
  // CR's product (any track, + the functional agent); an older CR with no
  // product still offers every staff member.
  const { data: staff = [] } = useQuery<StaffUser[]>({
    queryKey: ['change-requests', cr.id, 'task-assignees', !!cr.productId],
    queryFn: async () => (cr.productId
      ? (await api.get(`/api/change-requests/${cr.id}/task-assignees`)).data.users
      : (await api.get('/api/users')).data),
    enabled: manager,
  });
  const rows = useMemo(() => wbsRows(tasks), [tasks]);
  const rowOf = useMemo(() => new Map(rows.map((r) => [r.task.id, r])), [rows]);
  // A row is shown unless one of its ancestors is collapsed.
  const visible = rows.filter((r) => {
    let p = r.task.parentTaskId;
    while (p) { if (collapsed.has(p)) return false; p = rowOf.get(p)?.task.parentTaskId ?? null; }
    return true;
  });
  const toggle = (id: string) => setCollapsed((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const staffOptions = staff.filter((u) => u.isActive !== false).map((u) => ({ value: u.id, label: u.name?.trim() || u.username }));
  // A task's current assignee stays pickable even when outside today's list.
  const current = editing && editing !== 'new' && editing.assigneeUserId && !staffOptions.some((o) => o.value === editing.assigneeUserId)
    ? [{ value: editing.assigneeUserId, label: editing.assigneeName || 'Current assignee' }] : [];

  const invalidate = () => qc.invalidateQueries({ queryKey: key });
  const err = (e: any) => toast.error(e.response?.data?.message || 'Could not save the task');

  const save = useMutation({
    mutationFn: async () => {
      // The server checks the due date against the saved schedule — so an
      // unsaved one is saved first, by its own Save (client request).
      if (schedule?.unsaved && form.dueDate) throw new Error('UNSAVED_SCHEDULE');
      const payload = {
        title: form.title.trim(),
        description: form.description.trim() || null,
        assigneeUserId: form.assigneeUserId || null,
        dueDate: form.dueDate || null,
      };
      if (editing === 'new') {
        return api.post(`/api/change-requests/${cr.id}/tasks`, {
          ...payload, parentTaskId: form.parentTaskId || null, ...(usesTransports && form.trRequired && { trRequired: true }),
        });
      }
      // A parent's status is derived — never sent from here.
      const t = editing as CrTask;
      if (rowOf.get(t.id)?.hasChildren) return api.patch(`/api/change-requests/${cr.id}/tasks/${t.id}`, payload);
      // A Completed task keeps its assignee (client request) — not sent while it stays Completed.
      const body: Record<string, unknown> = {
        ...payload, status: form.status, ...(usesTransports && form.trRequired !== !!t.trRequired && { trRequired: form.trRequired }),
      };
      if (form.status === 'DONE') delete body.assigneeUserId;
      if (form.status === 'DONE' && t.status !== 'DONE' && Number(form.logHours) > 0) body.logHours = Number(form.logHours);
      if (isReopen(t.status, form.status)) body.reopenNote = form.reopenNote.trim();
      return api.patch(`/api/change-requests/${cr.id}/tasks/${t.id}`, body);
    },
    onSuccess: () => { invalidate(); setEditing(null); toast.success(editing === 'new' ? 'Task added' : 'Task saved'); },
    onError: (e: any) => (e?.message === 'UNSAVED_SCHEDULE'
      ? toast.error('Save the scheduled dates first (Save at the top of the stage) — the due date is checked against them')
      : err(e)),
  });
  // The assignee is picked straight in the row too (client request).
  const setAssignee = useMutation({
    mutationFn: (v: { id: string; assigneeUserId: string | null }) => api.patch(`/api/change-requests/${cr.id}/tasks/${v.id}`, { assigneeUserId: v.assigneeUserId }),
    onSuccess: () => { invalidate(); toast.success('Assignee updated'); },
    onError: err,
  });
  const setStatus = useMutation({
    mutationFn: (v: { id: string; status: string }) => api.patch(`/api/change-requests/${cr.id}/tasks/${v.id}`, { status: v.status }),
    onSuccess: invalidate,
    onError: err,
  });
  const move = useMutation({
    mutationFn: (v: { id: string; direction: 'up' | 'down' }) => api.post(`/api/change-requests/${cr.id}/tasks/${v.id}/move`, { direction: v.direction }),
    onSuccess: invalidate,
    onError: err,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/api/change-requests/${cr.id}/tasks/${id}`),
    onSuccess: () => { invalidate(); toast.success('Task deleted'); },
    onError: err,
  });

  const open = (t: CrTask | 'new', parentTaskId = '') => {
    setForm(t === 'new' ? { ...blank, parentTaskId } : {
      title: t.title, description: t.description ?? '', assigneeUserId: t.assigneeUserId ?? '',
      dueDate: dateVal(t.dueDate), status: t.status, parentTaskId: t.parentTaskId ?? '', logHours: '', reopenNote: '',
      trRequired: !!t.trRequired,
    });
    setEditing(t);
  };
  const confirmRemove = async (r: Row) => {
    if (await confirm({
      title: `Delete ${r.wbs} ${r.task.title}?`,
      description: r.hasChildren ? 'Its sub-tasks move up a level, to where it stands.' : r.task.title,
      confirmText: 'Delete', destructive: true,
    })) remove.mutate(r.task.id);
  };
  const stop = { onClick: (e: SyntheticEvent) => e.stopPropagation(), onKeyDown: (e: SyntheticEvent) => e.stopPropagation() };
  // The Actions column only when there are actions to put in it (none on a closed CR or for an assignee).
  const showActions = manager && !readOnly;
  const cols = (showActions ? 8 : 7) + (usesTransports ? 1 : 0);
  const mayMove = (r: Row) => !readOnly && !r.hasChildren && (manager || r.task.assigneeUserId === user?.id);
  const editingRow = editing && editing !== 'new' ? rowOf.get(editing.id) : undefined;
  const parentRow = form.parentTaskId ? rowOf.get(form.parentTaskId) : undefined;
  // The due date is offered only inside its window (client request; the server
  // holds the same rule): from the scheduled start — or the latest due date of
  // this task's own sub-tasks — up to the scheduled end, or its main task's due date.
  const iso = (v?: string | null) => dateVal(v) || '';
  const parentDue = iso(parentRow?.task.dueDate);
  const childDue = editing && editing !== 'new'
    ? tasks.filter((t) => t.parentTaskId === editing.id).map((t) => iso(t.dueDate)).filter(Boolean).sort().pop() ?? ''
    : '';
  const start = schedule ? schedule.start : iso(cr.crStartDate);
  const end = schedule ? schedule.end : iso(cr.crEndDate);
  const dueMin = [start, childDue].filter(Boolean).sort().pop() || undefined;
  const dueMax = [end, parentDue].filter(Boolean).sort()[0] || undefined;

  return (
    <div className="space-y-2">
      {/* Scrolls sideways when the column is narrower than the grid. */}
      <div className="overflow-x-auto rounded-lg border">
        <Table className="min-w-[44rem]">
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              <TableHead className="border-r"><HeadLabel icon={ListTree}>WBS</HeadLabel></TableHead>
              <TableHead className="w-full border-r"><HeadLabel icon={AlignLeft}>Task</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={AtSign}>Assignee</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={Calendar}>Due</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={CircleDot}>Status</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={Clock}>Time spent</HeadLabel></TableHead>
              {usesTransports && <TableHead className="border-r"><HeadLabel icon={Truck}>TR</HeadLabel></TableHead>}
              <TableHead className={`w-px ${showActions ? 'border-r' : ''}`}><HeadLabel icon={Timer}>Log time</HeadLabel></TableHead>
              {showActions && <TableHead className="w-px" />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={cols} className="text-center text-muted-foreground">No tasks yet.</TableCell>
              </TableRow>
            ) : visible.map((r) => {
              const t = r.task;
              return (
              <TableRow key={t.id} className={manager && !readOnly ? 'cursor-pointer' : undefined} onClick={() => manager && !readOnly && open(t)}>
                <TableCell className="border-r whitespace-nowrap" {...stop}>
                  <span className="flex items-center gap-1 font-mono text-xs text-muted-foreground" style={{ paddingLeft: r.depth * 16 }}>
                    {r.hasChildren ? (
                      <button type="button" className="rounded p-0.5 hover:bg-muted" title={collapsed.has(t.id) ? 'Expand' : 'Collapse'} onClick={() => toggle(t.id)}>
                        {collapsed.has(t.id) ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                      </button>
                    ) : <span className="inline-block w-[18px]" />}
                    {r.wbs}
                  </span>
                </TableCell>
                <TableCell className={`w-full min-w-40 border-r ${t.status === 'CANCELLED' ? 'text-muted-foreground line-through' : 'text-foreground'} ${r.hasChildren ? 'font-semibold' : ''}`}>
                  <span className="block max-w-80 truncate" title={t.title}>{t.title}</span>
                </TableCell>
                <TableCell className="border-r whitespace-nowrap" {...stop}>
                  {/* A Completed task keeps its assignee until it is moved back (client request). */}
                  {manager && !readOnly && t.status !== 'DONE' ? (
                    <Combobox bare size="sm" className="w-44" value={t.assigneeUserId ?? ''} placeholder="Unassigned" maxRows={5}
                      options={[{ value: '', label: 'Unassigned' }, ...staffOptions,
                        ...(t.assigneeUserId && !staffOptions.some((o) => o.value === t.assigneeUserId) ? [{ value: t.assigneeUserId, label: t.assigneeName || 'Current assignee' }] : [])]}
                      leading={t.assigneeName ? <span className="flex size-6 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">{initials(t.assigneeName)}</span> : undefined}
                      disabled={setAssignee.isPending}
                      onChange={(v) => { if (v !== (t.assigneeUserId ?? '')) setAssignee.mutate({ id: t.id, assigneeUserId: v || null }); }} />
                  ) : t.assigneeName ? (
                    <span className="flex items-center gap-2" title={t.assigneeName}>
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">{initials(t.assigneeName)}</span>
                      <span className="max-w-28 truncate text-foreground">{t.assigneeName}</span>
                    </span>
                  ) : <span className="text-muted-foreground">—</span>}
                </TableCell>
                <TableCell className="border-r whitespace-nowrap">
                  {t.dueDate ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">{fmtDate(t.dueDate)}</span> : <span className="text-muted-foreground">—</span>}
                </TableCell>
                <TableCell className="border-r" {...stop}>
                  {r.hasChildren ? (
                    // A parent's status is read off its sub-tasks — shown, never picked.
                    <span title="Taken from its sub-tasks" className={`rounded px-1.5 py-0.5 text-xs font-bold whitespace-nowrap uppercase ${statusPill(t.status)}`}>{statusLabel(t.status)}</span>
                  ) : (
                    <Select
                      value={t.status}
                      disabled={!mayMove(r)}
                      onValueChange={(v) => {
                        if (!v || v === t.status) return;
                        // Only a task with no time logged asks for it (client request).
                        if (v === 'DONE' && !(t.timeSpent ?? 0)) setCompleting(t);
                        else if (isReopen(t.status, v)) setReopening({ task: t, status: v });
                        else setStatus.mutate({ id: t.id, status: v });
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-auto gap-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 disabled:opacity-100 [&>svg]:opacity-0 [&>svg]:transition-opacity hover:[&>svg]:opacity-60 data-[state=open]:[&>svg]:opacity-60"
                      >
                        <span className={`rounded px-1.5 py-0.5 text-xs font-bold whitespace-nowrap uppercase ${statusPill(t.status)}`}>{statusLabel(t.status)}</span>
                      </SelectTrigger>
                      <SelectContent>
                        {/* Cancelling is the functional agent's or an Admin's; the assignee moves it up to Completed. */}
                        {STATUSES.filter((x) => manager || x.value !== 'CANCELLED').map((x) => <SelectItem key={x.value} value={x.value}>{x.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  )}
                </TableCell>
                <TableCell className={`border-r whitespace-nowrap tabular-nums ${t.timeSpent ? 'font-semibold' : 'text-muted-foreground'}`}>
                  {t.timeSpent ? `${t.timeSpent} h` : '—'}
                </TableCell>
                {usesTransports && (
                  <TableCell className="border-r whitespace-nowrap" {...stop}>
                    {(() => {
                      // TRs go on leaf tasks, like time.
                      const s = r.hasChildren ? null : trSummary(t.trRequired, t.transportStatuses, t.status);
                      if (!s) return <span className="text-muted-foreground">—</span>;
                      return (
                        <button type="button" title={s.title} onClick={() => setTrFor({ task: t, wbs: r.wbs })}
                          className={s.pending ? `rounded px-1.5 py-0.5 text-xs font-bold uppercase ${trPill('PENDING')}` : 'flex items-center gap-1 text-xs text-foreground hover:underline'}>
                          {!s.pending && <Truck className="size-3.5 text-muted-foreground" />}{s.text}
                        </button>
                      );
                    })()}
                  </TableCell>
                )}
                <TableCell className={`w-px whitespace-nowrap ${showActions ? 'border-r' : ''}`} {...stop}>
                  {!r.hasChildren && (
                    <Button size="icon" variant="ghost" className="size-8 disabled:opacity-40"
                      title={!mayMove(r) ? 'Only the assignee, the functional agent or an Admin can log time'
                        : t.status === 'DONE' ? 'Completed — move it back to In progress to log more time' : 'Log time on this task'}
                      disabled={!mayMove(r) || t.status === 'DONE'} onClick={() => setTimeFor(t)}>
                      <Clock className="size-4" />
                    </Button>
                  )}
                </TableCell>
                {showActions && <TableCell className="w-px whitespace-nowrap" {...stop}>
                  {showActions && (
                    <div className="flex items-center justify-end">
                      <Button size="icon" variant="ghost" className="size-8" title="Move up" disabled={r.first || move.isPending} onClick={() => move.mutate({ id: t.id, direction: 'up' })}><ArrowUp className="size-4" /></Button>
                      <Button size="icon" variant="ghost" className="size-8" title="Move down" disabled={r.last || move.isPending} onClick={() => move.mutate({ id: t.id, direction: 'down' })}><ArrowDown className="size-4" /></Button>
                      <Button size="icon" variant="ghost" className="size-8" title="Add sub-task" onClick={() => open('new', t.id)}><Plus className="size-4" /></Button>
                      <Button size="icon" variant="ghost" className="size-8" title="Edit task" onClick={() => open(t)}><Pencil className="size-4" /></Button>
                      <Button size="icon" variant="ghost" className="size-8 text-destructive hover:text-destructive" title="Delete task" onClick={() => confirmRemove(r)}>
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  )}
                </TableCell>}
              </TableRow>
              );
            })}
            {/* Add task for whoever adds them; the note only for someone who can't —
                nothing on a closed CR, where nobody adds anything. */}
            {(showActions || !manager) && <TableRow className="hover:bg-transparent">
              <TableCell colSpan={cols} className="p-0">
                {showActions ? (
                  <button type="button" onClick={() => open('new')}
                    className="flex w-full items-center gap-2 px-3 py-2.5 text-sm text-muted-foreground hover:bg-muted/40 hover:text-foreground">
                    <Plus className="size-4" /> Add task
                  </button>
                ) : (
                  <p className="px-3 py-2.5 text-sm text-muted-foreground">Tasks are added by the functional agent or an Admin.</p>
                )}
              </TableCell>
            </TableRow>}
          </TableBody>
        </Table>
      </div>

      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        {/* Wide enough for the task's TR table, so nothing scrolls sideways. */}
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>
              {editing === 'new'
                ? (parentRow ? `Add sub-task under ${parentRow.wbs} ${parentRow.task.title}` : 'Add task')
                : `Edit ${editingRow?.wbs ?? ''} ${editingRow?.task.title ?? ''}`}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Title <span className="text-destructive">*</span></label>
              <Input value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} placeholder="What needs doing" />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Description</label>
              <Textarea rows={3} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Assignee</label>
                <Combobox
                  value={form.assigneeUserId}
                  options={[{ value: '', label: 'Unassigned' }, ...staffOptions, ...current]}
                  onChange={(v) => setForm((f) => (v === f.assigneeUserId ? f : { ...f, assigneeUserId: v }))}
                  placeholder="Unassigned"
                  maxRows={5}
                  className="w-full"
                  disabled={editing !== 'new' && form.status === 'DONE'}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Due date</label>
                <DateField value={form.dueDate} onChange={(v) => setForm((f) => ({ ...f, dueDate: v }))} min={dueMin} max={dueMax} />
              </div>
            </div>
            {editing !== 'new' && editingRow?.hasChildren && (
              <p className="text-xs text-muted-foreground">Status: {statusLabel(form.status)} — taken from its sub-tasks.</p>
            )}
            {editing !== 'new' && !editingRow?.hasChildren && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Status</label>
                <Select value={form.status} onValueChange={(v) => { if (v) setForm((f) => ({ ...f, status: v })); }}>
                  <SelectTrigger className="w-full"><span>{statusLabel(form.status)}</span></SelectTrigger>
                  <SelectContent>{STATUSES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
            {/* Completing asks for the hours the task took (client request). */}
            {editing !== 'new' && !editingRow?.hasChildren && form.status === 'DONE' && editing?.status !== 'DONE' && !(editing?.timeSpent ?? 0) && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Time the task took (hours) <span className="text-destructive">*</span></label>
                <Input type="number" min="0" step="0.25" value={form.logHours} onChange={(e) => setForm((f) => ({ ...f, logHours: e.target.value }))} placeholder="e.g. 1.5" />
              </div>
            )}
            {editing !== 'new' && isReopen(editing?.status, form.status) && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Why is it being reopened? <span className="text-destructive">*</span></label>
                <Textarea rows={2} value={form.reopenNote} onChange={(e) => setForm((f) => ({ ...f, reopenNote: e.target.value }))} placeholder="e.g. The fix failed on retest" />
              </div>
            )}
            {editing !== 'new' && form.status === 'DONE' && (
              <p className="text-xs text-muted-foreground">A Completed task keeps its assignee — set it back to In progress to reassign it.</p>
            )}
            {/* SAP S/4HANA (client request — TR Review). TRs go on leaf tasks; the TR cell holds them. */}
            {usesTransports && !(editing !== 'new' && editingRow?.hasChildren) && (
              <label className="flex w-fit cursor-pointer items-start gap-2 text-sm font-medium">
                <Checkbox className="mt-0.5 border-muted-foreground" checked={form.trRequired}
                  // A finished task takes no TRs — move it back to work first (untick still allowed).
                  disabled={!form.trRequired && editing !== 'new' && (form.status === 'DONE' || form.status === 'CANCELLED')}
                  onCheckedChange={(v) => setForm((f) => ({ ...f, trRequired: v === true }))} />
                <span className="flex items-center gap-1">
                  TR required
                  <span className="inline-flex cursor-help text-muted-foreground"
                    title="Tick when this task changes the SAP system. Completed waits until its TRs are Released; the Release stage, until they are Imported to PRD. A completed or cancelled task can't be ticked — move it back to In progress first.">
                    <Info className="size-3.5" />
                  </span>
                </span>
              </label>
            )}
            {/* Ticked: its TRs straight away (adding one saves the tick). A new task gets them once added. */}
            {usesTransports && form.trRequired && editing && editing !== 'new' && !editingRow?.hasChildren && (
              <TaskTransports kind="CR_TASK" taskId={editing.id} ticked />
            )}
            {usesTransports && form.trRequired && editing === 'new' && (
              <p className="text-xs text-muted-foreground">Add the task, then add its TRs from the TR column.</p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button disabled={!form.title.trim() || save.isPending
              || (editing !== 'new' && !editingRow?.hasChildren && form.status === 'DONE' && editing?.status !== 'DONE' && !(editing?.timeSpent ?? 0) && !(Number(form.logHours) > 0))
              || (editing !== 'new' && isReopen(editing?.status, form.status) && !form.reopenNote.trim())}
              onClick={() => save.mutate()}>
              {save.isPending ? 'Saving…' : editing === 'new' ? 'Add task' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {completing && (
        <TimeDialog task={completing} completing fmtDateTime={fmtDateTime} onClose={() => setCompleting(null)}
          save={(b) => api.patch(`/api/change-requests/${cr.id}/tasks/${completing.id}`, { status: 'DONE', logHours: b.hours, logNote: b.note })}
          onSaved={() => { invalidate(); setCompleting(null); toast.success('Task completed'); }} onError={err} />
      )}
      {reopening && (
        <ReopenReasonDialog title={`Reopen ${reopening.task.title}`} onClose={() => setReopening(null)}
          save={(reason) => api.patch(`/api/change-requests/${cr.id}/tasks/${reopening.task.id}`, { status: reopening.status, reopenNote: reason })}
          onSaved={() => { invalidate(); setReopening(null); toast.success('Task reopened'); }} onError={err} />
      )}
      {timeFor && (
        <TimeDialog task={tasks.find((x) => x.id === timeFor.id) ?? timeFor} fmtDateTime={fmtDateTime} onClose={() => setTimeFor(null)}
          save={(b) => api.post(`/api/change-requests/${cr.id}/tasks/${timeFor.id}/time`, b)}
          onSaved={() => { invalidate(); toast.success('Time logged'); }} onError={err} />
      )}
      {trFor && <TaskTransportsDialog kind="CR_TASK" taskId={trFor.task.id} title={`${trFor.wbs} ${trFor.task.title}`} onClose={() => setTrFor(null)} />}
      {ConfirmDialog}
    </div>
  );
}

/**
 * Hours on a task: the entries so far, then a new one. With `completing` it
 * stands between the task and Completed — Save books the hours and completes it.
 */
function TimeDialog({ task, completing = false, fmtDateTime, onClose, save, onSaved, onError }: {
  task: CrTask; completing?: boolean; fmtDateTime: (v: string) => string; onClose: () => void;
  save: (b: { hours: number; note?: string }) => Promise<unknown>; onSaved: () => void; onError: (e: any) => void;
}) {
  const [hours, setHours] = useState('');
  const [note, setNote] = useState('');
  const m = useMutation({
    mutationFn: () => save({ hours: Number(hours), note: note.trim() || undefined }),
    onSuccess: () => { onSaved(); setHours(''); setNote(''); },
    onError,
  });
  const logs = task.timeLogs ?? [];
  const reopens = task.reopens ?? [];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{completing ? `Complete ${task.title}` : `Log time · ${task.title}`}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          {completing && <p className="text-sm text-muted-foreground">Log the time this task took — it moves to Completed when you save. Time spent is the total of every entry.</p>}
          <TimeAndReopens logs={logs} reopens={reopens} total={task.timeSpent ?? 0} fmtDateTime={fmtDateTime} />
          <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
            <div className="space-y-1.5"><label className="text-sm font-medium">Hours *</label><Input type="number" min="0" step="0.25" value={hours} onChange={(e) => setHours(e.target.value)} /></div>
            <div className="space-y-1.5"><label className="text-sm font-medium">Note</label><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What was done" /></div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{completing ? 'Cancel' : 'Close'}</Button>
          <Button disabled={!(Number(hours) > 0) || m.isPending} onClick={() => m.mutate()}>
            {m.isPending ? 'Saving…' : completing ? 'Save & complete' : 'Log time'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A column heading: its icon, then its label (copied per page, as the list screens do). */
function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      {children}
    </span>
  );
}
