import { useState, type ReactNode, type SyntheticEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlignLeft, AtSign, Calendar, CircleDot, Hash, Pencil, Plus, Trash2, type LucideIcon,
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

interface CrTask {
  id: string;
  taskNumber: number;
  title: string;
  description?: string | null;
  status: string;
  assigneeUserId?: string | null;
  assigneeName?: string | null;
  dueDate?: string | null;
}
type StaffUser = { id: string; username: string; name?: string | null; isActive?: boolean };

// Status only — no time is booked on a CR task (client decision).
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
const code = (n: number) => `T-${String(n).padStart(3, '0')}`;
const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

const blank = { title: '', description: '', assigneeUserId: '', dueDate: '', status: 'OPEN' };

/**
 * The Implementation stage's tasks — the ticket Tasks grid's design (Task ID ·
 * task · status · assignee · due, Edit / Delete, Add task at the foot). The
 * functional agent and Admins add and edit; an assignee moves their own task's status.
 */
export default function CrTasksPanel({ cr, readOnly = false }: { cr: ChangeRequest; readOnly?: boolean }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const { fmtDate } = useDateFormat();
  const { confirm, ConfirmDialog } = useConfirm();
  const [editing, setEditing] = useState<CrTask | 'new' | null>(null);
  const [form, setForm] = useState(blank);
  const key = ['cr-tasks', cr.id];

  const isAdmin = !!user?.roles.includes('Admin');
  const manager = isAdmin || (!!cr.functionalAgentUserId && cr.functionalAgentUserId === user?.id);

  const { data: tasks = [] } = useQuery<CrTask[]>({
    queryKey: key,
    queryFn: async () => (await api.get(`/api/change-requests/${cr.id}/tasks`)).data,
  });
  const { data: staff = [] } = useQuery<StaffUser[]>({
    queryKey: ['users'],
    queryFn: async () => (await api.get('/api/users')).data,
    enabled: manager,
  });
  const staffOptions = staff.filter((u) => u.isActive !== false).map((u) => ({ value: u.id, label: u.name?.trim() || u.username }));

  const invalidate = () => qc.invalidateQueries({ queryKey: key });
  const err = (e: any) => toast.error(e.response?.data?.message || 'Could not save the task');

  const save = useMutation({
    mutationFn: async () => {
      const payload = {
        title: form.title.trim(),
        description: form.description.trim() || null,
        assigneeUserId: form.assigneeUserId || null,
        dueDate: form.dueDate || null,
      };
      if (editing === 'new') return api.post(`/api/change-requests/${cr.id}/tasks`, payload);
      return api.patch(`/api/change-requests/${cr.id}/tasks/${(editing as CrTask).id}`, { ...payload, status: form.status });
    },
    onSuccess: () => { invalidate(); setEditing(null); toast.success(editing === 'new' ? 'Task added' : 'Task saved'); },
    onError: err,
  });
  const setStatus = useMutation({
    mutationFn: (v: { id: string; status: string }) => api.patch(`/api/change-requests/${cr.id}/tasks/${v.id}`, { status: v.status }),
    onSuccess: invalidate,
    onError: err,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/api/change-requests/${cr.id}/tasks/${id}`),
    onSuccess: () => { invalidate(); toast.success('Task deleted'); },
    onError: err,
  });

  const open = (t: CrTask | 'new') => {
    setForm(t === 'new' ? blank : {
      title: t.title, description: t.description ?? '', assigneeUserId: t.assigneeUserId ?? '',
      dueDate: dateVal(t.dueDate), status: t.status,
    });
    setEditing(t);
  };
  const confirmRemove = async (t: CrTask) => {
    if (await confirm({ title: `Delete ${code(t.taskNumber)}?`, description: t.title, confirmText: 'Delete', destructive: true })) remove.mutate(t.id);
  };
  const stop = { onClick: (e: SyntheticEvent) => e.stopPropagation(), onKeyDown: (e: SyntheticEvent) => e.stopPropagation() };
  const mayMove = (t: CrTask) => !readOnly && (manager || t.assigneeUserId === user?.id);

  return (
    <div className="space-y-2">
      {/* Scrolls sideways when the column is narrower than the grid. */}
      <div className="overflow-x-auto rounded-lg border">
        <Table className="min-w-[36rem]">
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              <TableHead className="border-r"><HeadLabel icon={Hash}>Task ID</HeadLabel></TableHead>
              <TableHead className="w-full border-r"><HeadLabel icon={AlignLeft}>Task</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={CircleDot}>Status</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={AtSign}>Assignee</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={Calendar}>Due</HeadLabel></TableHead>
              <TableHead className="w-px" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {tasks.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={6} className="text-center text-muted-foreground">No tasks yet.</TableCell>
              </TableRow>
            ) : tasks.map((t) => (
              <TableRow key={t.id} className={manager && !readOnly ? 'cursor-pointer' : undefined} onClick={() => manager && !readOnly && open(t)}>
                <TableCell className="border-r font-mono text-xs whitespace-nowrap text-muted-foreground">{code(t.taskNumber)}</TableCell>
                <TableCell className={`w-full min-w-40 border-r ${t.status === 'CANCELLED' ? 'text-muted-foreground line-through' : 'text-foreground'}`}>
                  <span className="block max-w-80 truncate" title={t.title}>{t.title}</span>
                </TableCell>
                <TableCell className="border-r" {...stop}>
                  <Select
                    value={t.status}
                    disabled={!mayMove(t)}
                    onValueChange={(v) => { if (v && v !== t.status) setStatus.mutate({ id: t.id, status: v }); }}
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-auto gap-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 disabled:opacity-100 [&>svg]:opacity-0 [&>svg]:transition-opacity hover:[&>svg]:opacity-60 data-[state=open]:[&>svg]:opacity-60"
                    >
                      <span className={`rounded px-1.5 py-0.5 text-xs font-bold whitespace-nowrap uppercase ${statusPill(t.status)}`}>{statusLabel(t.status)}</span>
                    </SelectTrigger>
                    <SelectContent>
                      {/* Cancelling is the functional agent's or an Admin's; the assignee moves it up to Completed. */}
                      {STATUSES.filter((s) => manager || s.value !== 'CANCELLED').map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </TableCell>
                <TableCell className="border-r whitespace-nowrap">
                  {t.assigneeName ? (
                    <span className="flex items-center gap-2" title={t.assigneeName}>
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">{initials(t.assigneeName)}</span>
                      <span className="max-w-28 truncate text-foreground">{t.assigneeName}</span>
                    </span>
                  ) : <span className="text-muted-foreground">Unassigned</span>}
                </TableCell>
                <TableCell className="border-r whitespace-nowrap">
                  {t.dueDate ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">{fmtDate(t.dueDate)}</span> : <span className="text-muted-foreground">—</span>}
                </TableCell>
                <TableCell className="w-px whitespace-nowrap" {...stop}>
                  {manager && !readOnly && (
                    <div className="flex items-center justify-end">
                      <Button size="icon" variant="ghost" className="size-8" title="Edit task" onClick={() => open(t)}><Pencil className="size-4" /></Button>
                      <Button size="icon" variant="ghost" className="size-8 text-destructive hover:text-destructive" title="Delete task" onClick={() => confirmRemove(t)}>
                        <Trash2 className="size-4" />
                      </Button>
                    </div>
                  )}
                </TableCell>
              </TableRow>
            ))}
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={6} className="p-0">
                {manager && !readOnly ? (
                  <button type="button" onClick={() => open('new')}
                    className="flex w-full items-center gap-2 px-3 py-2.5 text-sm text-muted-foreground hover:bg-muted/40 hover:text-foreground">
                    <Plus className="size-4" /> Add task
                  </button>
                ) : (
                  <p className="px-3 py-2.5 text-sm text-muted-foreground">Tasks are added by the functional agent or an Admin.</p>
                )}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </div>

      <Dialog open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{editing === 'new' ? 'Add task' : `Edit ${code((editing as CrTask | null)?.taskNumber ?? 0)}`}</DialogTitle></DialogHeader>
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
                  options={[{ value: '', label: 'Unassigned' }, ...staffOptions]}
                  onChange={(v) => setForm((f) => (v === f.assigneeUserId ? f : { ...f, assigneeUserId: v }))}
                  placeholder="Unassigned"
                  maxRows={5}
                  className="w-full"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Due date</label>
                <DateField value={form.dueDate} onChange={(v) => setForm((f) => ({ ...f, dueDate: v }))} />
              </div>
            </div>
            {editing !== 'new' && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Status</label>
                <Select value={form.status} onValueChange={(v) => { if (v) setForm((f) => ({ ...f, status: v })); }}>
                  <SelectTrigger className="w-full"><span>{statusLabel(form.status)}</span></SelectTrigger>
                  <SelectContent>{STATUSES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button disabled={!form.title.trim() || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? 'Saving…' : editing === 'new' ? 'Add task' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {ConfirmDialog}
    </div>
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
