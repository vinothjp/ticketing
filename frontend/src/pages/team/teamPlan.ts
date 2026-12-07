/**
 * The planning rules behind the Team screen, in one place so the resource plan,
 * capacity load, timeline and Gantt chart can't disagree.
 *
 * - A person has 8 hours each weekday.
 * - An item's effort is what is left of its estimate (the server subtracts
 *   logged time; a ticket's own effort also excludes what its tasks estimate).
 * - That effort is spread evenly over the weekdays from today (or the day it was
 *   raised, if later) to its due date. Overdue effort lands on the next weekday.
 * - Effort with no due date is not scheduled; items with no estimate are counted
 *   but carry no hours.
 */

import { taskStatusLabel } from '@/pages/tickets/detail/taskMeta';

export const HOURS_PER_DAY = 8;

export interface Member {
  id: string;
  username: string;
  name: string | null;
  designation: string | null;
  department: string | null;
  isActive: boolean;
  managerId: string | null;
  depth: number;
}

export interface TeamTicket {
  id: string;
  ticketNumber: string;
  subject: string;
  status: string;
  priority: string | null;
  client: string | null;
  assigneeId: string | null;
  createdAt: string;
  dueDate: string | null;
  estimatedHours: number | null;
  remainingHours: number | null;
}

export interface TeamTask {
  id: string;
  ticketId: string;
  taskNumber: number | null;
  title: string;
  status: string;
  assigneeId: string;
  createdAt: string;
  dueDate: string | null;
  estimatedHours: number | null;
  remainingHours: number | null;
}

export interface TeamData {
  members: Member[];
  tickets: TeamTicket[];
  tasks: TeamTask[];
}

/** One piece of work held by one person. */
export interface WorkItem {
  key: string;
  ticketId: string;
  taskId: string | null;
  personId: string;
  label: string;
  status: string;
  start: Date;
  due: Date | null;
  hours: number | null;
  overdue: boolean;
}

export const memberName = (m: Pick<Member, 'name' | 'username'>) => m.name?.trim() || m.username;

export const taskCode = (n: number | null) => (n ? `T-${String(n).padStart(3, '0')}` : 'Task');

export const dayStart = (v: string | Date) => {
  const d = new Date(v);
  d.setHours(0, 0, 0, 0);
  return d;
};
export const addDays = (d: Date, n: number) => {
  const next = new Date(d);
  next.setDate(next.getDate() + n);
  return next;
};
export const isWeekday = (d: Date) => d.getDay() !== 0 && d.getDay() !== 6;
/** Local YYYY-MM-DD — `toISOString` would shift the day. */
export const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const mondayOf = (d: Date) => addDays(dayStart(d), -((d.getDay() + 6) % 7));

export const hrs = (n: number) => `${Math.round(n * 10) / 10}h`;

export function workItems(data: TeamData, today = dayStart(new Date())): WorkItem[] {
  const members = new Set(data.members.map((m) => m.id));
  const ticketNo = new Map(data.tickets.map((t) => [t.id, t.ticketNumber]));
  const build = (
    base: Omit<WorkItem, 'start' | 'due' | 'overdue'>,
    createdAt: string,
    dueDate: string | null,
  ): WorkItem => {
    const due = dueDate ? dayStart(dueDate) : null;
    return { ...base, start: dayStart(createdAt), due, overdue: !!due && due < today };
  };
  return [
    ...data.tickets
      .filter((t) => t.assigneeId && members.has(t.assigneeId))
      .map((t) =>
        build(
          {
            key: `ticket-${t.id}`, ticketId: t.id, taskId: null, personId: t.assigneeId!,
            label: `${t.ticketNumber} · ${t.subject}`, status: t.status, hours: t.remainingHours,
          },
          t.createdAt,
          t.dueDate,
        ),
      ),
    ...data.tasks.map((t) =>
      build(
        {
          key: `task-${t.id}`, ticketId: t.ticketId, taskId: t.id, personId: t.assigneeId,
          label: `${ticketNo.get(t.ticketId) ?? ''} ${taskCode(t.taskNumber)} · ${t.title}`.trim(),
          status: taskStatusLabel(t.status), hours: t.remainingHours,
        },
        t.createdAt,
        t.dueDate,
      ),
    ),
  ];
}

/** person → ISO day → planned hours. */
export function dailyLoad(items: WorkItem[], today = dayStart(new Date())) {
  const load = new Map<string, Map<string, number>>();
  let next = today;
  while (!isWeekday(next)) next = addDays(next, 1);
  for (const item of items) {
    if (!item.hours || !item.due) continue;
    const days: Date[] = [];
    for (let d = item.start > next ? item.start : next; d <= item.due; d = addDays(d, 1)) {
      if (isWeekday(d)) days.push(d);
    }
    // Overdue, or due on a weekend with no working day left before it.
    if (!days.length) days.push(next);
    const share = item.hours / days.length;
    const mine = load.get(item.personId) ?? new Map<string, number>();
    for (const d of days) mine.set(isoDay(d), (mine.get(isoDay(d)) ?? 0) + share);
    load.set(item.personId, mine);
  }
  return load;
}

/** Planned hours and capacity for one person between two days (inclusive), counting from today. */
export function windowLoad(
  load: Map<string, Map<string, number>>,
  personId: string,
  from: Date,
  to: Date,
  today = dayStart(new Date()),
) {
  let planned = 0;
  let capacity = 0;
  const mine = load.get(personId);
  for (let d = from > today ? from : today; d <= to; d = addDays(d, 1)) {
    if (!isWeekday(d)) continue;
    capacity += HOURS_PER_DAY;
    planned += mine?.get(isoDay(d)) ?? 0;
  }
  return { planned, capacity, pct: capacity ? Math.round((planned / capacity) * 100) : 0 };
}

export const loadTone = (pct: number) =>
  pct > 100
    ? 'bg-destructive/15 text-destructive'
    : pct > 80
      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
      : pct > 0
        ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
        : 'text-muted-foreground';
