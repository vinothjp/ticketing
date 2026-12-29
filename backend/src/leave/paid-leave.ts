import type { PrismaService } from '../prisma/prisma.service';

/**
 * Paid leave and LOP (client request). Within one payroll month an employee's
 * approved leave days — any leave type, a half day counting 0.5 — up to the
 * Organization screen's `paidLeavesPerMonth` are paid, and so are their approved
 * permissions up to `paidPermissionsPerMonth`; everything past that is LOP (loss
 * of pay). Requests are counted in the order they were approved; unused paid
 * leave does not carry over. A blank setting means no paid limit: nothing is LOP.
 *
 * Worked out on read, never stored, so a cancellation or a changed setting is
 * reflected at once. A plain file so the leave and attendance services share it.
 */

export type PaidSettings = { paidLeaves: number | null; paidPermissions: number | null; startDay: number };

export type LopRequest = {
  id: string; userId: string; kind: string; fromDate: string; toDate: string; dayPart: string;
  decidedAt: Date | null; createdAt: Date; requestNumber: string;
};

export type LopResult = {
  /** Request id → LOP days (a leave) or 1 (a permission past the paid count). Only requests with some LOP. */
  byRequest: Map<string, number>;
  /** "userId|YYYY-MM-DD" → LOP days of leave on that date (0.5 or 1). */
  byDay: Map<string, number>;
};

const pad = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
};

/** A start day the payroll month can always have (1–28; anything else reads as 1). */
export const payrollStartDay = (v: number | null | undefined) => (v && v >= 1 && v <= 28 ? Math.floor(v) : 1);

/** The payroll month a date falls in: [start, end] as YYYY-MM-DD. */
export function payrollPeriod(date: string, startDay: number) {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  const sy = d >= startDay ? y : m === 1 ? y - 1 : y;
  const sm = d >= startDay ? m : m === 1 ? 12 : m - 1;
  const start = ymd(sy, sm, startDay);
  const end = ymd(sy, sm + 1, startDay - 1); // day 0 of a month is the last of the one before
  return { start, end };
}

/** Each calendar date of a leave with the days it takes (1, or 0.5 for a half day). */
function leaveUnits(r: LopRequest) {
  if (r.dayPart !== 'FULL') return [{ date: r.fromDate, days: 0.5 }];
  const out: { date: string; days: number }[] = [];
  const end = Date.parse(`${r.toDate}T00:00:00Z`);
  for (let t = Date.parse(`${r.fromDate}T00:00:00Z`); t <= end; t += 86_400_000) {
    out.push({ date: new Date(t).toISOString().slice(0, 10), days: 1 });
  }
  return out;
}

const approvalOrder = (a: LopRequest, b: LopRequest) =>
  (a.decidedAt ?? a.createdAt).getTime() - (b.decidedAt ?? b.createdAt).getTime()
  || a.createdAt.getTime() - b.createdAt.getTime()
  || a.requestNumber.localeCompare(b.requestNumber);

/** LOP over a set of APPROVED requests (pass every one of the payroll months concerned). */
export function computeLop(requests: LopRequest[], s: PaidSettings): LopResult {
  const byRequest = new Map<string, number>();
  const byDay = new Map<string, number>();
  const sorted = [...requests].sort(approvalOrder);

  if (s.paidLeaves != null) {
    const used = new Map<string, number>(); // "userId|periodStart" → paid days used
    for (const r of sorted.filter((x) => x.kind === 'LEAVE')) {
      for (const u of leaveUnits(r)) {
        const key = `${r.userId}|${payrollPeriod(u.date, s.startDay).start}`;
        const before = used.get(key) ?? 0;
        const paid = Math.max(0, Math.min(u.days, s.paidLeaves - before));
        used.set(key, before + paid);
        const lop = u.days - paid;
        if (lop > 0) {
          byRequest.set(r.id, (byRequest.get(r.id) ?? 0) + lop);
          const day = `${r.userId}|${u.date}`;
          byDay.set(day, (byDay.get(day) ?? 0) + lop);
        }
      }
    }
  }

  if (s.paidPermissions != null) {
    const used = new Map<string, number>();
    for (const r of sorted.filter((x) => x.kind === 'PERMISSION')) {
      const key = `${r.userId}|${payrollPeriod(r.fromDate, s.startDay).start}`;
      const n = (used.get(key) ?? 0) + 1;
      used.set(key, n);
      if (n > s.paidPermissions) byRequest.set(r.id, 1);
    }
  }
  return { byRequest, byDay };
}

export async function paidSettings(prisma: PrismaService, clientId: string): Promise<PaidSettings> {
  const c = await prisma.client.findUnique({
    where: { id: clientId },
    select: { paidLeavesPerMonth: true, paidPermissionsPerMonth: true, payrollStartDay: true },
  });
  return {
    paidLeaves: c?.paidLeavesPerMonth ?? null,
    paidPermissions: c?.paidPermissionsPerMonth ?? null,
    startDay: payrollStartDay(c?.payrollStartDay),
  };
}

/**
 * LOP for these employees on the dates `from`–`to`: every approved request of
 * the payroll months those dates touch is read, so the order within a month is
 * whole. No paid limits set → empty, without a query.
 */
export async function loadLop(
  prisma: PrismaService, clientId: string, userIds: string[], from: string, to: string,
): Promise<LopResult> {
  const s = await paidSettings(prisma, clientId);
  if (!userIds.length || (s.paidLeaves == null && s.paidPermissions == null)) return { byRequest: new Map(), byDay: new Map() };
  const start = payrollPeriod(from, s.startDay).start;
  const end = payrollPeriod(to, s.startDay).end;
  const rows = await prisma.leaveRequest.findMany({
    where: { clientId, status: 'APPROVED', userId: { in: [...new Set(userIds)] }, fromDate: { lte: end }, toDate: { gte: start } },
    select: { id: true, userId: true, kind: true, fromDate: true, toDate: true, dayPart: true, decidedAt: true, createdAt: true, requestNumber: true },
  });
  return computeLop(rows, s);
}
