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
}
export interface PlannerBlock {
  taskId: string; ticketId: string; ticketNumber: string; subject?: string | null;
  taskCode: string; title: string; description?: string | null; status: string;
  assigneeUserId: string | null; start: string; end: string; startMinute: number; endMinute: number;
  overrunMinutes?: number | null; agentNames: string[]; thisTicket: boolean; canMove: boolean;
}
export interface PlannerBoard {
  date: string; today: string; timeZone: string; template: PlannerTemplate; columns: PlannerColumn[];
  canBump: boolean; staff: PlannerStaff[]; blocks: PlannerBlock[];
}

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

/** Where a task of `minutes` starting at `startMin` ends, or why it can't sit there (mirrors `fitTask`). */
export function fitTask(cols: PlannerColumn[], dayEnd: string, startMin: number, minutes: number): { end: number } | { error: string } {
  const i = cols.findIndex((c) => c.kind === 'slot' && c.from === startMin);
  if (i < 0) return { error: `${hhmm(startMin)} is not the start of a slot` };
  const end = startMin + minutes;
  for (let k = i; k < cols.length; k++) {
    const c = cols[k];
    if (c.kind === 'break') return { error: `It would run into ${c.label} — ${hoursText(minutes)} doesn't fit from ${hhmm(startMin)}` };
    if (c.to >= end) return { end };
  }
  return { error: `It doesn't fit before the day ends at ${dayEnd} — ${hoursText(minutes)} from ${hhmm(startMin)}` };
}

/** A task's planned length: its estimate in whole hours (older decimal estimates rounded up). */
export function plannedMinutes(estimatedHours: unknown): number | null {
  const h = Number(estimatedHours ?? 0);
  return Number.isFinite(h) && h > 0 ? Math.ceil(h) * 60 : null;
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
