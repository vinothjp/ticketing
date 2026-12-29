import { computeLop, payrollPeriod, type LopRequest } from './paid-leave';

let n = 0;
const req = (over: Partial<LopRequest> & Pick<LopRequest, 'kind' | 'fromDate'>, approvedAt: string): LopRequest => ({
  id: `r${++n}`, userId: 'u1', toDate: over.toDate ?? over.fromDate, dayPart: 'FULL',
  decidedAt: new Date(approvedAt), createdAt: new Date(approvedAt), requestNumber: `LV-${n}`, ...over,
});

describe('payrollPeriod', () => {
  it('day 1 is the calendar month', () => {
    expect(payrollPeriod('2026-02-14', 1)).toEqual({ start: '2026-02-01', end: '2026-02-28' });
  });
  it('day 26 runs to the 25th of the next month, across a year end', () => {
    expect(payrollPeriod('2026-12-28', 26)).toEqual({ start: '2026-12-26', end: '2027-01-25' });
    expect(payrollPeriod('2027-01-10', 26)).toEqual({ start: '2026-12-26', end: '2027-01-25' });
    expect(payrollPeriod('2026-12-25', 26)).toEqual({ start: '2026-11-26', end: '2026-12-25' });
  });
});

describe('computeLop', () => {
  const s = { paidLeaves: 2, paidPermissions: 1, startDay: 1 };

  it('leave past the paid days is LOP, in approval order, halves counting 0.5', () => {
    const a = req({ kind: 'LEAVE', fromDate: '2026-12-20', toDate: '2026-12-21' }, '2026-12-01'); // 2 days, paid
    const b = req({ kind: 'LEAVE', fromDate: '2026-12-05', dayPart: 'FIRST_HALF' }, '2026-12-02'); // approved later → LOP
    const r = computeLop([b, a], s);
    expect(r.byRequest.get(a.id)).toBeUndefined();
    expect(r.byRequest.get(b.id)).toBe(0.5);
    expect(r.byDay.get('u1|2026-12-05')).toBe(0.5);
  });

  it('a leave crossing the paid line is LOP only for its later days', () => {
    const a = req({ kind: 'LEAVE', fromDate: '2026-12-10', toDate: '2026-12-12' }, '2026-12-01');
    const r = computeLop([a], s);
    expect(r.byRequest.get(a.id)).toBe(1);
    expect(r.byDay.get('u1|2026-12-11')).toBeUndefined();
    expect(r.byDay.get('u1|2026-12-12')).toBe(1);
  });

  it('nothing carries over: each payroll month starts fresh, and a leave across months splits', () => {
    const a = req({ kind: 'LEAVE', fromDate: '2026-12-30', toDate: '2027-01-02' }, '2026-12-01'); // 2 Dec + 2 Jan days
    expect(computeLop([a], s).byRequest.get(a.id)).toBeUndefined();
  });

  it('permissions past the paid count are LOP', () => {
    const a = req({ kind: 'PERMISSION', fromDate: '2026-12-03' }, '2026-12-01');
    const b = req({ kind: 'PERMISSION', fromDate: '2026-12-02' }, '2026-12-04');
    const r = computeLop([a, b], s);
    expect(r.byRequest.get(a.id)).toBeUndefined();
    expect(r.byRequest.get(b.id)).toBe(1);
  });

  it('blank settings mean nothing is LOP', () => {
    const a = req({ kind: 'LEAVE', fromDate: '2026-12-01', toDate: '2026-12-31' }, '2026-12-01');
    const p = req({ kind: 'PERMISSION', fromDate: '2026-12-02' }, '2026-12-01');
    expect(computeLop([a, p], { paidLeaves: null, paidPermissions: null, startDay: 1 }).byRequest.size).toBe(0);
  });

  it('employees are counted apart', () => {
    const a = req({ kind: 'LEAVE', fromDate: '2026-12-01', toDate: '2026-12-02' }, '2026-12-01');
    const b = req({ kind: 'LEAVE', fromDate: '2026-12-01', toDate: '2026-12-02', userId: 'u2' }, '2026-12-02');
    expect(computeLop([a, b], s).byRequest.size).toBe(0);
  });
});
