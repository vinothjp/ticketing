/**
 * `TicketTask.status` is a plain String column, so these are the whole contract.
 *
 * Lives in its own file because both sides of the ticket/task relationship need
 * it: `TasksService` validates writes against it, and `TicketsService` reads it
 * to decide whether a ticket may be resolved. A constants module has no
 * dependency of its own, so neither import risks a cycle.
 */
export const TASK_STATUSES = ['OPEN', 'IN_PROGRESS', 'RESOLVED', 'DONE', 'CANCELLED', 'UNRESOLVED', 'NOT_COMPLETED'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/**
 * A technical assistance task's consultant has finished it — it waits for the
 * category's lead (or an Admin) to mark it Completed or Not completed. Not
 * settled. The consultant's hours are booked on this move (client request).
 */
export const RESOLVED_TASK_STATUS = 'RESOLVED';
/** The assignee could not finish it — it waits for the head to decide. Not settled. */
export const UNRESOLVED_TASK_STATUS = 'UNRESOLVED';
/** The head's verdict on such a task: settled, and kept against the assignee. */
export const NOT_COMPLETED_TASK_STATUS = 'NOT_COMPLETED';

/**
 * A task nobody is waiting on any more. DONE is the work finishing; CANCELLED is
 * the honest way to clear a task that turned out not to be needed, rather than
 * ticking it done or deleting the record; NOT_COMPLETED is work the assignee did
 * not manage, taken over by a follow-up task. Everything else blocks a resolve
 * and stays in the assignee's queue.
 */
export const SETTLED_TASK_STATUSES: TaskStatus[] = ['DONE', 'CANCELLED', 'NOT_COMPLETED'];

/**
 * What no longer stops the *ticket* being resolved or closed: the settled
 * statuses alone (client request — a Resolved task waits for its judge to
 * complete it again). Each such task must also be acknowledged by the ticket
 * side (`TicketTask.acknowledgedAt`) before the ticket resolves.
 */
export const TICKET_READY_TASK_STATUSES: TaskStatus[] = [...SETTLED_TASK_STATUSES];

/**
 * Human labels for the statuses. Used in the activity summaries the ticket
 * History renders, so a reader sees "Open → In progress" rather than the codes.
 *
 * `DONE` reads as **Completed** everywhere a person sees it. The stored value
 * stays `DONE` — it is what `SETTLED_TASK_STATUSES`, `ACTIVITY_TYPE` and every
 * existing row and status event are keyed on — so this is the only place the
 * wording lives, mirrored in `frontend/src/pages/tickets/detail/taskMeta.ts`.
 */
export const TASK_STATUS_LABELS: Record<string, string> = {
  OPEN: 'Open',
  IN_PROGRESS: 'In progress',
  RESOLVED: 'Resolved',
  DONE: 'Completed',
  CANCELLED: 'Cancelled',
  UNRESOLVED: 'Not resolved',
  NOT_COMPLETED: 'Unable to complete',
};

/**
 * The settled status a task is *reopened* out of. Leaving it is the one
 * transition that demands a reason and a wider right than the task's own
 * assignee — see `TasksService.assertMayReopen`.
 */
export const COMPLETED_TASK_STATUS = 'DONE';

/** The one status that accrues time. Everything else stops the clock. */
export const RUNNING_TASK_STATUS = 'IN_PROGRESS';

/**
 * Why a task was not finished — the reason picked when it goes to Not resolved
 * or Not completed. An option list (`taskNotFinishedReason`, Option List
 * screen); these are its seeded values and the fallback while it has none.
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

/**
 * A task is described by one field (client request): the title every screen,
 * email and History line still reads is derived from the description — its first
 * line, cut to 120 characters.
 */
export function taskTitleFrom(description: string): string {
  const line = description.split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > 120 ? `${line.slice(0, 119).trimEnd()}…` : line;
}

/** A bell's short text for a task: its description on one line (else its title). */
export function taskBellText(t: { description?: string | null; title: string }): string {
  const text = (t.description?.trim() || t.title).replace(/\s+/g, ' ');
  return text.length > 140 ? `${text.slice(0, 139).trimEnd()}…` : text;
}
