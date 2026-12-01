/**
 * `TicketTask.status` is a plain String column, so these are the whole contract.
 *
 * Lives in its own file because both sides of the ticket/task relationship need
 * it: `TasksService` validates writes against it, and `TicketsService` reads it
 * to decide whether a ticket may be resolved. A constants module has no
 * dependency of its own, so neither import risks a cycle.
 */
export const TASK_STATUSES = ['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED', 'UNRESOLVED', 'NOT_COMPLETED'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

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
  DONE: 'Completed',
  CANCELLED: 'Cancelled',
  UNRESOLVED: 'Not resolved',
  NOT_COMPLETED: 'Not completed',
};

/**
 * The settled status a task is *reopened* out of. Leaving it is the one
 * transition that demands a reason and a wider right than the task's own
 * assignee — see `TasksService.assertMayReopen`.
 */
export const COMPLETED_TASK_STATUS = 'DONE';

/** The one status that accrues time. Everything else stops the clock. */
export const RUNNING_TASK_STATUS = 'IN_PROGRESS';
