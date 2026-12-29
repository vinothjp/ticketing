/**
 * Resource planner (client request) — the frontend mirror of the backend's
 * `resource-planner/planner-rules.ts`. The server re-checks every placement;
 * these exist so the grid can say "no" while the block is still being dragged.
 */
export interface PlannerBreak { name: string; from: string; to: string }
export interface PlannerTemplate { dayStart: string; dayEnd: string; slotMinutes: number; breaks: PlannerBreak[] }
export interface PlannerColumn { kind: 'slot' | 'break'; from: number; to: number; label: string }

export interface PlannerStaff {
  id: string; name: string; username: string; employeeId?: string | null;
  department?: string | null; designation?: string | null; photoUrl?: string | null;
  /** The Employee Master's reporting manager. */
  managerId?: string | null;
}
/** One stretch of a task on the viewed day (minutes from midnight). */
export interface PlannerPiece { from: number; to: number }
export interface PlannedSegment { date: string; from: number; to: number }
export interface PlannerBlock {
  taskId: string; ticketId: string; ticketNumber: string; subject?: string | null;
  taskCode: string; title: string; description?: string | null; status: string;
  assigneeUserId: string | null; start: string; end: string;
  /** Where the whole task starts, and its length in working minutes. */
  startDate: string; startMinute: number; minutes: number;
  /** Working minutes on days before the viewed one. */
  minutesBefore: number;
  /** Its stretches on the viewed day — split by breaks. */
  pieces: PlannerPiece[];
  continuesBefore: boolean; continuesAfter: boolean;
  /** "28/12/2026 10:00–13:00, 14:00–15:00 · …" */
  when: string;
  overrunMinutes?: number | null; agentNames: string[]; thisTicket: boolean;
  canMove: boolean; canResize: boolean; lockedReason?: string | null;
  /** A technical task (a category's, or a lead's Tech task). */
  technical?: boolean;
}
export interface PlannerBoard {
  date: string; today: string; timeZone: string; template: PlannerTemplate; columns: PlannerColumn[];
  canBump: boolean; staff: PlannerStaff[]; blocks: PlannerBlock[];
  /** Opened from a ticket: the only people its tasks may go to (null = anyone). */
  eligibleIds?: string[] | null;
  viewer?: { id: string; isAdmin: boolean };
  /** The organization's Technical Assistance switch. */
  techEnabled?: boolean;
  /** "Assign to technical team" (client request): offered for the ticket (or picked customer), with its categories. */
  techBox?: { canAssign: boolean; categories: { value: string; label: string }[] } | null;
  /** The technical rows, in order (leads, each category's consultants, Technical, defaults) — when ticked. */
  roster?: TechRosterRow[] | null;
}

export interface TechRosterRow { userId: string; label: string; lead: boolean; categories: string[] }

export const SLOT_LENGTHS = [15, 30, 45, 60, 90, 120, 180, 240];
export const slotLengthLabel = (m: number) => (m < 60 ? `${m} minutes` : m % 60 ? `${m / 60} hours` : `${m / 60} hour${m === 60 ? '' : 's'}`);

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const toMinutes = (s: string) => {
  const m = HHMM.exec(s ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};
export const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** The planner's columns — same cut as the server's `buildColumns`. */
export function buildColumns(t: PlannerTemplate): PlannerColumn[] {
  const start = toMinutes(t.dayStart);
  const end = toMinutes(t.dayEnd);
  if (!(end > start) || !(t.slotMinutes > 0)) return [];
  const breaks = t.breaks
    .map((b) => ({ name: b.name || 'Break', from: toMinutes(b.from), to: toMinutes(b.to) }))
    .filter((b) => b.to > b.from && b.to > start && b.from < end)
    .sort((a, b) => a.from - b.from);
  const out: PlannerColumn[] = [];
  let m = start;
  let guard = 0;
  while (m < end && guard++ < 500) {
    const inBreak = breaks.find((b) => b.from <= m && b.to > m);
    if (inBreak) {
      const to = Math.min(inBreak.to, end);
      out.push({ kind: 'break', from: m, to, label: inBreak.name });
      m = to;
      continue;
    }
    const next = breaks.find((b) => b.from > m);
    const to = Math.min(m + t.slotMinutes, next ? next.from : Infinity, end);
    out.push({ kind: 'slot', from: m, to, label: `${hhmm(m)}–${hhmm(to)}` });
    m = to;
  }
  return out;
}

export const hoursText = (minutes: number) => {
  const h = minutes / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(2)} hour${h === 1 ? '' : 's'}`;
};

export const MAX_PLAN_DAYS = 31;

/**
 * Lays a task out over whole slots from `startMin` on `date`, stepping over
 * breaks and on into the next day (mirrors the server's `layTask`).
 */
export function layTask(cols: PlannerColumn[], date: string, startMin: number, minutes: number): { segments: PlannedSegment[] } | { error: string } {
  const slots = cols.filter((c) => c.kind === 'slot');
  const i = slots.findIndex((c) => c.from === startMin);
  if (i < 0) return { error: `${hhmm(startMin)} is not the start of a slot` };
  if (!(minutes > 0)) return { error: 'Give the task at least one slot' };
  const segments: PlannedSegment[] = [];
  let left = minutes;
  let day = date;
  let k = i;
  for (let d = 0; d < MAX_PLAN_DAYS && left > 0; d++) {
    for (; k < slots.length && left > 0; k++) {
      const c = slots[k];
      const len = c.to - c.from;
      if (len > left) return { error: `${hoursText(minutes)} doesn't end on a slot` };
      const last = segments[segments.length - 1];
      if (last && last.date === day && last.to === c.from) last.to = c.to;
      else segments.push({ date: day, from: c.from, to: c.to });
      left -= len;
    }
    day = shiftDay(day, 1);
    k = 0;
  }
  if (left > 0) return { error: `A task can be planned over ${MAX_PLAN_DAYS} days at most` };
  return { segments };
}

/**
 * A task's length one slot longer (+1) or shorter (−1): the slot after its
 * last one is added — the next day's first when the day is full — or its last
 * slot dropped, never below one slot.
 */
export function stepMinutes(cols: PlannerColumn[], date: string, startMin: number, minutes: number, dir: 1 | -1): number {
  const laid = layTask(cols, date, startMin, minutes);
  if ('error' in laid) return minutes;
  const slots = cols.filter((c) => c.kind === 'slot');
  const last = laid.segments[laid.segments.length - 1];
  if (dir === -1) {
    const lastSlot = slots.find((c) => c.to === last.to);
    const len = lastSlot ? lastSlot.to - lastSlot.from : 0;
    return minutes - len > 0 ? minutes - len : minutes;
  }
  const next = slots.find((c) => c.from >= last.to) ?? slots[0];
  return next ? minutes + (next.to - next.from) : minutes;
}

/** Working minutes from the slot starting `fromMin` through the slot ending `toMin` on one day. */
export function slotMinutesBetween(cols: PlannerColumn[], fromMin: number, toMin: number): number {
  return cols.filter((c) => c.kind === 'slot' && c.from >= fromMin && c.to <= toMin).reduce((n, c) => n + c.to - c.from, 0);
}

/** "28/12/2026 10:00–13:00, 14:00–15:00 · 29/12/2026 10:00–12:00" */
export function segmentsText(segs: PlannedSegment[]) {
  const byDay = new Map<string, string[]>();
  for (const g of segs) byDay.set(g.date, [...(byDay.get(g.date) ?? []), `${hhmm(g.from)}–${hhmm(g.to)}`]);
  return [...byDay].map(([d, r]) => `${d.split('-').reverse().join('/')} ${r.join(', ')}`).join(' · ');
}

/** A task's planned length when it has none yet: its estimate, in minutes. */
export function plannedMinutes(estimatedHours: unknown): number | null {
  const h = Number(estimatedHours ?? 0);
  return Number.isFinite(h) && h > 0 ? Math.round(h * 60) : null;
}

/** "28/12/2026" style label pieces for a YYYY-MM-DD, shifted by `days`. */
export function shiftDay(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Minutes past the planned end, as text ("1 h 20 min"). */
export function overrunText(min: number) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ') || '0 min';
}
