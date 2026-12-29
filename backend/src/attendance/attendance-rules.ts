/**
 * HR's attendance rules (client request, fixed in code — not settings): a day
 * counts as Present only with 5 hours of attendance, and a half-day leave needs
 * 2.5 hours worked in the other half. Mirrored in the screen's `attendanceMeta.ts`.
 * Permissions don't change the rule.
 */
export const MIN_PRESENT_MINUTES = 5 * 60;
/** On an approved half-day leave: worked inside the other half. */
export const MIN_HALF_DAY_MINUTES = 150;
/** Office half-days, local time on the organization's time zone. */
export const FIRST_HALF = { from: '09:30', to: '13:30' };
export const SECOND_HALF = { from: '13:30', to: '18:30' };

export const DAY_STATUSES = ['PRESENT', 'ABSENT', 'HALF_DAY_LEAVE', 'LEAVE', 'HALF_DAY_LOP', 'LOP', 'OPEN'] as const;
export type DayStatus = (typeof DAY_STATUSES)[number];
export const DAY_STATUS_LABELS: Record<DayStatus, string> = {
  PRESENT: 'Present', ABSENT: 'Absent', HALF_DAY_LEAVE: 'Half-day leave', LEAVE: 'Leave',
  HALF_DAY_LOP: 'Half-day LOP', LOP: 'LOP', OPEN: 'Not checked out',
};

/** Approved leave on one date for one employee: a full day, or which half. */
export type LeaveOnDay = 'FULL' | 'FIRST_HALF' | 'SECOND_HALF';

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** A moment as (local date, minutes since local midnight) on the time zone. */
function localParts(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return { day: `${get('year')}-${get('month')}-${get('day')}`, minutes: Number(get('hour')) * 60 + Number(get('minute')) };
}

/** Minutes of [checkIn, checkOut] that fall inside the half on the attendance date. */
function minutesInHalf(day: string, checkIn: Date, checkOut: Date, half: { from: string; to: string }, timeZone: string) {
  const position = (at: Date) => {
    const p = localParts(at, timeZone);
    return p.day < day ? 0 : p.day > day ? 24 * 60 : p.minutes;
  };
  const start = Math.max(position(checkIn), toMinutes(half.from));
  const end = Math.min(position(checkOut), toMinutes(half.to));
  return Math.max(0, end - start);
}

/**
 * Where a day stands by HR's rules. Approved leave wins over the clock: a full
 * day is Leave; a half day is Half-day leave with 2.5 hours in the other half,
 * else Absent. Otherwise 5 hours is Present, less is Absent — a day never
 * checked out (or whose missed check-out was rejected) has no hours, so it is
 * Absent once its date has passed, and Not checked out while it is today. A
 * rejected location exception is no attendance at all. Leave past the payroll
 * month's paid leave (`lopDays`, leave/paid-leave.ts) reads LOP / Half-day LOP.
 */
export function dayStatus(
  r: {
    attendanceDate: string; checkInAt: Date; checkOutAt: Date | null; durationMinutes: number | null;
    exceptionStatus?: string | null;
  },
  today: string,
  leave: LeaveOnDay | undefined,
  timeZone: string,
  lopDays = 0,
): DayStatus {
  if (leave === 'FULL') return lopDays > 0 ? 'LOP' : 'LEAVE';
  const rejected = r.exceptionStatus === 'REJECTED';
  if (!rejected && !r.checkOutAt && r.attendanceDate >= today) return 'OPEN';
  if (leave) {
    if (rejected || !r.checkOutAt) return 'ABSENT';
    const otherHalf = leave === 'FIRST_HALF' ? SECOND_HALF : FIRST_HALF;
    if (minutesInHalf(r.attendanceDate, r.checkInAt, r.checkOutAt, otherHalf, timeZone) < MIN_HALF_DAY_MINUTES) return 'ABSENT';
    return lopDays > 0 ? 'HALF_DAY_LOP' : 'HALF_DAY_LEAVE';
  }
  if (rejected || r.durationMinutes == null) return 'ABSENT';
  return r.durationMinutes >= MIN_PRESENT_MINUTES ? 'PRESENT' : 'ABSENT';
}
