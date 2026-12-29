import { dayStatus } from './attendance-rules';

const TZ = 'Asia/Kolkata';
/** A moment on the India clock: "2026-12-20 09:30" → Date. */
const ist = (s: string) => new Date(`${s.replace(' ', 'T')}:00+05:30`);
const day = (checkIn: string, checkOut: string | null, extra: Record<string, unknown> = {}) => {
  const inAt = ist(checkIn);
  const outAt = checkOut ? ist(checkOut) : null;
  return {
    attendanceDate: checkIn.slice(0, 10), checkInAt: inAt, checkOutAt: outAt,
    durationMinutes: outAt ? Math.round((outAt.getTime() - inAt.getTime()) / 60000) : null,
    ...extra,
  };
};
const TODAY = '2026-12-28';

describe('dayStatus — HR attendance rules', () => {
  it('5 hours or more is Present, less is Absent', () => {
    expect(dayStatus(day('2026-12-20 09:30', '2026-12-20 14:30'), TODAY, undefined, TZ)).toBe('PRESENT');
    expect(dayStatus(day('2026-12-20 09:30', '2026-12-20 14:29'), TODAY, undefined, TZ)).toBe('ABSENT');
  });

  it('a past day never checked out is Absent; today it is Not checked out', () => {
    expect(dayStatus(day('2026-12-20 09:30', null), TODAY, undefined, TZ)).toBe('ABSENT');
    expect(dayStatus(day('2026-12-28 09:30', null), TODAY, undefined, TZ)).toBe('OPEN');
  });

  it('a rejected location exception is no attendance', () => {
    expect(dayStatus(day('2026-12-20 09:30', '2026-12-20 18:30', { exceptionStatus: 'REJECTED' }), TODAY, undefined, TZ)).toBe('ABSENT');
  });

  it('an approved full-day leave is Leave, whatever the clock says', () => {
    expect(dayStatus(day('2026-12-20 09:30', '2026-12-20 10:00'), TODAY, 'FULL', TZ)).toBe('LEAVE');
  });

  it('first-half leave needs 2.5 hours between 1:30 PM and 6:30 PM', () => {
    expect(dayStatus(day('2026-12-20 13:30', '2026-12-20 16:00'), TODAY, 'FIRST_HALF', TZ)).toBe('HALF_DAY_LEAVE');
    // Three hours, but only 1h 30m of it in the second half.
    expect(dayStatus(day('2026-12-20 12:00', '2026-12-20 15:00'), TODAY, 'FIRST_HALF', TZ)).toBe('ABSENT');
  });

  it('second-half leave needs 2.5 hours between 9:30 AM and 1:30 PM', () => {
    expect(dayStatus(day('2026-12-20 09:30', '2026-12-20 13:00'), TODAY, 'SECOND_HALF', TZ)).toBe('HALF_DAY_LEAVE');
    expect(dayStatus(day('2026-12-20 11:30', '2026-12-20 18:30'), TODAY, 'SECOND_HALF', TZ)).toBe('ABSENT');
  });

  it('a half-day leave day never checked out is Absent once past', () => {
    expect(dayStatus(day('2026-12-20 13:30', null), TODAY, 'FIRST_HALF', TZ)).toBe('ABSENT');
  });

  it('a check-out on the next day counts up to the end of the half', () => {
    expect(dayStatus(day('2026-12-20 14:00', '2026-12-21 01:00'), TODAY, 'FIRST_HALF', TZ)).toBe('HALF_DAY_LEAVE');
  });
  it('leave past the paid leaves reads LOP / Half-day LOP', () => {
    const d = day('2026-12-20 13:30', '2026-12-20 18:30');
    expect(dayStatus(d, TODAY, 'FULL', TZ, 1)).toBe('LOP');
    expect(dayStatus(d, TODAY, 'FIRST_HALF', TZ, 0.5)).toBe('HALF_DAY_LOP');
    expect(dayStatus(d, TODAY, 'FIRST_HALF', TZ, 0)).toBe('HALF_DAY_LEAVE');
    expect(dayStatus(day('2026-12-20 13:30', '2026-12-20 14:30'), TODAY, 'FIRST_HALF', TZ, 0.5)).toBe('ABSENT');
  });
});
