/**
 * Resource planner rules (client request) — plain functions, so `TasksService`
 * and `ResourcePlannerService` share them without a module cycle.
 *
 * The Organization's template (working day, slot length, breaks) is cut into
 * columns: slots run from the day's start in slot-length steps, a break carves
 * its own column, and the slot just before a break is shortened to meet it.
 * A task is placed by its start, which must be a slot's start, and its length
 * in minutes (whole slots); it steps over breaks and carries on into the next
 * day (`layTask`). Times are minutes from midnight on the tenant's
 * `timeZone`; stored instants are UTC.
 */
import { BadRequestException } from '@nestjs/common';

export interface PlannerBreak { name: string; from: string; to: string }
export interface PlannerTemplate { dayStart: string; dayEnd: string; slotMinutes: number; breaks: PlannerBreak[] }
export interface PlannerColumn { kind: 'slot' | 'break'; from: number; to: number; label: string }

export const DEFAULT_TEMPLATE: PlannerTemplate = {
  dayStart: '10:00', dayEnd: '18:00', slotMinutes: 60, breaks: [{ name: 'Lunch', from: '13:00', to: '14:00' }],
};
export const SLOT_LENGTHS = [15, 30, 45, 60, 90, 120, 180, 240];
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const toMinutes = (s: string) => {
  const m = HHMM.exec(s ?? '');
  if (!m) throw new BadRequestException(`"${s}" is not a time (HH:mm)`);
  return Number(m[1]) * 60 + Number(m[2]);
};
export const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** The template as stored on the Client row, with defaults for anything unreadable. */
export function readTemplate(c: { plannerDayStart?: string | null; plannerDayEnd?: string | null; plannerSlotMinutes?: number | null; plannerBreaks?: unknown }): PlannerTemplate {
  const breaks = Array.isArray(c.plannerBreaks)
    ? (c.plannerBreaks as PlannerBreak[]).filter((b) => b && HHMM.test(b.from) && HHMM.test(b.to))
      .map((b) => ({ name: String(b.name ?? '').trim() || 'Break', from: b.from, to: b.to }))
    : DEFAULT_TEMPLATE.breaks;
  return {
    dayStart: HHMM.test(c.plannerDayStart ?? '') ? c.plannerDayStart! : DEFAULT_TEMPLATE.dayStart,
    dayEnd: HHMM.test(c.plannerDayEnd ?? '') ? c.plannerDayEnd! : DEFAULT_TEMPLATE.dayEnd,
    slotMinutes: c.plannerSlotMinutes && c.plannerSlotMinutes > 0 ? c.plannerSlotMinutes : DEFAULT_TEMPLATE.slotMinutes,
    breaks,
  };
}

/** Refuses a template the planner can't be built from; returns it tidied (breaks sorted). */
export function validateTemplate(t: PlannerTemplate): PlannerTemplate {
  const start = toMinutes(t.dayStart);
  const end = toMinutes(t.dayEnd);
  if (end <= start) throw new BadRequestException('The working day must end after it starts');
  if (!SLOT_LENGTHS.includes(t.slotMinutes)) throw new BadRequestException('Pick a slot length from the list');
  const breaks = (t.breaks ?? []).map((b) => ({ name: (b.name ?? '').trim(), from: b.from, to: b.to }));
  for (const b of breaks) {
    if (!b.name) throw new BadRequestException('Give every break a name');
    const f = toMinutes(b.from); const e = toMinutes(b.to);
    if (e <= f) throw new BadRequestException(`${b.name} must end after it starts`);
    if (f < start || e > end) throw new BadRequestException(`${b.name} must fall inside the working day (${t.dayStart}–${t.dayEnd})`);
  }
  breaks.sort((a, b) => toMinutes(a.from) - toMinutes(b.from));
  for (let i = 1; i < breaks.length; i++) {
    if (toMinutes(breaks[i].from) < toMinutes(breaks[i - 1].to)) {
      throw new BadRequestException(`${breaks[i - 1].name} and ${breaks[i].name} overlap`);
    }
  }
  if (!buildColumns({ ...t, breaks }).some((c) => c.kind === 'slot')) {
    throw new BadRequestException('The breaks leave no working time in the day');
  }
  return { dayStart: t.dayStart, dayEnd: t.dayEnd, slotMinutes: t.slotMinutes, breaks };
}

/** The planner's columns, in order. Mirrored in the frontend's `plannerMeta.ts`. */
export function buildColumns(t: PlannerTemplate): PlannerColumn[] {
  const start = toMinutes(t.dayStart);
  const end = toMinutes(t.dayEnd);
  const breaks = t.breaks.map((b) => ({ name: b.name, from: toMinutes(b.from), to: toMinutes(b.to) }))
    .filter((b) => b.to > start && b.from < end).sort((a, b) => a.from - b.from);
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

/** One stretch of a planned task: a day and the minutes it covers on it. */
export interface PlannedSegment { date: string; from: number; to: number }

/** Longest a task may be laid out over (working days), so a typo can't fill a year. */
export const MAX_PLAN_DAYS = 31;

/**
 * Lays a task of `minutes` out from `startMin` on `date` (client request): it
 * starts on a slot, runs through whole slots, steps over every break — the
 * work stops for lunch and carries on after it — and runs past the day's end
 * into the next day's first slots. Every calendar day is a working day (the
 * template has no weekends). Consecutive slots merge into one segment.
 */
export function layTask(
  t: PlannerTemplate, date: string, startMin: number, minutes: number,
): { segments: PlannedSegment[] } | { error: string } {
  const cols = buildColumns(t).filter((c) => c.kind === 'slot');
  const i = cols.findIndex((c) => c.from === startMin);
  if (i < 0) return { error: `${hhmm(startMin)} is not the start of a slot` };
  if (!Number.isFinite(minutes) || minutes <= 0) return { error: 'Give the task at least one slot' };
  const segments: PlannedSegment[] = [];
  let left = minutes;
  let day = date;
  let k = i;
  for (let d = 0; d < MAX_PLAN_DAYS && left > 0; d++) {
    for (; k < cols.length && left > 0; k++) {
      const c = cols[k];
      const len = c.to - c.from;
      if (len > left) {
        return { error: `${hoursText(minutes)} doesn't end on a slot — stretch it to whole slots` };
      }
      const last = segments[segments.length - 1];
      if (last && last.date === day && last.to === c.from) last.to = c.to;
      else segments.push({ date: day, from: c.from, to: c.to });
      left -= len;
    }
    day = nextDay(day);
    k = 0;
  }
  if (left > 0) return { error: `A task can be planned over ${MAX_PLAN_DAYS} days at most` };
  return { segments };
}

export const hoursText = (minutes: number) => {
  const h = minutes / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(2)} hour${h === 1 ? '' : 's'}`;
};

/** An estimate in hours as planner minutes (null = none). */
export function plannedMinutes(estimatedHours: unknown): number | null {
  const h = Number(estimatedHours ?? 0);
  if (!Number.isFinite(h) || h <= 0) return null;
  return Math.round(h * 60);
}

/** A task's stored segments (JSON), else its one [start, end] stretch for a row planned before segments existed. */
export function readSegments(raw: unknown, start: Date | null, end: Date | null, timeZone: string): PlannedSegment[] {
  if (Array.isArray(raw)) {
    const ok = (raw as PlannedSegment[]).filter((s) => s && DAY.test(s.date) && Number.isFinite(s.from) && s.to > s.from);
    if (ok.length) return ok;
  }
  if (!start || !end) return [];
  const a = zonedDayMinute(start, timeZone); const b = zonedDayMinute(end, timeZone);
  return [{ date: a.date, from: a.minute, to: b.date === a.date ? b.minute : 24 * 60 }];
}

/** Do two layouts share any minute? */
export function segmentsOverlap(a: PlannedSegment[], b: PlannedSegment[]) {
  return a.some((x) => b.some((y) => x.date === y.date && x.from < y.to && y.from < x.to));
}

/** "28/12/2026 10:00–13:00, 14:00–15:00 · 29/12/2026 10:00–12:00" */
export function segmentsText(segs: PlannedSegment[]) {
  const byDay = new Map<string, string[]>();
  for (const s of segs) byDay.set(s.date, [...(byDay.get(s.date) ?? []), `${hhmm(s.from)}–${hhmm(s.to)}`]);
  return [...byDay].map(([d, r]) => `${d.split('-').reverse().join('/')} ${r.join(', ')}`).join(' · ');
}

// ---- Time zones ----------------------------------------------------------------

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A wall-clock time on a calendar day in an IANA zone, as a UTC instant. */
export function zonedInstant(date: string, minute: number, timeZone: string): Date {
  const m = DAY.exec(date);
  if (!m) throw new BadRequestException('Dates are YYYY-MM-DD');
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Math.floor(minute / 60), minute % 60);
  const seen = localParts(new Date(guess), timeZone);
  const seenUtc = Date.UTC(seen.y, seen.mo - 1, seen.d, seen.h, seen.mi);
  return new Date(guess - (seenUtc - guess));
}

function localParts(at: Date, timeZone: string) {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(at);
  } catch {
    return localParts(at, 'UTC');
  }
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: n('year'), mo: n('month'), d: n('day'), h: n('hour') % 24, mi: n('minute') };
}

/** An instant's calendar day (YYYY-MM-DD) and minute of the day in a zone. */
export function zonedDayMinute(at: Date, timeZone: string): { date: string; minute: number } {
  const p = localParts(at, timeZone);
  return {
    date: `${p.y}-${String(p.mo).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`,
    minute: p.h * 60 + p.mi,
  };
}

export const todayIn = (timeZone: string) => zonedDayMinute(new Date(), timeZone).date;

/** The next calendar day (YYYY-MM-DD). */
export function nextDay(date: string): string {
  const m = DAY.exec(date)!;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1));
  return d.toISOString().slice(0, 10);
}

/** Task statuses whose slot may still be moved; finished work stays where it was done. */
export const MOVABLE_TASK_STATUSES = ['OPEN', 'IN_PROGRESS'];
