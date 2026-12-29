import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Plus, Trash2, Pencil, AlignLeft, CircleDot, AtSign, Calendar, Timer, Hash, CheckCheck, Forward, Undo2, Truck,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import api from '../../../lib/api';
import { useAuth } from '../../../context/AuthContext';
import { useConfirm } from '@/hooks/useConfirm';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select';
import { Combobox } from '@/components/ui/combobox';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useWorklogInvalidate, useWorklogs } from './ticketQueries';
import TicketTaskDialog from './TicketTaskDialog';
import { useDateFormat } from '@/lib/dateFormat';
import {
  COMPLETED_TASK_STATUS, NOT_COMPLETED_TASK_STATUS, hrs, isSettledTask, isUnfinishedTask,
  taskCode, taskStatusChoices, taskStatusLabel, taskStatusPill,
} from './taskMeta';
import { useTechAssistance } from './TechAssistancePanel';
import { staffLabel } from '@/lib/staffLabel';
import { TaskTransportsDialog } from '../../transports/TaskTransports';
import { trPill, trSummary } from '../../transports/transportMeta';
import ResourcePlannerDialog, { type PlannerDraft, type PlannerSlot } from '@/components/resource-planner/ResourcePlannerDialog';

export interface Task {
  id: string;
  /** Per-ticket sequence, shown as T-001. Null only on rows that predate the column. */
  taskNumber?: number | null;
  /** Derived from the description (client request: one field describes a task). */
  title: string;
  description?: string | null;
  status: string;
  assigneeUserId?: string | null;
  assigneeName?: string | null;
  dueDate?: string | null;
  /** What the task was expected to take — the default the log-time prompt offers. */
  estimatedHours?: number | string | null;
  hoursSpent?: number | string | null;
  commentCount?: number;
  /** Raised for technical assistance (the Add task tick) — shown as a small "Tech" badge. */
  technicalAssistance?: boolean;
  /** The technical assistance category it was raised under; null = functional. */
  techAssistanceId?: string | null;
  /** Why it was not resolved / not completed. */
  outcomeNote?: string | null;
  /** How a technical task was resolved — the technical side's, apart from the description. */
  resolutionNotes?: string | null;
  followsTaskId?: string | null;
  /** When a technical task's head reviewed and closed it. */
  reviewedAt?: string | null;
  reviewedByName?: string | null;
  /** When the ticket side acknowledged the finished task, and who (client request). */
  acknowledgedAt?: string | null;
  acknowledgedByName?: string | null;
  /** Who raised it — for a Tech task a category lead raised, the lead who judges it. */
  createdBy?: string | null;
  /** SAP S/4HANA: the task needs Transport Requests (TR Review). */
  trRequired?: boolean;
  /** Each of its TRs' statuses — the TR column. */
  transportStatuses?: string[];
  /** Its slot on the Resource planner (client request) — read-only on the task window. */
  plannedStart?: string | null;
  plannedEnd?: string | null;
  /** Minutes past the planned end it was finished — the planner's inefficiency record. */
  overrunMinutes?: number | null;
}
export interface UserOption { id: string; username: string; name?: string | null; }

export default function TasksTab({
  ticketId,
  ticketAssigneeId,
  hintNonce = 0,
  settled = false,
  viewOnly = false,
  timeOptional = false,
  usesTransports = false,
  plansTasks = false,
}: {
  /**
   * The viewer plans this ticket's work — its client's account manager, its
   * client product's project manager, a Manager over its agent — and may add
   * tasks though the rest of the grid is read-only to them (client request).
   */
  plansTasks?: boolean;
  /** The ticket's product is SAP S/4HANA — tasks can be marked TR required (TR Review). */
  usesTransports?: boolean;
  /** A manager reading their team member's ticket — nothing here can be changed. */
  viewOnly?: boolean;
  ticketId: string;
  /** The ticket is charged by its estimated hours — booking time on a task is optional (client request). */
  timeOptional?: boolean;
  /** The ticket reads Resolved or Closed — no new tasks until it is reopened (the server refuses too). */
  settled?: boolean;
  /** The agent the *ticket* is assigned to — who, with an admin, may reopen a completed task. */
  ticketAssigneeId?: string | null;
  /**
   * Bumped by the ticket screen when resolving was refused for outstanding work.
   * Not a boolean: the agent may try again after settling only some of the rows,
   * and a value that is already `true` would light nothing up the second time.
   */
  hintNonce?: number;
}) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const { fmtDate, fmtDateTime } = useDateFormat();
  const { confirm, ConfirmDialog } = useConfirm();
  const [addOpen, setAddOpen] = useState(false);
  // The rows ticked for a bulk action. Kept as ids rather than indexes so a
  // refetch that reorders or drops a task can't silently retarget the selection.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Which task's edit dialog is up. Null closes it. Both doors into it — the row
  // itself and the Edit action — set this, so there is one editor, not two.
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  // A status picked in the grid is not written here: it is handed to the edit
  // dialog, which is where the time spent on the move is entered.
  const [pendingStatus, setPendingStatus] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [assignee, setAssignee] = useState('');
  const [dueDate, setDueDate] = useState('');
  // "Technical assistance" (client request): optional; ticking it picks the
  // ticket's product-line technical lead as the assignee (still changeable).
  const [technical, setTechnical] = useState(false);
  // SAP S/4HANA: the task changes the SAP system and needs Transport Requests.
  const [trRequired, setTrRequired] = useState(false);
  // The task whose TRs are open (the TR column's dialog).
  const [trFor, setTrFor] = useState<Task | null>(null);
  // With technical assistance categories on: what the new task is for ('' =
  // functional, else a category on the ticket), and the task it takes over from.
  const [forEntry, setForEntry] = useState('');
  const [followsTask, setFollowsTask] = useState<Task | null>(null);
  // Add task's planner step (client request): the task waits here, the Add
  // dialog hidden with its fields kept, until it is dropped on the assignee's
  // free slots and confirmed — only then is it created.
  const [planFor, setPlanFor] = useState<PlannerDraft | null>(null);
  // Set once the planned task is created, so closing the planner doesn't reopen the form.
  const planCreated = useRef(false);
  const { data: tech } = useTechAssistance(ticketId);
  const enforced = !!tech?.enabled;
  const frozen = settled || viewOnly;
  // Who that is for this ticket, or why nobody — read when the form opens.
  const techLead = useQuery<{ lead: UserOption | null; reason: string | null }>({
    queryKey: ['ticket-technical-lead', ticketId],
    queryFn: async () => (await api.get(`/api/tickets/${ticketId}/technical-lead`)).data,
    enabled: addOpen && !enforced,
  });
  const techBlocked = !techLead.data?.lead;

  // Only the consultant a task belongs to moves its status; a tenant admin may
  // correct one. Same rule the backend enforces, mirrored here so the control is
  // simply disabled rather than bouncing off a 403.
  const isAdmin = !!user?.roles.includes('Admin');
  // A task's judge runs it too (see `judges` below).
  // A Resolved / Closed ticket freezes its tasks — every edit, Admins included
  // (client request; the server refuses too). `settled` gates every right below.
  const mayTrack = (t: Task) => !frozen && (isAdmin || (!!t.assigneeUserId && t.assigneeUserId === user?.id) || judges(t));

  // The ticket's functional authority: its agent now **and** its functional lead
  // (client request — a reassignment doesn't take the lead's rights away), or an
  // admin. `canManage` is the server's answer for the lead. Reopening a completed
  // functional task is theirs — deliberately not the task's own assignee, who is
  // the person that called it finished. Mirrors `assertMayReopen`.
  const mayReopen = isAdmin || (!!ticketAssigneeId && ticketAssigneeId === user?.id) || !!tech?.canManage;
  // Editing a task's fields (title, description, assignee, due date): the
  // ticket's agent, the task's own assignee, or an admin — as `assertMayEdit`.
  // Acknowledging finished tasks is the ticket side's (client request; mirrors
  // `TasksService.acknowledge`): its agent, its functional lead or an admin.
  const mayAcknowledge = !frozen && mayReopen;
  const mayEdit = (t: Task) => !frozen && (mayReopen || (!!t.assigneeUserId && t.assigneeUserId === user?.id));
  // Completed / Cancelled keep their assignee and due date until reopened (client request).
  const isLockedFinish = (t: Task) => t.status === COMPLETED_TASK_STATUS || t.status === 'CANCELLED';
  const isCompleted = (t: Task) => t.status === COMPLETED_TASK_STATUS;
  // A technical task answers to its lead: the category's lead, or — for a Tech
  // task a category lead raised from here — whoever raised it (`taskLead`).
  const entryOf = (t: Task) => tech?.entries.find((e) => e.id === t.techAssistanceId);
  const leadIds = new Set((tech?.entries ?? []).map((e) => e.consultantUserId));
  const leadOf = (t: Task): string | null =>
    entryOf(t)?.consultantUserId
    ?? (t.technicalAssistance && t.createdBy && leadIds.has(t.createdBy) ? t.createdBy : null);
  const ownsCategory = (t: Task) => !!user && leadOf(t) === user.id;
  // Deleting wipes the task's hours and credits them back to the customer, so it
  // is not the assignee's call (client request; mirrors `TasksService.remove`):
  // an Admin always, a Not completed task only an Admin, and the person a task
  // was handed to only if they also own the ticket or the task's category.
  const mayDelete = (t: Task) => !frozen && (
    isAdmin || (t.status !== NOT_COMPLETED_TASK_STATUS
      && !(!!t.assigneeUserId && t.assigneeUserId === user?.id && !mayReopen && !ownsCategory(t))));
  // One hierarchy for every task (client request; mirrors `TasksService.update`).
  // Its judge — a technical task's lead, a functional task's ticket side (agent
  // or functional head), an Admin always — runs it with every status, alone
  // completes, cancels, reopens, reassigns and re-dates it, and books its own time
  // optionally. The assignee works it to Resolved / Unable to complete.
  const judges = (t: Task) => (leadOf(t) ? isAdmin || ownsCategory(t) : mayReopen);
  const isAssignee = (t: Task) => !!t.assigneeUserId && t.assigneeUserId === user?.id;
  const mayReassign = (t: Task) => !frozen && !isLockedFinish(t) && judges(t);
  // On a technical task the functional side that raised it may still set the
  // date; on one the lead raised themselves, they have no say either.
  const mayEditDue = (t: Task) => !frozen && !isLockedFinish(t)
    && (judges(t) || (!!leadOf(t) && t.createdBy !== leadOf(t) && mayReopen));
  // A task's two texts belong to opposite sides (client request): the description
  // to whoever asked for the work, the resolution notes to whoever did it.
  const mayEditDescription = (t: Task) => !frozen && (isAdmin || mayReopen || (!!t.createdBy && t.createdBy === user?.id));
  const mayEditResolution = (t: Task) => !frozen && (judges(t) || isAssignee(t));
  const rightsFor = (t: Task) => ({
    track: mayTrack(t),
    head: !frozen && judges(t),
    reopen: !frozen && judges(t),
    complete: !frozen && judges(t),
    technical: !!leadOf(t),
    timeOptional: timeOptional || judges(t),
  });
  // Who may raise what, and who it may go to. Technical help is asked for on the
  // Details tab; here the functional side adds functional tasks, and a category's
  // lead adds as many separate tasks as the work needs — Tech-labelled by the
  // server (client request), going to the lead or their consultants.
  const mayAddFunctional = !enforced || mayReopen;
  const myEntries = (tech?.entries ?? []).filter((e) => !!user && e.consultantUserId === user.id);
  const addsAsLead = enforced && !mayAddFunctional && myEntries.length > 0;
  const mayAdd = mayAddFunctional || addsAsLead || plansTasks;
  const leadTeam = (() => {
    const byId = new Map<string, UserOption>();
    for (const e of myEntries) for (const u of e.taskTeam) byId.set(u.id, u);
    return [...byId.values()];
  })();

  const { data: tasks = [] } = useQuery<Task[]>({
    queryKey: ['ticket-tasks', ticketId],
    queryFn: async () => (await api.get(`/api/tickets/${ticketId}/tasks`)).data,
  });

  const { data: users = [] } = useQuery<UserOption[]>({
    queryKey: ['users'],
    queryFn: async () => (await api.get('/api/users')).data,
  });
  // Not a total for display — the delete confirmation says what hours go with the
  // task, and the dialog prefills its log-time prompt from what is already booked.
  const { data: logs = [] } = useWorklogs(ticketId);

  // A task deleted elsewhere must fall out of the selection, or a bulk action
  // would fire at an id that no longer exists.
  const chosen = tasks.filter((t) => selected.has(t.id));
  const allChosen = tasks.length > 0 && chosen.length === tasks.length;
  const toggleOne = (id: string, on: boolean) => setSelected((prev) => {
    const next = new Set(prev);
    if (on) next.add(id); else next.delete(id);
    return next;
  });
  const toggleAll = (on: boolean) => setSelected(on ? new Set(tasks.map((t) => t.id)) : new Set());
  const clearSelection = () => setSelected(new Set());

  // The refused sign-off's hint. The *message* is the toast the ticket screen
  // already raised — this is only the mark on the rows it was about, so there is
  // no banner standing over the grid. It fades on its own, and `unsettled` is
  // read live, so settling the last row clears the marks without the timer.
  const [hinting, setHinting] = useState(false);
  useEffect(() => {
    if (!hintNonce) return;
    setHinting(true);
    // A one-second flash on the blocking rows (client request).
    const timer = setTimeout(() => setHinting(false), 1000);
    return () => clearTimeout(timer);
  }, [hintNonce]);
  // A row blocks resolving while it is unfinished or not yet acknowledged.
  const blocks = (t: Task) => !isSettledTask(t.status) || !t.acknowledgedAt;
  const hint = hinting && tasks.some(blocks);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['ticket-tasks', ticketId] });
    qc.invalidateQueries({ queryKey: ['ticket-task'] });
    qc.invalidateQueries({ queryKey: ['ticket-activity', ticketId] });
    // The ticket's open-task count gates resolving it, so the ticket itself still
    // has to be refetched.
    qc.invalidateQueries({ queryKey: ['tickets', ticketId] });
    // So do the technical assistance categories' task counts (Details tab).
    qc.invalidateQueries({ queryKey: ['ticket-tech', ticketId] });
  };
  const closeAdd = () => {
    setAddOpen(false);
    setDescription(''); setAssignee(''); setDueDate(''); setTechnical(false); setTrRequired(false);
    setForEntry(''); setFollowsTask(null);
  };
  const openAdd = () => {
    setForEntry('');
    // A lead's own task starts with the lead, who hands it to a consultant.
    setAssignee(addsAsLead && user ? user.id : '');
    setAddOpen(true);
  };
  // "Create another task and assign it to another consultant."
  const followUp = (t: Task) => {
    setFollowsTask(t);
    setForEntry(t.techAssistanceId ?? '');
    setDescription(t.description?.trim() || t.title);
    setAssignee('');
    setAddOpen(true);
  };
  // The agents a task of this kind may go to (everyone when categories are off).
  const teamFor = (entryId?: string | null, lead?: string | null): UserOption[] => {
    if (!enforced) return users;
    const entry = tech?.entries.find((e) => e.id === entryId);
    if (entry) return entry.taskTeam;
    // A lead's own Tech task: the teams of the categories that lead runs here.
    if (lead) {
      const byId = new Map<string, UserOption>();
      for (const e of tech!.entries) if (e.consultantUserId === lead) for (const u of e.taskTeam) byId.set(u.id, u);
      return [...byId.values()];
    }
    return tech!.functionalTeam.length ? tech!.functionalTeam : users;
  };
  const addTeam = (addsAsLead && !forEntry ? leadTeam : teamFor(forEntry))
    .filter((u) => u.id !== followsTask?.assigneeUserId);
  // Technical assistance stays out of the planner for now (client request): a
  // category task, a lead's own Tech task or the Technical assistance tick is
  // created straight here, without an estimate.
  const technicalAdd = !!forEntry || addsAsLead || technical;
  const create = useMutation({
    mutationFn: (slot: PlannerSlot | null) => api.post(`/api/tickets/${ticketId}/tasks`, {
      // One field describes a task (client request): the server derives its title from it.
      description: description.trim(),
      // Planned: the block's length is the estimate (the server sets it).
      assigneeUserId: slot?.assigneeUserId ?? (assignee || undefined),
      dueDate: dueDate || undefined,
      technicalAssistance: technical || undefined,
      techAssistanceId: forEntry || undefined,
      followsTaskId: followsTask?.id,
      trRequired: (usesTransports && trRequired) || undefined,
      ...(slot && { plan: { date: slot.date, startMinute: slot.startMinute, minutes: slot.minutes } }),
    }),
    onSuccess: (_res, slot) => {
      invalidate();
      qc.invalidateQueries({ queryKey: ['ticket-tech', ticketId] });
      planCreated.current = true;
      closeAdd();
      toast.success(slot ? 'Task created and planned' : 'Task created');
    },
    // The planner shows the refusal and stays open on the slot.
  });
  /**
   * Add task's **Create** (client request): description and assignee are required,
   * and the task goes to the Resource planner — dropped on the assignee's (or
   * another offered person's) free slots and stretched to its length, which is
   * its estimate. It is created when that slot is confirmed.
   */
  const startPlanning = () => {
    if (!description.trim()) return toast.error('Describe the task');
    if (!assignee) return toast.error('Pick an assignee — every task is planned on someone’s row');
    if (technicalAdd) {
      create.mutate(null, { onError: (e: any) => toast.error(e.response?.data?.message || 'Error creating task') });
      return;
    }
    const who = addTeam.find((u) => u.id === assignee) ?? (techLead.data?.lead?.id === assignee ? techLead.data.lead : null);
    setPlanFor({
      kind: 'new', title: description.trim().split('\n')[0].slice(0, 120), description: description.trim(),
      assigneeUserId: assignee, assigneeName: who ? (who.name?.trim() || who.username) : 'the assignee', label: 'New task',
      allowedAssignees: addTeam.map((u) => u.id),
    });
    planCreated.current = false;
    setAddOpen(false);
  };

  // The head's sign-off on a completed technical task.
  const closeTask = useMutation({
    mutationFn: (taskId: string) => api.post(`/api/tickets/${ticketId}/tasks/${taskId}/close`),
    onSuccess: () => { invalidate(); qc.invalidateQueries({ queryKey: ['ticket-tech', ticketId] }); toast.success('Task closed'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error closing task'),
  });

  /**
   * A status picked in the grid never writes from the pill (client request — no
   * auto-save on the ticket screen). It opens the task's edit screen with the
   * move queued, and that screen's Save applies it — asking there for whatever
   * the move needs: the hours for **Completed**, an assignee for **In progress**
   * on an unassigned task, a reason for leaving Completed.
   */
  const askStatus = (task: Task, to: string) => {
    setPendingStatus(to);
    setOpenTaskId(task.id);
  };

  const openTask = (taskId: string) => {
    setPendingStatus(null);
    setOpenTaskId(taskId);
  };

  const invalidateWorklogs = useWorklogInvalidate(ticketId);
  const remove = useMutation({
    mutationFn: (taskId: string) => api.delete(`/api/tickets/${ticketId}/tasks/${taskId}`),
    // The task takes its logged hours with it, so this has to clear everything a
    // worklog delete clears — the header chip, the support-hours pool and the
    // customer's own product screens all read those.
    onSuccess: (res) => {
      invalidate();
      invalidateWorklogs();
      qc.invalidateQueries({ queryKey: ['ticket-tech', ticketId] });
      setOpenTaskId(null);
      const { worklogsRemoved = 0, hoursRemoved = 0, categoryWithdrawn } = res.data ?? {};
      toast.success((worklogsRemoved
        ? `Task deleted · ${hrs(hoursRemoved)} credited back to the support hours`
        : 'Task deleted') + (categoryWithdrawn ? ` · ${categoryWithdrawn} unticked` : ''));
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error removing task'),
  });

  // Deleting a task destroys the hours booked against it and credits them back to
  // the customer's pool, so say what will go before it goes.
  const confirmRemove = async (t: Task) => {
    const booked = logs.filter((l) => l.taskId === t.id).reduce((sum, l) => sum + Number(l.hours), 0);
    const ok = await confirm({
      title: `Delete "${t.title}"?`,
      description: booked > 0
        ? `${hrs(booked)} logged against this task will be deleted too and credited back to the customer's support hours. This cannot be undone.`
        : 'This also removes its comments and status history. This cannot be undone.',
      destructive: true,
      confirmText: 'Delete',
    });
    if (ok) remove.mutate(t.id);
  };

  // Bulk actions run one at a time, not in parallel: deleting a task reverses its
  // hours against the customer's support-hours ledger, and concurrent writes to
  // the same month's row would race each other.
  const [bulkBusy, setBulkBusy] = useState(false);
  const runBulk = async (label: string, fn: (t: Task) => Promise<unknown>) => {
    setBulkBusy(true);
    let done = 0;
    const failures: string[] = [];
    for (const t of chosen) {
      try { await fn(t); done += 1; } catch (e: any) {
        failures.push(e?.response?.data?.message || t.title);
      }
    }
    setBulkBusy(false);
    clearSelection();
    invalidate();
    invalidateWorklogs();
    if (done) toast.success(`${label} ${done} task${done === 1 ? '' : 's'}`);
    // Named rather than counted — a refusal is nearly always a permission rule,
    // and the reason is the useful half.
    if (failures.length) toast.error(`${failures.length} failed · ${failures[0]}`);
  };

  // There is no bulk status move (client request) — a status is changed on the
  // task's own edit screen, where whatever the move needs can be asked for.
  const bulkAssign = (assigneeUserId: string) =>
    runBulk('Reassigned', (t) => api.patch(`/api/tickets/${ticketId}/tasks/${t.id}`, { assigneeUserId }));
  // One request for every ticked task, so the server checks them as a set: all
  // finished, or none acknowledged.
  const [acknowledging, setAcknowledging] = useState(false);
  const bulkAcknowledge = async () => {
    setAcknowledging(true);
    try {
      const { data } = await api.post(`/api/tickets/${ticketId}/tasks/acknowledge`, { taskIds: chosen.map((t) => t.id) });
      toast.success(data.acknowledged
        ? `Acknowledged ${data.acknowledged} task${data.acknowledged === 1 ? '' : 's'}`
        : 'Already acknowledged');
      clearSelection();
      invalidate();
    } catch (e: any) {
      toast.error(e?.response?.data?.message || 'Could not acknowledge the tasks');
    } finally {
      setAcknowledging(false);
    }
  };
  // An acknowledgement stays through a reopen (client request); this takes it
  // back, for every ticked task that carries one.
  const bulkUnacknowledge = async () => {
    setAcknowledging(true);
    try {
      const { data } = await api.post(`/api/tickets/${ticketId}/tasks/unacknowledge`, { taskIds: chosen.map((t) => t.id) });
      toast.success(`Unacknowledged ${data.unacknowledged} task${data.unacknowledged === 1 ? '' : 's'}`);
      clearSelection();
      invalidate();
    } catch (e: any) {
      toast.error(e?.response?.data?.message || 'Could not unacknowledge the tasks');
    } finally {
      setAcknowledging(false);
    }
  };
  const unfinishedChosen = chosen.filter((t) => !isSettledTask(t.status));
  const ackedChosen = chosen.filter((t) => !!t.acknowledgedAt);
  const bulkDelete = async () => {
    const booked = chosen.reduce(
      (sum, t) => sum + logs.filter((l) => l.taskId === t.id).reduce((n, l) => n + Number(l.hours), 0),
      0,
    );
    const ok = await confirm({
      title: `Delete ${chosen.length} task${chosen.length === 1 ? '' : 's'}?`,
      description: booked > 0
        ? `${hrs(booked)} logged against them will be deleted too and credited back to the customer's support hours. This cannot be undone.`
        : 'This also removes their comments and status history. This cannot be undone.',
      destructive: true,
      confirmText: 'Delete',
    });
    if (ok) await runBulk('Deleted', (t) => api.delete(`/api/tickets/${ticketId}/tasks/${t.id}`));
  };


  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <Dialog open={addOpen} onOpenChange={(o) => { if (!o) closeAdd(); }}>
          <DialogContent>
            <DialogHeader><DialogTitle>{followsTask ? 'Add follow-up task' : 'Add task'}</DialogTitle></DialogHeader>
            <div className="space-y-4">
              {followsTask && (
                <p className="text-sm text-muted-foreground">
                  Takes over from {taskCode(followsTask)}, which {followsTask.assigneeName ?? 'its assignee'} was unable to complete.
                </p>
              )}
              {addsAsLead && !followsTask && (
                <p className="text-sm text-muted-foreground">
                  A technical task — labelled Tech, given to you or one of your consultants, and reviewed by you.
                </p>
              )}
              {/* One field describes a task (client request) — no Title. */}
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Description <span className="text-red-600">*</span></label>
                <Textarea
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="What does this task involve?"
                />
              </div>
              {/* No Estimated hours (client request): a planned task's length on
                  the Resource planner is its estimate; a technical task, created
                  here without the planner, has none. */}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Due date</label>
                  <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Assignee <span className="text-destructive">*</span></label>
                {/* Type-to-search, like the edit screen's — the agent list is
                    long enough that scrolling it to find one name is the slow
                    way round. Unassigned is a real option here rather than just
                    the empty state, so a pick can be taken back. */}
                <Combobox
                  value={assignee}
                  options={addTeam.map((u) => ({ value: u.id, label: staffLabel(u) }))}
                  onChange={setAssignee}
                  placeholder="Select assignee"
                  emptyText="No agent matches that"
                  maxRows={5}
                />
              </div>
              {/* Optional. Blocked (with the reason on hover) when no technical
                  lead applies to this ticket's product line. */}
              {!enforced && <label
                title={techLead.data && !techLead.data.lead ? techLead.data.reason ?? 'Assign a technical lead first' : undefined}
                className={`flex w-fit items-center gap-2 text-sm font-medium ${techBlocked ? 'cursor-not-allowed text-muted-foreground' : 'cursor-pointer'}`}
              >
                {/* A darker outline than the default, which vanishes on the white dialog. */}
                <Checkbox
                  className="border-muted-foreground"
                  checked={technical}
                  disabled={techBlocked}
                  onCheckedChange={(v) => {
                    const on = v === true;
                    setTechnical(on);
                    const lead = techLead.data?.lead;
                    if (on && lead) setAssignee(lead.id);
                    else if (!on && lead && assignee === lead.id) setAssignee('');
                  }}
                />
                Technical assistance
                {technical && techLead.data?.lead && (
                  <span className="text-xs font-normal text-muted-foreground">· goes to the technical lead, {staffLabel(techLead.data.lead)}</span>
                )}
              </label>}
              {usesTransports && (
                <label className="flex w-fit cursor-pointer items-start gap-2 text-sm font-medium">
                  <Checkbox className="mt-0.5 border-muted-foreground" checked={trRequired} onCheckedChange={(v) => setTrRequired(v === true)} />
                  <span>
                    TR required
                    <span className="block text-xs font-normal text-muted-foreground">This task changes the SAP system — it needs a Transport Request and shows on TR Review until one is added.</span>
                  </span>
                </label>
              )}
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={closeAdd}>Cancel</Button>
              <Button onClick={startPlanning} disabled={!description.trim() || create.isPending}
                title={technicalAdd ? undefined : 'Opens the Resource planner — the task is created once it is placed there'}>
                Create
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <ResourcePlannerDialog
          open={!!planFor}
          onOpenChange={(o) => {
            if (o) return;
            // Cancelled: nothing was created — back to the form, fields kept.
            if (!planCreated.current) setAddOpen(true);
            planCreated.current = false;
            setPlanFor(null);
          }}
          ticketId={ticketId}
          draft={planFor}
          onConfirm={(slot) => create.mutateAsync(slot)}
        />

        {/* Only present while something is ticked, so the grid is uncluttered at
            rest and the actions appear exactly when they can be used. */}
        {chosen.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2">
            <span className="text-sm font-medium text-foreground">
              {chosen.length} selected
            </span>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {mayAcknowledge && (
                <Button size="sm" variant="outline" disabled={bulkBusy || acknowledging || unfinishedChosen.length > 0}
                  className="text-emerald-700 hover:text-emerald-700 dark:text-emerald-400"
                  title={unfinishedChosen.length
                    ? `${unfinishedChosen.map(taskCode).join(', ')} ${unfinishedChosen.length === 1 ? 'is' : 'are'} not finished — only a Completed, Cancelled or Unable to complete task can be acknowledged`
                    : 'Accept the ticked tasks — every task must be acknowledged before the ticket can be resolved'}
                  onClick={bulkAcknowledge}>
                  <CheckCheck className="size-4" /> Acknowledge
                </Button>
              )}
              {mayAcknowledge && ackedChosen.length > 0 && (
                <Button size="sm" variant="outline" disabled={bulkBusy || acknowledging}
                  title="Take the acknowledgement back on the ticked tasks"
                  onClick={bulkUnacknowledge}>
                  <Undo2 className="size-4" /> Unacknowledge
                </Button>
              )}
              {/* Assign is typeable (client request): pick from the list or type a
                  name to narrow it; the pick reassigns every ticked task. The
                  reason it is closed shows on hover (a span — a disabled control
                  shows no tooltip). */}
              <span title={chosen.every(mayReassign) ? 'Assign the ticked tasks'
                : chosen.some(isLockedFinish) ? 'A completed or cancelled task keeps its assignee — reopen it first'
                  : 'Only the technical lead or an admin can reassign a technical task'}>
                <Combobox
                  size="sm" className="w-52" value="" placeholder="Assign to…" emptyText="No agent matches that" maxRows={6}
                  disabled={bulkBusy || !chosen.every(mayReassign)}
                  options={[{ value: '__none__', label: 'Unassigned' }, ...users.map((u) => ({ value: u.id, label: staffLabel(u) }))]}
                  onChange={(v) => { if (v) bulkAssign(v === '__none__' ? '' : v); }}
                />
              </span>

              {chosen.every(mayDelete) && (
                <Button size="sm" variant="outline" disabled={bulkBusy}
                  className="text-destructive hover:text-destructive" onClick={bulkDelete}>
                  <Trash2 className="size-4" /> Delete
                </Button>
              )}
              <Button size="sm" variant="ghost" disabled={bulkBusy} onClick={clearSelection}>Clear</Button>
            </div>
          </div>
        )}

        <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableHeader>
            {/* Task takes w-full so it absorbs the slack: the rest size to their
                content instead of the table spreading a gap through every cell.
                Everything is left-aligned so each heading sits over its own
                values. The ticket's running total isn't repeated here — the page
                header's "Time spent" chip already carries it. */}
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              <TableHead className="border-r p-0">
                <div className="flex w-14 items-center justify-center">
                  <Checkbox
                    aria-label="Select all tasks"
                    disabled={tasks.length === 0}
                    // Indeterminate whenever the tick is partial, so the header
                    // never claims everything is selected when it isn't.
                    checked={allChosen ? true : chosen.length > 0 ? 'indeterminate' : false}
                    onCheckedChange={(v) => toggleAll(v === true)}
                  />
                </div>
              </TableHead>
              <TableHead className="border-r"><HeadLabel icon={Hash}>Task ID</HeadLabel></TableHead>
              <TableHead className="w-full border-r"><HeadLabel icon={AlignLeft}>Task</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={CircleDot}>Status</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={AtSign}>Assignee</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={Calendar}>Due</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={Timer}>Time spent</HeadLabel></TableHead>
              {usesTransports && <TableHead className="border-r"><HeadLabel icon={Truck}>TR</HeadLabel></TableHead>}
              <TableHead className="w-px" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {tasks.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={usesTransports ? 9 : 8} className="text-center text-muted-foreground">No tasks yet.</TableCell>
              </TableRow>
            ) : tasks.map((t) => {
              // Which moves this viewer may make; one choice (the current) = read-only.
              const choices = taskStatusChoices(t.status, rightsFor(t));
              const canEditStatus = choices.length > 1;
              const spent = Number(t.hoursSpent ?? 0);
              // Every cell that carries a control stops the click, or using it
              // also opens the edit dialog the row opens.
              const stop = {
                onClick: (e: SyntheticEvent) => e.stopPropagation(),
                onKeyDown: (e: SyntheticEvent) => e.stopPropagation(),
              };
              return (
                <TableRow
                  key={t.id}
                  // Marked amber only while the hint is up, and only on the rows
                  // that are actually blocking the sign-off.
                  className={`cursor-pointer transition-colors duration-300 ${
                    hint && blocks(t)
                      ? 'bg-amber-50 hover:bg-amber-100/70 dark:bg-amber-950/30 dark:hover:bg-amber-950/40'
                      : ''
                  }`}
                  data-state={selected.has(t.id) ? 'selected' : undefined}
                  onClick={() => openTask(t.id)}
                >
                  <TableCell className="border-r p-0" {...stop}>
                    <div className="flex w-14 items-center justify-center py-3">
                      <Checkbox
                        aria-label={`Select ${t.title}`}
                        checked={selected.has(t.id)}
                        onCheckedChange={(v) => toggleOne(t.id, v === true)}
                      />
                    </div>
                  </TableCell>

                  {/* The task's own id, so a task can be named in a comment or a
                      call without quoting its whole title. Per ticket, and never
                      reused once a task is deleted. */}
                  <TableCell className="border-r font-mono text-xs whitespace-nowrap text-muted-foreground">
                    {taskCode(t)}
                  </TableCell>

                  <TableCell className={`w-full border-r whitespace-normal ${t.status === 'CANCELLED' ? 'text-muted-foreground line-through' : 'text-foreground'}`}>
                    {t.title}
                    {t.technicalAssistance && (
                      <span title="Raised for technical assistance" className="ml-1.5 inline-block rounded bg-sky-100 px-1 align-middle text-[9px] leading-[14px] font-semibold tracking-wide text-sky-700 uppercase no-underline dark:bg-sky-500/15 dark:text-sky-300">
                        Tech
                      </span>
                    )}
                    {t.status === 'CANCELLED' && <span className="ml-2 text-xs no-underline">(cancelled)</span>}
                    {t.acknowledgedAt && (
                      <span
                        className="ml-2 text-xs text-emerald-700 no-underline dark:text-emerald-400"
                        title={`Acknowledged${t.acknowledgedByName ? ` by ${t.acknowledgedByName}` : ''} · ${fmtDateTime(t.acknowledgedAt)}`}
                      >
                        (acknowledged)
                      </span>
                    )}
                    {isUnfinishedTask(t.status) && t.outcomeNote && (
                      <span className="block text-xs text-muted-foreground no-underline">{t.outcomeNote}</span>
                    )}
                  </TableCell>

                  {/* The status is the task's clock: every change is stamped, and
                      the trail is what the edit screen shows as its audit.
                      Rendered as a bare pill — the select's box, padding and
                      shadow are stripped so a column of these reads at a glance,
                      and the chevron fades in on hover to say it is still
                      editable. Picking a value opens the edit screen rather than
                      writing: that is where the time it took is entered. */}
                  <TableCell className="border-r" {...stop}>
                    <Select
                      value={t.status}
                      disabled={!canEditStatus}
                      onValueChange={(v) => {
                        if (!v || v === t.status) return;
                        askStatus(t, v);
                      }}
                    >
                      <SelectTrigger
                        size="sm"
                        className="w-auto gap-1 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 disabled:opacity-100 [&>svg]:opacity-0 [&>svg]:transition-opacity hover:[&>svg]:opacity-60 data-[state=open]:[&>svg]:opacity-60"
                      >
                        <span className={`rounded px-1.5 py-0.5 text-xs font-bold uppercase ${taskStatusPill(t.status)}`}>
                          {taskStatusLabel(t.status)}
                        </span>
                      </SelectTrigger>
                      <SelectContent>
                        {choices.map((s) => (
                          <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </TableCell>

                  <TableCell className="border-r">
                    {t.assigneeName ? (
                      <span className="flex items-center gap-2">
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">
                          {t.assigneeName.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase()}
                        </span>
                        <span className="text-foreground">{t.assigneeName}</span>
                      </span>
                    ) : (
                      <span className="text-muted-foreground">Unassigned</span>
                    )}
                  </TableCell>

                  <TableCell className="border-r">
                    {t.dueDate
                      ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-foreground">{fmtDate(t.dueDate)}</span>
                      : <span className="text-muted-foreground">—</span>}
                  </TableCell>

                  <TableCell
                    className={`border-r tabular-nums whitespace-nowrap ${spent > 0 ? 'font-semibold text-foreground' : 'text-muted-foreground'}`}
                    title="Time logged against this task and charged to the contract"
                  >
                    {spent > 0 ? hrs(spent) : '—'}
                  </TableCell>

                  {usesTransports && (
                    <TableCell className="border-r whitespace-nowrap" {...stop}>
                      {(() => {
                        const s = trSummary(t.trRequired, t.transportStatuses, t.status);
                        if (!s) return <span className="text-muted-foreground">—</span>;
                        return (
                          <button type="button" title={s.title} onClick={() => setTrFor(t)}
                            className={s.pending ? `rounded px-1.5 py-0.5 text-xs font-bold uppercase ${trPill('PENDING')}` : 'flex items-center gap-1 text-xs text-foreground hover:underline'}>
                            {!s.pending && <Truck className="size-3.5 text-muted-foreground" />}{s.text}
                          </button>
                        );
                      })()}
                    </TableCell>
                  )}

                  <TableCell className="w-px whitespace-nowrap" {...stop}>
                    <div className="flex items-center justify-end">
                      {!frozen && !!leadOf(t) && isCompleted(t) && !t.reviewedAt && (isAdmin || ownsCategory(t)) && (
                        <Button size="icon" variant="ghost" className="size-8 text-emerald-600" title="Review and close"
                          onClick={() => closeTask.mutate(t.id)}>
                          <CheckCheck className="size-4" />
                        </Button>
                      )}
                      {!frozen && t.status === NOT_COMPLETED_TASK_STATUS && rightsFor(t).head && (
                        <Button size="icon" variant="ghost" className="size-8" title="Create follow-up task"
                          onClick={() => followUp(t)}>
                          <Forward className="size-4" />
                        </Button>
                      )}
                      <Button
                        size="icon" variant="ghost" className="size-8"
                        title="Edit task"
                        onClick={() => openTask(t.id)}
                      >
                        <Pencil className="size-4" />
                      </Button>
                      {mayDelete(t) && (
                        <Button
                          size="icon" variant="ghost" className="size-8 text-destructive hover:text-destructive"
                          title="Delete task"
                          onClick={() => confirmRemove(t)}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
            {/* The foot of the grid is where a new row is added, so that is where
                the control lives — not in a band of its own above the table. */}
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={usesTransports ? 9 : 8} className="p-0">
                {viewOnly && !(plansTasks && !settled) ? (
                  <p className="px-3 py-2.5 text-sm text-muted-foreground">
                    Your team member’s ticket — its tasks are read-only to you.
                  </p>
                ) : settled ? (
                  <p className="px-3 py-2.5 text-sm text-muted-foreground">
                    This ticket is resolved — its tasks are read-only until it is reopened.
                  </p>
                ) : !mayAdd ? (
                  <p className="px-3 py-2.5 text-sm text-muted-foreground">
                    Tasks are added by the ticket’s functional lead, its agent or a technical lead on it.
                  </p>
                ) : (
                <button
                  type="button"
                  onClick={() => openAdd()}
                  className="flex w-full items-center gap-2 px-3 py-2.5 text-sm text-muted-foreground hover:bg-muted/40 hover:text-foreground"
                >
                  <Plus className="size-4" /> Add task
                </button>
                )}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
        </div>
      </div>

      {/* Time booked against the ticket itself (no task) is listed and logged on
          the Resolution tab, next to the notes it goes with. */}

      {ConfirmDialog}

      {trFor && <TaskTransportsDialog kind="TICKET_TASK" taskId={trFor.id} title={`${taskCode(trFor)} ${trFor.title}`} onClose={() => setTrFor(null)} />}

      <TicketTaskDialog
        ticketId={ticketId}
        taskId={openTaskId}
        usersFor={(t) => teamFor(t.techAssistanceId, entryOf(t) ? null : leadOf(t))}
        canTrack={(t) => mayTrack(t)}
        canEdit={(t) => mayEdit(t) || ownsCategory(t)}
        canReassign={mayReassign}
        canEditDue={mayEditDue}
        canEditDescription={mayEditDescription}
        canEditResolution={mayEditResolution}
        canDelete={mayDelete}
        rightsFor={rightsFor}
        usesTransports={usesTransports}
        pendingStatus={pendingStatus}
        onPendingHandled={() => setPendingStatus(null)}
        onClose={() => { setOpenTaskId(null); setPendingStatus(null); }}
        onDelete={(taskId) => {
          const t = tasks.find((x) => x.id === taskId);
          if (t) confirmRemove(t);
        }}
      />
    </div>
  );
}

/**
 * A column heading: its icon, then its label. Muted and small, so the headings
 * read as chrome and the values below them carry the weight.
 */
function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      {children}
    </span>
  );
}
