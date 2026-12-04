/**
 * Mirrors `backend/src/tasks/task-status.ts`. A task's status is the only clock
 * it has — every change is stamped server-side and the trail is what the task
 * dialog shows as its audit — so the four values and their labels need to read
 * the same on both sides.
 */
export const TASK_STATUSES = [
  { value: 'OPEN', label: 'Open' },
  { value: 'IN_PROGRESS', label: 'In progress' },
  // A technical task's consultant has finished; the lead completes it.
  { value: 'RESOLVED', label: 'Resolved' },
  { value: 'DONE', label: 'Completed' },
  { value: 'CANCELLED', label: 'Cancelled' },
  // The assignee could not finish it; the head decides.
  { value: 'UNRESOLVED', label: 'Not resolved' },
  // The head's verdict — settled, and kept against the assignee.
  { value: 'NOT_COMPLETED', label: 'Unable to complete' },
] as const;

export const RESOLVED_TASK_STATUS = 'RESOLVED';
export const UNRESOLVED_TASK_STATUS = 'UNRESOLVED';
export const NOT_COMPLETED_TASK_STATUS = 'NOT_COMPLETED';
export const isUnfinishedTask = (status?: string | null) =>
  status === UNRESOLVED_TASK_STATUS || status === NOT_COMPLETED_TASK_STATUS;

/**
 * The statuses a viewer may move this task to (the current one included, so the
 * control can show it). `track` = the assignee or an Admin; `head` = the
 * ticket's consultant, the category's technical consultant or an Admin;
 * `reopen` = who may pull a settled task back; `technical` = a technical
 * assistance task (only those offer Resolved); `complete` = who may mark it
 * Completed — on a technical task only its category's lead (or an Admin).
 * Mirrors `TasksService.update`.
 */
export const taskStatusChoices = (
  status: string, rights: { track: boolean; head: boolean; reopen: boolean; complete?: boolean; technical?: boolean },
) => TASK_STATUSES.filter(({ value }) => {
  if (value === status) return true;
  if (value === 'DONE' && rights.complete === false) return false;
  // Whoever completes a task may, whether or not they run it (a functional task's lead).
  if (value === 'DONE' && rights.complete && status !== NOT_COMPLETED_TASK_STATUS) return true;
  // Resolved is the assignee saying it is finished, for the judge to check — on
  // functional tasks too (client request). Never a reopen target.
  if (value === RESOLVED_TASK_STATUS) {
    return rights.track && status !== 'DONE' && status !== NOT_COMPLETED_TASK_STATUS;
  }
  // Not resolved is retired (client request): Unable to complete alone records
  // unfinished work, and the assignee may report it too — but never out of
  // Completed. A task already standing at Not resolved still shows it (above).
  // `head` is the task's judge — its technical lead, or the ticket's functional
  // side for a functional task. Mirrors `TasksService.update`.
  if (value === UNRESOLVED_TASK_STATUS) return false;
  if (value === NOT_COMPLETED_TASK_STATUS) {
    return rights.head || (rights.track && status !== 'DONE');
  }
  // Cancelled by the judge (or an Admin), never the assignee (client request).
  if (value === 'CANCELLED') return rights.head;
  // Resolved back to work is a reopen too (client request), with a reason — open to
  // whoever may reopen and to the task's own consultant. Mirrors `TasksService.update`.
  if (status === RESOLVED_TASK_STATUS && (value === 'OPEN' || value === 'IN_PROGRESS')) return rights.reopen || rights.track;
  if (status === 'DONE' || status === NOT_COMPLETED_TASK_STATUS) {
    return rights.reopen;
  }
  // A judge may still move on a task left at Not resolved from before.
  return rights.track || (status === UNRESOLVED_TASK_STATUS && rights.head);
});

/**
 * The settled status a task is *reopened* out of. Stored as `DONE` — the value
 * every existing row, status event and `SETTLED_TASK_STATUSES` check is keyed on
 * — and read as "Completed" wherever a person sees it.
 */
export const COMPLETED_TASK_STATUS = 'DONE';

export const taskStatusLabel = (value?: string | null) =>
  TASK_STATUSES.find((s) => s.value === value)?.label ?? value ?? '—';

/** Settled: nobody is waiting on it, and it no longer blocks resolving the ticket. */
export const isSettledTask = (status?: string | null) =>
  status === 'DONE' || status === 'CANCELLED' || status === 'NOT_COMPLETED';

export const taskStatusVariant = (status?: string | null) =>
  status === 'DONE' ? 'success'
  : status === 'CANCELLED' ? 'outline'
  : status === 'IN_PROGRESS' ? 'warning'
  : 'secondary';

// (No date helper here on purpose: every stamp on the ticket screens goes through
// `useDateFormat()` in `lib/dateFormat.ts`, so it is written in the tenant's own
// format rather than the browser's.)

/**
 * Hours, in the shape every ticket screen quotes them: two decimals at most,
 * trailing zeros trimmed. A stretch too short to reach a hundredth of an hour
 * reads as "0 h" — the precise figure is still what the pool was charged.
 */
export const hrs = (n: number) => `${Number(Math.max(0, Number(n) || 0).toFixed(2))} h`;

/**
 * The status pill in the task grid: bold and colour-coded by where the task
 * stands, so a column of them reads at a glance. Distinct from
 * `taskStatusVariant`, which maps onto the shared Badge variants — these are the
 * grid's own palette (grey / blue / green), and a cancelled task keeps the
 * strike-through it carries everywhere else.
 */
export const taskStatusPill = (status?: string | null) =>
  status === 'DONE' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
  : status === 'IN_PROGRESS' ? 'bg-blue-100 text-blue-800 dark:bg-blue-950/40 dark:text-blue-300'
  : status === 'RESOLVED' ? 'bg-violet-100 text-violet-800 dark:bg-violet-950/40 dark:text-violet-300'
  : status === 'CANCELLED' ? 'bg-muted text-muted-foreground line-through'
  : status === 'UNRESOLVED' ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
  : status === 'NOT_COMPLETED' ? 'bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300'
  : 'bg-muted text-foreground';

/**
 * A task's own id, as the grid and the edit screen show it: `T-001`, numbered
 * per ticket. `taskNumber` is null only on rows written before the column
 * existed and never backfilled, so those fall back to the head of the uuid —
 * still stable, still unique, just not sequential.
 */
export const taskCode = (task: { taskNumber?: number | null; id: string }) =>
  task.taskNumber != null
    ? `T-${String(task.taskNumber).padStart(3, '0')}`
    : `T-${task.id.slice(0, 6)}`;

/**
 * Why a task was not finished: the `taskNotFinishedReason` option list. The
 * seeded values (mirroring `backend/src/tasks/task-status.ts`) stand in until
 * the list has any.
 */
export const NOT_FINISHED_REASON_LIST = 'taskNotFinishedReason';
export const DEFAULT_NOT_FINISHED_REASONS = [
  'Needs more information from the client',
  'Outside my skill area',
  'Waiting on another team',
  'System access or environment issue',
  'Not enough time',
  'Other',
];
