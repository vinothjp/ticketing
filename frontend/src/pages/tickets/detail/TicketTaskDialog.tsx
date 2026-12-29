import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Trash2, Timer, Info, RotateCcw, CheckCircle2, FileText, Clock, CalendarRange, AlertTriangle, type LucideIcon } from 'lucide-react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import api from '../../../lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Combobox } from '@/components/ui/combobox';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import {
  COMPLETED_TASK_STATUS, NOT_COMPLETED_TASK_STATUS, RESOLVED_TASK_STATUS, UNRESOLVED_TASK_STATUS, hrs, isUnfinishedTask, taskCode,
  taskStatusChoices, taskStatusLabel, DEFAULT_NOT_FINISHED_REASONS, NOT_FINISHED_REASON_LIST,
} from './taskMeta';
import type { Task, UserOption } from './TasksTab';
import TaskComments from './TaskComments';
import { useTechAssistance } from './TechAssistancePanel';
import TaskTransports from '../../transports/TaskTransports';
import { Checkbox } from '@/components/ui/checkbox';
import { useWorklogInvalidate, useWorklogs } from './ticketQueries';
import { staffLabel } from '@/lib/staffLabel';
import { optionListQuery } from '@/lib/optionLists';
import { useDateFormat } from '@/lib/dateFormat';
import ResourcePlannerDialog, { type PlannerDraft } from '@/components/resource-planner/ResourcePlannerDialog';
import { overrunText, plannedMinutes } from '@/components/resource-planner/plannerMeta';

const UNASSIGNED = '__none__';

interface TaskDetail extends Task {
  description?: string | null;
  /** Times pulled back out of Completed / Unable to complete. */
  reopenCount?: number;
  /** Start of the current time round (the latest reopen), else null. */
  roundStartedAt?: string | null;
  /** One entry per round — a reopen ends one and starts the next (`taskRounds`). */
  rounds?: TaskRound[];
}
interface TaskRound {
  round: number;
  hours: number;
  settled: { status: string; at: string; by: string | null; reason?: string | null } | null;
  resolutionNotes: string | null;
  reopened: { at: string; by: string | null; reason: string | null } | null;
}

/** A hover-only hint beside a label — no line of text taking up space. */
const Hint = ({ text }: { text: string }) => (
  <span className="ml-1 inline-flex cursor-help align-middle text-muted-foreground" title={text}>
    <Info className="size-3.5" />
  </span>
);

const toDateInput = (v?: string | null) => (v ? new Date(v).toISOString().slice(0, 10) : '');

/**
 * One task's edit screen — the single door the grid's row click and its Edit
 * action both open.
 *
 * It carries the task's own fields (title, status, assignee, due date, estimate,
 * description), the time booked against it, and its comment thread. **Nothing
 * saves on change** (client request — no auto-save anywhere on the ticket
 * screen): every field, and any status move — picked here, or handed over by the
 * grid as `pendingStatus` — is a draft until the footer's **Save**, which writes
 * them in one PATCH. Closing with unsaved changes asks first. A move to Completed
 * asks for the hours it cost, prefilled from the estimate less what is already
 * booked. Comments keep their own Post button, as on every screen.
 */
export default function TicketTaskDialog({
  ticketId,
  taskId,
  usersFor,
  canTrack,
  canEdit,
  canReassign = () => true,
  canEditDue = () => true,
  canEditDescription,
  canEditResolution = () => false,
  rightsFor,
  usesTransports = false,
  pendingStatus,
  onPendingHandled,
  onClose,
  onDelete,
  canDelete,
}: {
  ticketId: string;
  taskId: string | null;
  /** The agents this task may be given to. */
  usersFor: (task: Task) => UserOption[];
  canTrack: (task: Task) => boolean;
  /** Title, description, assignee and due date: the ticket's agent, the task's assignee, or an admin. */
  canEdit: (task: Task) => boolean;
  /** Changing the assignee — on a technical task, its lead, the ticket's functional side or an Admin only. */
  canReassign?: (task: Task) => boolean;
  /** The due date — on a technical task, the lead's (not its consultant's) to change. */
  canEditDue?: (task: Task) => boolean;
  /** The description — on a technical task, the functional side's (or whoever raised it). Defaults to `canEdit`. */
  canEditDescription?: (task: Task) => boolean;
  /** A technical task's resolution notes — its consultant's, its lead's or an Admin's. */
  canEditResolution?: (task: Task) => boolean;
  /** Which status moves the viewer may make on this task. */
  rightsFor: (task: Task) => { track: boolean; head: boolean; reopen: boolean; complete?: boolean; technical?: boolean; timeOptional?: boolean };
  /** The ticket's product is SAP S/4HANA — the TR required tick and the task's TRs show. */
  usesTransports?: boolean;
  /** A move picked in the grid, queued for the panel below rather than written there. */
  pendingStatus?: string | null;
  /** Clears that queued move once it has been confirmed or dropped. */
  onPendingHandled: () => void;
  onClose: () => void;
  onDelete: (taskId: string) => void;
  /** Whether the viewer may delete this task — not the consultant it was handed to. */
  canDelete: (task: Task) => boolean;
}) {
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [resolution, setResolution] = useState('');
  // A status picked *here*. The move queued by the grid arrives as a prop, so the
  // panel is derived from the two rather than copied into state by an effect —
  // an effect would re-prefill a box the consultant had already corrected on
  // every refetch.
  const [picked, setPicked] = useState<string | null>(null);
  // Null means untouched, so the box shows the suggestion below; a typed value —
  // an empty string included — is the consultant's and is left alone.
  const [logDraft, setLogDraft] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  // Why the work was not finished (Not resolved / Not completed).
  // null = untouched, so a lead taking a Not resolved task to Not completed starts
  // from the consultant's own reason (below) rather than a blank box.
  const [outcomeDraft, setOutcomeDraft] = useState<string | null>(null);
  // Why a technical task is being cancelled (client request) — free text.
  const [cancelDraft, setCancelDraft] = useState('');
  // Assignee and due date drafts; null = untouched (the stored value shows).
  // '' for the assignee means Unassigned.
  const [assigneeDraft, setAssigneeDraft] = useState<string | null>(null);
  const [dueDraft, setDueDraft] = useState<string | null>(null);
  // The TR required tick (SAP S/4HANA); null = untouched.
  const [trDraft, setTrDraft] = useState<boolean | null>(null);
  // Another task opened in the same dialog starts clean.
  const [draftFor, setDraftFor] = useState(taskId);
  if (draftFor !== taskId) { setDraftFor(taskId); setAssigneeDraft(null); setDueDraft(null); setTrDraft(null); }

  const { data: task } = useQuery<TaskDetail>({
    queryKey: ['ticket-task', taskId],
    queryFn: async () => (await api.get(`/api/tickets/${ticketId}/tasks/${taskId}`)).data,
    enabled: !!taskId,
  });

  // Hydrate the free-text drafts from the saved content, not from the query's
  // object identity — a refetch on window focus hands back a new object every
  // time and would wipe whatever is half-typed.
  const savedText = JSON.stringify([task?.title, task?.description, task?.resolutionNotes]);
  useEffect(() => {
    setTitle(task?.title ?? '');
    setDescription(task?.description ?? '');
    setResolution(task?.resolutionNotes ?? '');
  }, [savedText]);

  // Hours booked against this task. Read from the one shared worklog cache the
  // Tasks tab already fills, so the dialog costs no request of its own and can
  // never disagree with the row behind it.
  const { data: logs = [] } = useWorklogs(ticketId);
  const taskLogs = logs.filter((l) => l.taskId === taskId);
  const logged = taskLogs.reduce((sum, l) => sum + Number(l.hours), 0);
  // A reopen starts a fresh time round (client request): what this round has
  // booked is what the next finish is judged on; the total is every round's sum.
  const roundStart = task?.roundStartedAt ? new Date(task.roundStartedAt).getTime() : null;
  const roundLogged = roundStart === null
    ? logged
    : taskLogs
      .filter((l) => l.createdAt && new Date(l.createdAt).getTime() >= roundStart)
      .reduce((sum, l) => sum + Number(l.hours), 0);
  const reopenCount = task?.reopenCount ?? 0;
  // A task with a Resource planner block asks for no time (client request):
  // resolving it books the block's hours, and Start / End come from the block.
  const hasBlock = !!task?.plannedStart && !!task?.plannedEnd;
  const blockHours = hasBlock
    ? ((task as Task & { plannedMinutes?: number | null }).plannedMinutes
      ?? (new Date(task!.plannedEnd!).getTime() - new Date(task!.plannedStart!).getTime()) / 60_000) / 60
    : 0;

  const completed = task?.status === COMPLETED_TASK_STATUS;
  // The move handed over by the grid, ignored once the task already stands there.
  const queued = pendingStatus && task && pendingStatus !== task.status ? pendingStatus : null;
  const pending = picked ?? queued;
  // Leaving Completed is a reopen: it answers to a wider right and demands a
  // reason instead of an hours figure — the work was already booked when the task
  // was closed, so pulling it back open charges nothing.
  const reopening = (!!pending && pending !== NOT_COMPLETED_TASK_STATUS
    && (completed || task?.status === NOT_COMPLETED_TASK_STATUS))
    // Resolved back to work counts as a reopen too (client request).
    || (task?.status === RESOLVED_TASK_STATUS && (pending === 'OPEN' || pending === 'IN_PROGRESS'));
  const unfinished = isUnfinishedTask(pending);
  // The reason is picked from the `taskNotFinishedReason` option list (client request).
  const { data: reasonRows = [] } = useQuery(optionListQuery(NOT_FINISHED_REASON_LIST));
  const listed = reasonRows.filter((r) => r.isActive).sort((a, b) => a.sortOrder - b.sortOrder).map((r) => r.label || r.value);
  const reasons = listed.length ? listed : DEFAULT_NOT_FINISHED_REASONS;
  // "Not completed" after "Not resolved" starts on the reason already given, if it is still a listed one.
  const outcomePrefill = pending === 'NOT_COMPLETED' && task?.status === 'UNRESOLVED' && reasons.includes(task.outcomeNote ?? '')
    ? task.outcomeNote ?? '' : '';
  const outcomeText = outcomeDraft ?? outcomePrefill;
  // Time is asked for on **completion only**. Starting a task, pausing it or
  // cancelling one costs the customer nothing at the moment it happens; the
  // hours are what the finished task actually took, entered once, on the way
  // out. Until then the estimate is all the screen shows, and it is read-only.
  // Resolved books the consultant's own hours; the lead's Completed after it
  // asks only when nothing has been booked yet.
  const fromResolved = task?.status === RESOLVED_TASK_STATUS;
  const asksForTime = !hasBlock && !reopening && ((pending === COMPLETED_TASK_STATUS && !(fromResolved && roundLogged > 0))
    || pending === RESOLVED_TASK_STATUS || pending === UNRESOLVED_TASK_STATUS
    // The head's "Not completed" asks only when nobody has booked this round's time yet.
    || (pending === NOT_COMPLETED_TASK_STATUS && roundLogged <= 0));
  // Work in progress is somebody's work, so starting an unassigned task waits on
  // one. There is no second picker for it: the hint points at the Assignee field
  // the form already has, and both go out together on Save. Mirrors the same refusal
  // in `TasksService.update`.
  const assigneeNow = assigneeDraft ?? task?.assigneeUserId ?? '';
  const dueNow = dueDraft ?? toDateInput(task?.dueDate);
  const asksForAssignee = pending === 'IN_PROGRESS' && !assigneeNow;
  const trNow = trDraft ?? !!task?.trRequired;
  // The fields that differ from what is stored — what Save sends.
  const fieldChanges = (): Record<string, unknown> => {
    if (!task) return {};
    const c: Record<string, unknown> = {};
    if (title.trim() !== (task.title ?? '').trim()) c.title = title.trim();
    if (description.trim() !== (task.description ?? '').trim()) c.description = description.trim();
    if (resolution.trim() !== (task.resolutionNotes ?? '').trim()) c.resolutionNotes = resolution.trim();
    if (assigneeNow !== (task.assigneeUserId ?? '')) c.assigneeUserId = assigneeNow;
    if (dueNow !== toDateInput(task.dueDate)) c.dueDate = dueNow || null;
    if (usesTransports && trNow !== !!task.trRequired) c.trRequired = trNow;
    return c;
  };
  const dirty = !!pending || Object.keys(fieldChanges()).length > 0;

  // Unassigned leads, then every agent. A task is routinely raised with nobody
  // on it, so clearing the field has to be as reachable as picking someone.
  const assigneeOptions = [
    { value: UNASSIGNED, label: 'Unassigned' },
    ...(task ? usersFor(task) : []).map((u) => ({ value: u.id, label: staffLabel(u) })),
    // Whoever holds it now is always shown, listed or not.
    ...(task?.assigneeUserId && !usersFor(task).some((u) => u.id === task.assigneeUserId)
      ? [{ value: task.assigneeUserId, label: task.assigneeName ?? 'Current assignee' }]
      : []),
  ];

  /**
   * What the log-time box opens with: the estimate the task was raised with,
   * less what has already been booked against it. So the first move on a task
   * offers the whole estimate, and a second one offers what is left rather than
   * charging the estimate twice.
   */
  const suggested = () => {
    const est = Number(task?.estimatedHours ?? 0);
    // A reopened round starts blank — the estimate was spent on the first one.
    if (reopenCount > 0) return '';
    const left = Math.round(Math.max(0, est - logged) * 100) / 100;
    return left > 0 ? String(left) : '';
  };

  // What the box actually shows: the consultant's own figure once they have
  // touched it, the suggestion until then.
  const logValue = logDraft ?? suggested();

  // Scroll the Assignee field into view the moment a queued Start starts waiting
  // on it — the dialog body scrolls, and the field sits above the panel that
  // names it, so on a long task it would otherwise be off-screen.
  const assigneeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (asksForAssignee) assigneeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [asksForAssignee]);

  const invalidateWorklogs = useWorklogInvalidate(ticketId);
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['ticket-task', taskId] });
    qc.invalidateQueries({ queryKey: ['ticket-tasks', ticketId] });
    qc.invalidateQueries({ queryKey: ['ticket-activity', ticketId] });
    qc.invalidateQueries({ queryKey: ['tickets', ticketId] });
    // A technical task's move changes its category's counts (Details tab).
    qc.invalidateQueries({ queryKey: ['ticket-tech', ticketId] });
  };
  /**
   * Save: the changed fields and any status move (with the time it cost) in one
   * PATCH. The billable caches are cleared too — logged hours move the ticket
   * header's chip and the customer's support-hours pool, not just this list.
   */
  const applyStatus = useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.patch(`/api/tickets/${ticketId}/tasks/${taskId}`, data),
    onSuccess: (_res, data) => {
      invalidate();
      invalidateWorklogs();
      resetDrafts();
      // A new assignee's task has lost its slot (it was the old assignee's): it
      // goes straight to the planner to be placed on the new row.
      const handedTo = typeof data.assigneeUserId === 'string' && data.assigneeUserId ? data.assigneeUserId : null;
      const next = handedTo && task && task.plannedStart
        ? replanDraftFor(task, handedTo, (() => { const u = usersFor(task).find((x) => x.id === handedTo); return u ? u.name?.trim() || u.username : null; })())
        : null;
      onClose();
      const booked = hasBlock && !data.reopenNote && task?.status !== RESOLVED_TASK_STATUS
        && (data.status === RESOLVED_TASK_STATUS || data.status === COMPLETED_TASK_STATUS || data.status === NOT_COMPLETED_TASK_STATUS);
      toast.success(data.reopenNote ? 'Task reopened' : booked ? `Task saved — ${hrs(blockHours)} booked from its planner block` : 'Task saved');
      // A reopened task's rework gets a block of its own (client request): the
      // server cleared the old one, so the planner opens for the new one.
      const rework = !next && !!data.reopenNote && hasBlock && task?.assigneeUserId
        ? replanDraftFor(task, task.assigneeUserId, task.assigneeName)
        : null;
      if (next || rework) {
        setReplanAt(task?.plannedStart ?? null);
        setReplan(next ?? rework);
        toast.info(next ? 'Plan the task on its new assignee\'s row' : 'Plan the rework on the Resource planner');
      }
    },
    // Keep the server's message: an exhausted support-hours pool, or an excess
    // request still with its approver, is what usually refuses this.
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error updating task'),
  });

  // Clears both halves: the pick made here, and the move the grid queued — the
  // parent owns that one, so it has to be told.
  const dropPending = () => {
    setPicked(null);
    setLogDraft(null);
    setNoteDraft('');
    setOutcomeDraft(null);
    setCancelDraft('');
    onPendingHandled();
  };
  // Throws away every unsaved change: the status move and the field drafts.
  const resetDrafts = () => {
    dropPending();
    setAssigneeDraft(null);
    setDueDraft(null);
    setTrDraft(null);
    setTitle(task?.title ?? '');
    setDescription(task?.description ?? '');
    setResolution(task?.resolutionNotes ?? '');
  };
  // Any way out but Save: ask before losing changes.
  const requestClose = () => {
    if (dirty && !applyStatus.isPending && !window.confirm('Discard your unsaved changes to this task?')) return;
    resetDrafts();
    onClose();
  };

  // Two different rights. The task's *fields* — title, description, assignee,
  // due date — belong to the ticket's agent, the task's assignee or an admin
  // (`assertMayEdit`). Gating them on the status right instead left an
  // unassigned task editable by Admins alone, so nobody could even assign it.
  // The *status* — the timesheet — belongs to the task's assignee or an admin.
  const editable = !!task && canEdit(task);
  // The Resource planner for this task (client request): Plan / Re-plan, and
  // straight after a reassignment, whose slot the server clears.
  const [replan, setReplan] = useState<PlannerDraft | null>(null);
  const { data: techData } = useTechAssistance(ticketId, !!taskId);
  // The day the planner opens on: the task's slot (or, after a handover, the old one's).
  const [replanAt, setReplanAt] = useState<string | null>(null);
  const { fmtDateTime: fmtStamp } = useDateFormat();
  const replanDraftFor = (t: Task & { description?: string | null }, assigneeUserId: string | null | undefined, assigneeName?: string | null): PlannerDraft | null => {
    if (!assigneeUserId) return null;
    // Its planned length; a task never planned starts from its estimate, else one slot.
    const minutes = (t as Task & { plannedMinutes?: number | null }).plannedMinutes ?? plannedMinutes(t.estimatedHours);
    return {
      kind: 'replan', taskId: t.id, title: t.title, description: t.description ?? null, minutes,
      assigneeUserId, assigneeName: assigneeName || 'the assignee', label: taskCode(t),
    };
  };
  const plannable = !!task && (task.status === 'OPEN' || task.status === 'IN_PROGRESS');
  // Completed / Cancelled: assignee and due date stay until the task is reopened (client request).
  const finishedLock = !!task && (task.status === 'DONE' || task.status === 'CANCELLED');
  const timeOptional = !!task && !!rightsFor(task).timeOptional;
  // A technical task shows one text at a time (client request): its description
  // while it is being worked, its resolution notes once it is (being) resolved or
  // completed. Each side writes its own and reads the other's as plain text.
  const shownStatus = pending ?? task?.status;
  const showsResolution = !!task
    && (shownStatus === RESOLVED_TASK_STATUS || shownStatus === COMPLETED_TASK_STATUS);
  const cancelling = pending === 'CANCELLED';
  const descriptionEditable = !!task && (canEditDescription ? canEditDescription(task) : editable);
  // Locked once Completed / Unable to complete (client request) — a reopen changes them.
  const resolutionEditable = !!task && canEditResolution(task)
    && task.status !== COMPLETED_TASK_STATUS && task.status !== NOT_COMPLETED_TASK_STATUS;
  const choices = task
    ? taskStatusChoices(task.status, { ...rightsFor(task), track: canTrack(task) })
    : [];
  const statusEditable = choices.length > 1;
  // Once given up on, the task stays against that consultant.
  const lockedAssignee = isUnfinishedTask(pending ?? task?.status);

  const save = () => {
    if (!task || !dirty) return;
    if (!title.trim()) return toast.error('A task needs a title');
    // Resolution notes are required on a technical task's Resolved / Completed —
    // on the move there, and on any later edit of them (mirrors the API).
    if (showsResolution && !resolution.trim() && (pending || fieldChanges().resolutionNotes !== undefined)) {
      return toast.error(`Write how "${task.title}" was resolved before ${pending === RESOLVED_TASK_STATUS ? 'resolving' : pending ? 'completing' : 'saving'} it`);
    }
    if (!pending) return applyStatus.mutate(fieldChanges());
    const hours = asksForTime && logValue.trim() ? Number(logValue) : 0;
    if (asksForTime && logValue.trim() && !(hours >= 0)) {
      return toast.error('Enter the time as a number of hours');
    }
    if (reopening && !noteDraft.trim()) return toast.error('Say why this task is being reopened');
    if (asksForAssignee) return toast.error('Assign this task to someone before starting it');
    // Same gate as the API: completed means the work is booked. Checked here so
    // the consultant is told to fill the box in front of them rather than
    // bouncing off a 400.
    if (asksForTime && roundLogged + hours <= 0 && !timeOptional) {
      return toast.error(`Log the time spent on "${task.title}" before ${unfinished ? 'giving it up' : pending === RESOLVED_TASK_STATUS ? 'resolving it' : 'completing it'}`);
    }
    if (unfinished && !outcomeText.trim()) return toast.error('Pick why the work was not finished');
    if (cancelling && !cancelDraft.trim()) return toast.error(`Say why "${task.title}" is being cancelled`);
    applyStatus.mutate({
      ...fieldChanges(),
      status: pending,
      ...(hours > 0 && { logHours: hours }),
      ...(reopening && { reopenNote: noteDraft.trim() }),
      ...(unfinished && { outcomeNote: outcomeText.trim() }),
      ...(cancelling && { outcomeNote: cancelDraft.trim() }),
    });
  };

  return (
    <>
    <ResourcePlannerDialog
      open={!!replan}
      onOpenChange={(o) => { if (!o) setReplan(null); }}
      ticketId={ticketId}
      draft={replan}
      initialAt={replanAt}
      onChanged={invalidate}
      // A technical task's re-plan shows its technical team, on its category (client request).
      techMode={!!task?.technicalAssistance}
      techCategory={techData?.entries.find((e) => e.id === task?.techAssistanceId)?.category ?? null}
    />
    <Dialog open={!!taskId} onOpenChange={(o) => { if (!o) requestClose(); }}>
      <DialogContent className="flex max-h-[calc(100svh-2rem)] w-[calc(100vw-2rem)] flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-baseline gap-2 pr-6 break-words">
            {task && <span className="font-mono text-xs text-muted-foreground">{taskCode(task)}</span>}
            <span>{task?.title ?? 'Task'}</span>
          </DialogTitle>
        </DialogHeader>

        {!task ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <div className="-mx-1 space-y-5 overflow-y-auto px-1">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Title</label>
              <Input
                value={title}
                disabled={!editable}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Status</label>
                <Select
                  value={pending ?? task.status}
                  disabled={!statusEditable}
                  // A Radix Select resets a value it can't find among its items and
                  // fires an empty change; a real pick is never empty, so ignore it.
                  onValueChange={(v) => {
                    if (!v || v === (pending ?? task.status)) return;
                    if (v === task.status) return dropPending();
                    // Queue the move for the panel below — the hours it cost are
                    // asked for there, never saved straight off the pick.
                    setPicked(v);
                    setLogDraft(null);
                    setNoteDraft('');
                    setOutcomeDraft(null);
                  }}
                >
                  <SelectTrigger className="w-full"><SelectValue placeholder="Status" /></SelectTrigger>
                  <SelectContent>
                    {choices.map((s) => (
                      <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5" ref={assigneeRef}>
                <label className={`text-sm font-medium ${asksForAssignee ? 'text-amber-700 dark:text-amber-400' : ''}`}>
                  Assignee
                  {asksForAssignee && <Hint text="Pick someone to start this task." />}
                  {editable && finishedLock && <Hint text="A completed or cancelled task keeps its assignee — reopen it to change it." />}
                </label>
                {/* A combobox rather than a plain select: a tenant's agent list
                    runs long enough that scrolling it to find one name is the
                    slow way round. Ringed while a queued Start is waiting on it,
                    so the panel's line below has something to point at. */}
                <Combobox
                  value={assigneeNow || UNASSIGNED}
                  disabled={!editable || lockedAssignee || !canReassign(task)}
                  options={assigneeOptions}
                  placeholder="Unassigned"
                  emptyText="No agent matches that"
                  maxRows={5}
                  className={asksForAssignee ? 'rounded-md ring-2 ring-amber-400 ring-offset-1' : ''}
                  onChange={(v) => {
                    if (!v) return;
                    setAssigneeDraft(v === UNASSIGNED ? '' : v);
                  }}
                />
              </div>
              <div className="space-y-1.5">
                <label className="flex items-center gap-1 text-sm font-medium">
                  Due date
                  {editable && !canEditDue(task) && (
                    <Hint text={finishedLock
                      ? 'A completed or cancelled task keeps its due date — reopen it to change it.'
                      : "Only the technical lead can change this task's due date."} />
                  )}
                </label>
                <Input
                  type="date"
                  disabled={!editable || !canEditDue(task)}
                  value={dueNow}
                  onChange={(e) => setDueDraft(e.target.value)}
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              {/* No Estimated hours here (client request): a task's length is its
                  block on the Resource planner — Start / End time below. */}
              {/* One cell, two states. Normally the booked total, read-only —
                  hours are never typed straight into a total. While a move to
                  Completed is being filled in, it becomes the box that asks what
                  the task took, prefilled from the estimate less what is already
                  booked. Time is asked for on completion alone: starting,
                  pausing or cancelling a task books nothing. */}
              {hasBlock ? null : asksForTime ? (
                <div className="space-y-1.5">
                  {/* One line, like the neighbouring labels, so the box lines up with theirs. */}
                  <label className="flex items-center gap-1 whitespace-nowrap text-sm font-medium">
                    Time spent (hrs)
                    <Hint text={`Charged to the customer's support hours.${reopenCount > 0 ? ` Added to the ${hrs(logged)} logged before the reopen.` : ''}`} />
                  </label>
                  <Input
                    type="number" min="0" step="0.25" inputMode="decimal"
                    autoFocus
                    value={logValue}
                    onChange={(e) => setLogDraft(e.target.value)}
                    placeholder="0"
                  />
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">
                    {reopenCount > 0 ? 'New time logged' : 'Time logged'}
                    {reopenCount > 0 && <Hint text={`Since the last reopen. Total: ${hrs(logged)}`} />}
                  </label>
                  <div className="flex h-9 items-center gap-2 rounded-md border bg-muted/40 px-3 text-sm tabular-nums">
                    <Timer className="size-3.5 shrink-0 text-muted-foreground" />
                    {/* A reopen being made starts the round afresh. */}
                    {(() => {
                      const shown = reopening ? 0 : roundLogged;
                      return (
                        <span className={shown > 0 ? 'font-semibold text-foreground' : 'text-muted-foreground'}>
                          {shown > 0 ? hrs(shown) : 'Nothing logged yet'}
                        </span>
                      );
                    })()}
                  </div>
                </div>
              )}
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Reopened</label>
                <div className="flex h-9 items-center gap-2 rounded-md border bg-muted/40 px-3 text-sm tabular-nums">
                  <RotateCcw className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className={reopenCount > 0 ? 'font-semibold text-foreground' : 'text-muted-foreground'}>
                    {reopenCount === 0 ? 'Never' : `${reopenCount} time${reopenCount === 1 ? '' : 's'}`}
                  </span>
                </div>
              </div>
            </div>

            {/* Its slot on the Resource planner (client request): read-only here —
                it is placed and moved on the planner. */}
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Start time</label>
                <div className="flex h-9 items-center gap-2 rounded-md border bg-muted/40 px-3 text-sm tabular-nums">
                  <CalendarRange className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className={task.plannedStart ? 'text-foreground' : 'text-muted-foreground'}>
                    {task.plannedStart ? fmtStamp(task.plannedStart) : 'Not planned'}
                  </span>
                </div>
              </div>
              {/* Shown once the work is finished — and already while a move to
                  Resolved (or Completed / Unable to complete) is being filled in
                  (client request): the block's end when it is done in time, else
                  the finish — now, for a move not saved yet — in red. The
                  inefficiency note follows once the move is saved. */}
              {task.plannedEnd && (() => {
                const finishing = (s?: string | null) => s === RESOLVED_TASK_STATUS || s === COMPLETED_TASK_STATUS || s === NOT_COMPLETED_TASK_STATUS;
                const done = finishing(task.status);
                const previewing = !done && finishing(pending);
                if (!done && !previewing) return null;
                const plannedEndMs = new Date(task.plannedEnd).getTime();
                const finishMs = previewing ? Date.now() : plannedEndMs + (task.overrunMinutes ?? 0) * 60_000;
                const late = finishMs > plannedEndMs + 59_999;
                const end = new Date(late ? finishMs : plannedEndMs).toISOString();
                return (
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">End time</label>
                    <div className={`flex h-9 items-center gap-2 rounded-md border px-3 text-sm tabular-nums ${late ? 'border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300' : 'bg-muted/40 text-foreground'}`}
                      title={late ? `Planned to end ${fmtStamp(task.plannedEnd)}` : undefined}>
                      <CalendarRange className="size-3.5 shrink-0 opacity-70" />
                      <span className={late ? 'font-semibold' : ''}>{fmtStamp(end)}</span>
                    </div>
                  </div>
                );
              })()}
              <div className="flex items-end">
                {/* A technical task is planned too (client request) — on its technical team's rows. */}
                {plannable && (() => {
                  const d = replanDraftFor(task, task.assigneeUserId, task.assigneeName);
                  const why = !task.assigneeUserId ? 'Assign the task first' : '';
                  return (
                    <Button variant="outline" className="w-full" disabled={!d} title={why || undefined}
                      onClick={() => { if (!d) return; setReplanAt(task.plannedStart ?? null); setReplan(d); }}>
                      <CalendarRange className="size-4" /> {task.plannedStart ? 'Re-plan' : 'Plan'}
                    </Button>
                  );
                })()}
              </div>
            </div>
            {!!task.overrunMinutes && task.overrunMinutes > 0 && (
              <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>Inefficiency recorded — finished <b>{overrunText(task.overrunMinutes)}</b> after its planned end{task.plannedEnd ? ` (${fmtStamp(task.plannedEnd)})` : ''}.</span>
              </div>
            )}

            {/* What the picked status move asks for comes first, above the task's
                own texts (client request). A reopen has to say why — there is no
                confirm panel: the status the dropdown shows is the move, and the
                footer's Save applies it. */}
            {reopening && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Why is this being reopened?<span className="text-destructive"> *</span></label>
                <Textarea
                  rows={3}
                  autoFocus
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder="e.g. The fix did not hold — the customer reported it again"
                />
              </div>
            )}

            {cancelling && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Why is this being cancelled?<span className="text-destructive"> *</span></label>
                <Textarea
                  rows={3}
                  autoFocus
                  value={cancelDraft}
                  onChange={(e) => setCancelDraft(e.target.value)}
                  placeholder="e.g. Not needed any more — the customer fixed it on their side"
                />
              </div>
            )}

            {unfinished && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Why was it not finished?<span className="text-destructive"> *</span></label>
                <Combobox
                  value={outcomeText}
                  options={reasons.map((r) => ({ value: r, label: r }))}
                  onChange={(v) => setOutcomeDraft(v)}
                  placeholder="Select a reason"
                  emptyText="No reason matches that"
                  maxRows={7}
                />
              </div>
            )}

            {showsResolution ? (
              <TaskText
                label="Resolution notes"
                required
                value={resolution}
                onChange={setResolution}
                editable={resolutionEditable}
                placeholder="How was this resolved?"
              />
            ) : (
              <TaskText
                label="Description"
                value={description}
                onChange={setDescription}
                // A functional task keeps its one editable box; a technical one is
                // read as plain text by the side that did not write it.
                editable={descriptionEditable}
                placeholder="What does this task involve?"
              />
            )}
            {/* Reopened: the last resolution stays in view under the description
                (client request), read-only — the next resolve writes it afresh. */}
            {!showsResolution && !!task.resolutionNotes?.trim() && (
              <TaskText
                label="Previous resolution notes"
                value={task.resolutionNotes}
                onChange={() => {}}
                editable={false}
                placeholder=""
              />
            )}

            {!pending && task.status === 'CANCELLED' && task.outcomeNote && (
              <TaskText label="Why it was cancelled" value={task.outcomeNote} onChange={() => {}} editable={false} placeholder="" />
            )}
            {!pending && isUnfinishedTask(task.status) && task.outcomeNote && (
              // Laid out like the Description field above — a bold label over a
              // box — so the reason it was not finished is not a stray line of text.
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Why it was not finished</label>
                <Textarea rows={2} readOnly value={task.outcomeNote} />
              </div>
            )}

            {/* Once reopened: every settled resolution, the latest included (client
                request); a round still being worked is the form above. The total is
                every round's, so it matches the grid's Time spent. */}
            {task.rounds?.some((r) => r.reopened) && (
              <RoundHistory
                rounds={task.rounds.filter((r) => r.reopened || r.settled)}
                total={task.rounds.reduce((sum, r) => sum + r.hours, 0)}
              />
            )}

            {/* SAP S/4HANA (client request — TR Review): whether the task needs
                Transport Requests (part of the draft, saved with Save), and its TRs. */}
            {usesTransports && (
              <div className="space-y-2 border-t pt-4">
                <label className="flex items-center gap-1 text-sm font-medium">
                  Transport Requests
                  <Hint text="Tick TR required when this task changes the SAP system. Completed waits until its TRs are Imported to PRD." />
                </label>
                <label className={`flex w-fit items-start gap-2 text-sm ${editable ? 'cursor-pointer' : 'cursor-not-allowed text-muted-foreground'}`}>
                  <Checkbox className="mt-0.5 border-muted-foreground" checked={trNow}
                    // A finished task takes no TRs — reopen it first (untick still allowed).
                    disabled={!editable || (!trNow && ['DONE', 'CANCELLED', 'NOT_COMPLETED'].includes(pending ?? task.status))}
                    onCheckedChange={(v) => setTrDraft(v === true)} />
                  <span>
                    TR required
                  </span>
                </label>
                {(trNow || task.trRequired) && <TaskTransports kind="TICKET_TASK" taskId={task.id} ticked={trNow} />}
              </div>
            )}

            {/* The task's own thread, on the screen the task is worked from. Reads
                the one shared comments cache the Comments tab uses, so a comment
                posted here shows up there without a refetch. */}
            <div className="space-y-2 border-t pt-4">
              <label className="text-sm font-medium">Comments</label>
              <TaskComments ticketId={ticketId} taskId={task.id} />
            </div>
          </div>
        )}

        <DialogFooter className="items-center gap-2">
          {task && canDelete(task) && (
            <Button
              variant="ghost"
              size="sm"
              className="mr-auto text-destructive hover:text-destructive"
              onClick={() => onDelete(task.id)}
            >
              <Trash2 className="size-4" /> Delete task
            </Button>
          )}
          <Button variant="ghost" onClick={requestClose}>{dirty ? 'Cancel' : 'Close'}</Button>
          <Button disabled={!dirty || applyStatus.isPending} onClick={save}>
            {applyStatus.isPending ? 'Saving…' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </>
  );
}

/** A task's text: a box for the side that writes it, plain text for the side that reads it. */
function TaskText({ label, value, onChange, editable, placeholder, required }: {
  label: string; value: string; onChange: (v: string) => void; editable: boolean; placeholder: string; required?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <label className="text-sm font-medium">
        {label}{required && editable && <span className="text-destructive"> *</span>}
      </label>
      {editable ? (
        <Textarea rows={3} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
      ) : (
        <p className="whitespace-pre-wrap break-words rounded-md border bg-muted/40 px-3 py-2 text-sm">
          {value.trim() || <span className="text-muted-foreground">None written yet</span>}
        </p>
      )}
    </div>
  );
}

/** The standard list-table heading cell: a small icon and a muted label. */
function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      {children}
    </span>
  );
}

/**
 * The task's audit history (client request): one row per time it was worked to
 * a finish — who settled it, its resolution notes, the hours booked and, if it
 * was reopened, by whom and why — so "Time logged" (the current stretch) and
 * the grid's Time spent (all of them) visibly add up. Laid out like the
 * Resolution tab's Audit history.
 */
function RoundHistory({ rounds, total }: { rounds: TaskRound[]; total: number }) {
  const { fmtDateTime } = useDateFormat();
  return (
    <div className="space-y-2 border-t pt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium">Audit history</h3>
        <span className="text-xs text-muted-foreground">
          Total <span className="font-medium text-foreground">{hrs(total)}</span>
        </span>
      </div>
      <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              <TableHead className="w-px border-r"><HeadLabel icon={CheckCircle2}>Settled</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={FileText}>Resolution notes</HeadLabel></TableHead>
              <TableHead className="w-px border-r"><HeadLabel icon={Clock}>Time spent</HeadLabel></TableHead>
              <TableHead><HeadLabel icon={RotateCcw}>Reopened</HeadLabel></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {[...rounds].reverse().map((r) => (
              <TableRow key={r.round} className="align-top hover:bg-transparent">
                <TableCell className="whitespace-nowrap border-r text-xs">
                  {r.settled ? (
                    <>
                      <div className="font-medium text-foreground">{taskStatusLabel(r.settled.status)}</div>
                      <div className="text-muted-foreground">{r.settled.by ?? '—'}</div>
                      <div className="text-muted-foreground">{fmtDateTime(r.settled.at)}</div>
                    </>
                  ) : <span className="text-muted-foreground">In progress</span>}
                </TableCell>
                <TableCell className="whitespace-pre-wrap break-words border-r text-sm">
                  {/* A cancelled / not-completed row has no resolution — its reason reads here. */}
                  {r.resolutionNotes?.trim()
                    || (r.settled?.reason && r.settled.status !== 'DONE' && r.settled.status !== 'RESOLVED'
                      ? <span className="text-muted-foreground">Reason: <span className="text-foreground">{r.settled.reason}</span></span>
                      : <span className="text-muted-foreground">—</span>)}
                </TableCell>
                <TableCell className="whitespace-nowrap border-r text-sm font-semibold tabular-nums">
                  {r.hours > 0 ? hrs(r.hours) : <span className="font-normal text-muted-foreground">—</span>}
                </TableCell>
                <TableCell className="text-xs">
                  {r.reopened ? (
                    <>
                      <div className="text-muted-foreground">{r.reopened.by ?? '—'} · {fmtDateTime(r.reopened.at)}</div>
                      {r.reopened.reason && <div className="whitespace-pre-wrap break-words text-foreground">{r.reopened.reason}</div>}
                    </>
                  ) : <span className="text-muted-foreground">Not reopened</span>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
