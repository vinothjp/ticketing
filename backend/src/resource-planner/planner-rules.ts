/**
 * Resource planner rules (client request) — plain functions, so `TasksService`
 * and `ResourcePlannerService` share them without a module cycle.
 *
 * The Organization's template (working day, slot length, breaks) is cut into
 * columns: slots run from the day's start in slot-length steps, a break carves
 * its own column, and the slot just before a break is shortened to meet it.
 * A task is placed by its start, which must be a slot's start; it then runs
 * through consecutive slots (never across a break or past the day's end) for
 * its estimated hours. Times are minutes from midnight on the tenant's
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

/**
 * Where a task of `minutes` starting at `startMin` ends, or why it can't sit
 * there: it must start on a slot and run through consecutive slots, inside the
 * day (client request — a task must fit the day).
 */
export function fitTask(t: PlannerTemplate, startMin: number, minutes: number): { end: number } | { error: string } {
  const cols = buildColumns(t);
  const i = cols.findIndex((c) => c.kind === 'slot' && c.from === startMin);
  if (i < 0) return { error: `${hhmm(startMin)} is not the start of a slot` };
  const end = startMin + minutes;
  for (let k = i; k < cols.length; k++) {
    const c = cols[k];
    if (c.kind === 'break') return { error: `It would run into ${c.label} — ${hoursText(minutes)} doesn't fit from ${hhmm(startMin)}` };
    if (c.to >= end) return { end };
  }
  return { error: `It doesn't fit before the day ends at ${t.dayEnd} — ${hoursText(minutes)} from ${hhmm(startMin)}` };
}

export const hoursText = (minutes: number) => {
  const h = minutes / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(2)} hour${h === 1 ? '' : 's'}`;
};

/** The planned length of a task: its estimate, in whole hours (rounded up for older decimal estimates). */
export function plannedMinutes(estimatedHours: unknown): number | null {
  const h = Number(estimatedHours ?? 0);
  if (!Number.isFinite(h) || h <= 0) return null;
  return Math.ceil(h) * 60;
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
