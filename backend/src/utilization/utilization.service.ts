import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { exportWorkbook, type SheetColumn } from '../lib/spreadsheet';

export type UtilActor = { id: string; clientId: string; roles: string[] };
export type UtilFilters = {
  from?: string; to?: string; department?: string; managerId?: string; q?: string;
  groupBy?: string; sort?: string; page?: string; pageSize?: string;
  /** Which work the report counts (client request): `ticket` (default), `cr`, or `all`. */
  kind?: string;
  /** The employee page's status filters (its export follows them): a ticket / CR status label. */
  ticketStatus?: string; crStatus?: string;
};
export type UtilKind = 'ticket' | 'cr' | 'all';
const kindOf = (k?: string): UtilKind => (k === 'cr' || k === 'all' ? k : 'ticket');

/** A working day is Mon–Sat, this many hours (team lead: hard-coded for now — not an Organization setting yet; the screen reads it from the response). */
export const HOURS_PER_DAY = 9;
export const NO_DEPARTMENT = 'No department';
export const NO_MANAGER = '__none__';
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isAdmin = (a: UtilActor) => a.roles.includes('Admin');
const r2 = (n: number) => Math.round(n * 100) / 100;
const dayNo = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
const dayStr = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);
/** Mon–Sat; only Sunday is off. */
const isWeekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() !== 0;

export interface UtilRow {
  userId: string; name: string; employeeId: string | null; department: string; managerId: string | null; managerName: string;
  ticketHours: number; crHours: number; booked: number; available: number; leaveDays: number; utilization: number;
  tickets: number; crTasks: number; teamPeople: number; teamBooked: number; teamAvailable: number; teamUtilization: number | null;
  group: string;
  /** What opens the group's own page: the department, or the manager's id (NO_MANAGER for none). */
  groupKey: string;
}

/**
 * Resource Utilization (client request): hours each person booked on tickets
 * (`TicketWorklog`) and on change requests (task time + UAT defect time) over a
 * period, against what they could have booked — working days (Mon–Sat) × 9 h,
 * less their approved leave and permission hours. Utilization = booked ÷ available.
 *
 * Who sees whom follows the Employee Master's manager line: an Admin everyone,
 * anyone else themselves and their IMMEDIATE reportees. A reportee who manages
 * people carries their whole team's roll-up beside their own figures, so a
 * higher level reads the level below without stepping down every branch.
 */
@Injectable()
export class UtilizationService {
  constructor(private prisma: PrismaService) {}

  private async tz(clientId: string) {
    const c = await this.prisma.client.findUnique({ where: { id: clientId }, select: { timeZone: true } });
    return c?.timeZone || 'Asia/Kolkata';
  }

  private dayOf(d: Date, tz: string, dateOnly: boolean) {
    // A worklog's workDate is a date typed on a form (UTC midnight); anything else is an instant on the org's clock.
    if (dateOnly && d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0) return d.toISOString().slice(0, 10);
    try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d); }
    catch { return d.toISOString().slice(0, 10); }
  }

  private range(f: UtilFilters, tz: string) {
    const today = this.dayOf(new Date(), tz, false);
    const from = f.from && DAY.test(f.from) ? f.from : `${today.slice(0, 8)}01`;
    const to = f.to && DAY.test(f.to) ? f.to : today;
    if (to < from) throw new BadRequestException('To date cannot be before From date');
    if (dayNo(to) - dayNo(from) > 366) throw new BadRequestException('Pick a period of a year or less');
    return { from, to };
  }

  async report(actor: UtilActor, f: UtilFilters, opts: { all?: boolean; userId?: string } = {}) {
    const tz = await this.tz(actor.clientId);
    const { from, to } = this.range(f, tz);
    const lo = new Date(`${from}T00:00:00Z`); lo.setUTCDate(lo.getUTCDate() - 1);
    const hi = new Date(`${to}T00:00:00Z`); hi.setUTCDate(hi.getUTCDate() + 2);

    // Internal staff only: a customer admin not linked to a client yet also has no
    // customerCompanyId, so customer roles are excluded by name too.
    const staff = await this.prisma.user.findMany({
      where: {
        clientId: actor.clientId, customerCompanyId: null,
        userRoles: { none: { role: { name: { in: ['CustomerAdmin', 'Customer'] } } } },
      },
      select: { id: true, name: true, username: true, employeeId: true, department: true, managerId: true, isActive: true },
    });
    const byId = new Map(staff.map((u) => [u.id, u]));
    const nameOf = (id?: string | null) => { const u = id ? byId.get(id) : null; return u ? u.name?.trim() || u.username : ''; };

    // ---- what was booked ----------------------------------------------------------
    type Acc = { t: number; c: number; days: Map<string, { t: number; c: number }>; tickets: Set<string>; crTasks: Set<string> };
    const acc = new Map<string, Acc>();
    const slot = (id: string) => { let a = acc.get(id); if (!a) { a = { t: 0, c: 0, days: new Map(), tickets: new Set(), crTasks: new Set() }; acc.set(id, a); } return a; };
    // Tickets / Change requests / All (client request): hours of a kind not picked are
    // never counted, so every figure, table, chart and the export follow the choice.
    const workKind = kindOf(f.kind);
    const add = (id: string, day: string, kind: 't' | 'c', hours: number, ref: string) => {
      if (day < from || day > to || !byId.has(id)) return;
      if ((workKind === 'ticket' && kind === 'c') || (workKind === 'cr' && kind === 't')) return;
      const a = slot(id);
      a[kind] += hours;
      const d = a.days.get(day) ?? { t: 0, c: 0 };
      d[kind] += hours; a.days.set(day, d);
      (kind === 't' ? a.tickets : a.crTasks).add(ref);
    };
    const [wl, ct, dt] = await Promise.all([
      this.prisma.ticketWorklog.findMany({
        where: { clientId: actor.clientId, userId: { not: null }, workDate: { gte: lo, lt: hi } },
        select: { userId: true, hours: true, workDate: true, ticketId: true },
      }),
      this.prisma.changeRequestTaskTime.findMany({
        where: { task: { clientId: actor.clientId }, userId: { not: null }, createdAt: { gte: lo, lt: hi } },
        select: { userId: true, hours: true, createdAt: true, taskId: true },
      }),
      this.prisma.changeRequestUatDefectTime.findMany({
        where: { defect: { clientId: actor.clientId }, userId: { not: null }, createdAt: { gte: lo, lt: hi } },
        select: { userId: true, hours: true, createdAt: true, defectId: true },
      }),
    ]);
    for (const w of wl) add(w.userId!, this.dayOf(w.workDate, tz, true), 't', Number(w.hours), w.ticketId);
    for (const w of ct) add(w.userId!, this.dayOf(w.createdAt, tz, false), 'c', Number(w.hours), w.taskId);
    for (const w of dt) add(w.userId!, this.dayOf(w.createdAt, tz, false), 'c', Number(w.hours), `d:${w.defectId}`);

    // ---- what could have been booked ---------------------------------------------
    const weekdays: string[] = [];
    for (let n = dayNo(from); n <= dayNo(to); n++) if (isWeekday(dayStr(n))) weekdays.push(dayStr(n));
    // Available hours stop at today: days still to come could not have been worked yet,
    // so a period still running (this month) counts only its days so far.
    const today = this.dayOf(new Date(), tz, false);
    const countedTo = to < today ? to : today;
    const workdays = weekdays.filter((d) => d <= countedTo);
    const leaves = await this.prisma.leaveRequest.findMany({
      where: { clientId: actor.clientId, status: 'APPROVED', fromDate: { lte: countedTo }, toDate: { gte: from } },
      select: { userId: true, kind: true, fromDate: true, toDate: true, dayPart: true, minutes: true },
    });
    const leaveDays = new Map<string, number>();
    const permMinutes = new Map<string, number>();
    for (const l of leaves) {
      if (l.kind === 'PERMISSION') { permMinutes.set(l.userId, (permMinutes.get(l.userId) ?? 0) + l.minutes); continue; }
      const days = workdays.filter((d) => d >= l.fromDate && d <= l.toDate).length * (l.dayPart === 'FULL' ? 1 : 0.5);
      leaveDays.set(l.userId, (leaveDays.get(l.userId) ?? 0) + days);
    }
    const availableFor = (id: string) =>
      Math.max(0, (workdays.length - (leaveDays.get(id) ?? 0)) * HOURS_PER_DAY - (permMinutes.get(id) ?? 0) / 60);

    // ---- subtree roll-ups (a person plus everyone beneath them) -------------------
    const kids = new Map<string, string[]>();
    for (const u of staff) if (u.managerId) kids.set(u.managerId, [...(kids.get(u.managerId) ?? []), u.id]);
    const subtree = (id: string) => {
      const out = new Set<string>([id]); const q = [...(kids.get(id) ?? [])];
      while (q.length) { const n = q.shift()!; if (out.has(n)) continue; out.add(n); q.push(...(kids.get(n) ?? [])); }
      return out;
    };

    // ---- who this viewer may see --------------------------------------------------
    const scope = (isAdmin(actor)
      ? staff
      : staff.filter((u) => u.id === actor.id || u.managerId === actor.id))
      // One person's page asks for their row alone — inside the same visibility rule.
      .filter((u) => !opts.userId || u.id === opts.userId);

    const q = f.q?.trim().toLowerCase();
    const groupBy = f.groupBy === 'department' || f.groupBy === 'manager' ? f.groupBy : '';
    let rows: UtilRow[] = scope
      .filter((u) => u.isActive || (acc.get(u.id)?.t ?? 0) + (acc.get(u.id)?.c ?? 0) > 0)
      // A group's page (client request) opens on its key: a department, or 'No department';
      // a manager's id, or NO_MANAGER for people with none.
      .filter((u) => !f.department || (u.department?.trim() || NO_DEPARTMENT) === f.department.trim())
      .filter((u) => !f.managerId || (f.managerId === NO_MANAGER ? !u.managerId : u.managerId === f.managerId))
      .filter((u) => !q || [u.name, u.username, u.employeeId].some((x) => x?.toLowerCase().includes(q)))
      .map((u) => {
        const a = acc.get(u.id);
        const booked = (a?.t ?? 0) + (a?.c ?? 0);
        const available = availableFor(u.id);
        // Someone who has left counts in the team only if they booked hours in the period —
        // otherwise their full available hours would drag the team's figure down.
        const inTeam = (id: string) => !!byId.get(id)?.isActive || (acc.get(id)?.t ?? 0) + (acc.get(id)?.c ?? 0) > 0;
        const members = kids.has(u.id) ? [...subtree(u.id)].filter(inTeam) : [];
        const team = members.some((id) => id !== u.id) ? members : [];
        const teamBooked = team.reduce((n, id) => n + (acc.get(id)?.t ?? 0) + (acc.get(id)?.c ?? 0), 0);
        const teamAvailable = team.reduce((n, id) => n + availableFor(id), 0);
        const department = u.department?.trim() || NO_DEPARTMENT;
        const managerName = nameOf(u.managerId);
        return {
          userId: u.id, name: nameOf(u.id), employeeId: u.employeeId, department, managerId: u.managerId, managerName,
          ticketHours: r2(a?.t ?? 0), crHours: r2(a?.c ?? 0), booked: r2(booked), available: r2(available),
          leaveDays: leaveDays.get(u.id) ?? 0, utilization: available > 0 ? r2((booked / available) * 100) : 0,
          tickets: a?.tickets.size ?? 0, crTasks: a?.crTasks.size ?? 0,
          teamPeople: team.length, teamBooked: r2(teamBooked), teamAvailable: r2(teamAvailable),
          teamUtilization: team.length && teamAvailable > 0 ? r2((teamBooked / teamAvailable) * 100) : null,
          group: groupBy === 'department' ? department : groupBy === 'manager' ? managerName || 'No manager' : '',
          groupKey: groupBy === 'department' ? department : groupBy === 'manager' ? u.managerId ?? NO_MANAGER : '',
        };
      });

    const sort = f.sort === 'name' || f.sort === 'booked' || f.sort === 'available' ? f.sort : 'utilization';
    const key = (r: UtilRow) => (sort === 'name' ? 0 : sort === 'booked' ? -r.booked : sort === 'available' ? -r.available : -r.utilization);
    rows.sort((a, b) => a.group.localeCompare(b.group) || key(a) - key(b) || a.name.localeCompare(b.name));

    // ---- aggregates over the whole filtered set ----------------------------------
    const sum = (list: UtilRow[]) => {
      const booked = list.reduce((n, r) => n + r.booked, 0);
      const available = list.reduce((n, r) => n + r.available, 0);
      return {
        people: list.length, ticketHours: r2(list.reduce((n, r) => n + r.ticketHours, 0)), crHours: r2(list.reduce((n, r) => n + r.crHours, 0)),
        booked: r2(booked), available: r2(available), utilization: available > 0 ? r2((booked / available) * 100) : 0,
      };
    };
    // Tickets worked inside the period only (the worklog fetch reaches a day either side for time zones).
    const summary = { ...sum(rows), tickets: new Set(rows.flatMap((r) => [...(acc.get(r.userId)?.tickets ?? [])])).size };
    const groups = groupBy
      ? [...new Set(rows.map((r) => r.group))].sort((a, b) => a.localeCompare(b))
        .map((g) => { const list = rows.filter((r) => r.group === g); return { label: g, key: list[0].groupKey, ...sum(list) }; })
      : [];

    // Trend: a column a day, or a month once the period is long.
    const monthly = weekdays.length > 62;
    const bucket = new Map<string, { t: number; c: number }>();
    for (const r of rows) for (const [d, v] of acc.get(r.userId)?.days ?? []) {
      const k = monthly ? d.slice(0, 7) : d;
      const b = bucket.get(k) ?? { t: 0, c: 0 };
      b.t += v.t; b.c += v.c; bucket.set(k, b);
    }
    const trend = [...bucket.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([label, v]) => ({ label, ticket: r2(v.t), cr: r2(v.c) }));
    const chartPeople = [...rows].sort((a, b) => b.booked - a.booked).slice(0, 12)
      .map((r) => ({ name: r.name, ticketHours: r.ticketHours, crHours: r.crHours, available: r.available, utilization: r.utilization }));

    // Filter choices, as far as this viewer may use them.
    const departments = [...new Set(scope.map((u) => u.department?.trim()).filter(Boolean) as string[])].sort();
    const managers = [...new Set(scope.map((u) => u.managerId).filter(Boolean) as string[])]
      .map((id) => ({ id, name: nameOf(id) })).sort((a, b) => a.name.localeCompare(b.name));

    const total = rows.length;
    const pageSize = Math.min(100, Math.max(5, Number(f.pageSize) || 25));
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(pages, Math.max(1, Number(f.page) || 1));
    return {
      from, to, countedTo, kind: workKind, hoursPerDay: HOURS_PER_DAY, workingDays: workdays.length, isAdmin: isAdmin(actor), groupBy,
      summary, groups, trend, trendUnit: monthly ? 'month' : 'day', chartPeople, departments, managers,
      items: opts.all ? rows : rows.slice((page - 1) * pageSize, page * pageSize), total, page, pageSize, pages,
    };
  }

  async exportBook(actor: UtilActor, f: UtilFilters) {
    const rep = await this.report(actor, f, { all: true });
    const pct = (n: number | null) => (n == null ? '' : `${n}%`);
    // No working hours in the period (a Sunday, a full-leave day): hours booked then are day-off work, not 0%.
    const util = (x: { booked: number; available: number; utilization: number }) =>
      x.available > 0 ? x.utilization : x.booked > 0 ? 'Day off' : '';
    const cols: SheetColumn<UtilRow>[] = [
      ...(rep.groupBy ? [{ header: rep.groupBy === 'department' ? 'Department group' : 'Manager group', value: (r: UtilRow) => r.group, width: 22 }] : []),
      { header: 'Employee ID', value: (r) => r.employeeId ?? '', width: 14 },
      { header: 'Employee', value: (r) => r.name, width: 24 },
      { header: 'Department', value: (r) => r.department, width: 18 },
      { header: 'Manager', value: (r) => r.managerName, width: 22 },
      { header: 'Ticket hours', value: (r) => r.ticketHours, width: 12 },
      { header: 'Change request hours', value: (r) => r.crHours, width: 16 },
      { header: 'Booked hours', value: (r) => r.booked, width: 12 },
      { header: 'Available hours', value: (r) => r.available, width: 14 },
      { header: 'Leave days', value: (r) => r.leaveDays, width: 10 },
      { header: 'Utilization %', value: (r) => util(r), width: 12 },
      { header: 'Tickets worked', value: (r) => r.tickets, width: 12 },
      { header: 'CR tasks / defects', value: (r) => r.crTasks, width: 14 },
      { header: 'Team size', value: (r) => r.teamPeople || '', width: 10 },
      { header: 'Team utilization', value: (r) => pct(r.teamUtilization), width: 14 },
    ];
    const gcols: SheetColumn<(typeof rep.groups)[number]>[] = [
      { header: rep.groupBy === 'manager' ? 'Manager' : 'Department', value: (g) => g.label, width: 24 },
      { header: 'People', value: (g) => g.people, width: 8 },
      { header: 'Ticket hours', value: (g) => g.ticketHours, width: 12 },
      { header: 'Change request hours', value: (g) => g.crHours, width: 16 },
      { header: 'Booked hours', value: (g) => g.booked, width: 12 },
      { header: 'Available hours', value: (g) => g.available, width: 14 },
      { header: 'Utilization %', value: (g) => util(g), width: 12 },
    ];
    // The sheet carries only the picked kind's columns, like the screen.
    const drop = rep.kind === 'ticket' ? ['Change request hours', 'CR tasks / defects'] : rep.kind === 'cr' ? ['Ticket hours', 'Tickets worked'] : [];
    const keep = <T,>(list: SheetColumn<T>[]) => list.filter((c) => !drop.includes(c.header));
    const book = exportWorkbook([
      { name: 'Utilization', columns: keep(cols), rows: rep.items as UtilRow[] },
      ...(rep.groups.length ? [{ name: 'Groups', columns: keep(gcols), rows: rep.groups }] : []),
    ]);
    return { book, from: rep.from, to: rep.to, kind: rep.kind };
  }

  /**
   * One employee's tickets and change requests (client request — kept simple):
   * the tickets they are the assigned agent of, and the CRs they are an agent of
   * (functional or FSD approval), that were open at some point in the period —
   * raised by its last day and not finished before its first — each with its
   * current status and the hours this person booked on it in the period. Visibility
   * and the headline figures come from `report()`, so someone outside the viewer's
   * report reads as not found.
   */
  async employeeWork(actor: UtilActor, userId: string, f: UtilFilters) {
    const rep = await this.report(actor, { from: f.from, to: f.to, kind: f.kind }, { all: true, userId });
    const row = (rep.items as UtilRow[])[0];
    if (!row) throw new NotFoundException('Employee not found');
    const tz = await this.tz(actor.clientId);
    const { from, to } = rep;
    const lo = new Date(`${from}T00:00:00Z`); lo.setUTCDate(lo.getUTCDate() - 1);
    const hi = new Date(`${to}T00:00:00Z`); hi.setUTCDate(hi.getUTCDate() + 2);
    const inRange = (d: string) => d >= from && d <= to;
    const day = (d: Date) => this.dayOf(d, tz, false);

    type Item = { type: 'ticket' | 'cr'; id: string; number: string; title: string; client: string; status: string; stage: string | null; role: string | null; hours: number };
    const tickets: Item[] = [];
    const crs: Item[] = [];
    // Every status on the tenant's lists, in list order — the page's filters offer all of them, not just those present.
    const [ticketStatusOptions, crStatusOptions] = await Promise.all([
      this.prisma.picklistOption.findMany({ where: { clientId: actor.clientId, listKey: 'ticketStatus', isActive: true }, orderBy: { sortOrder: 'asc' }, select: { label: true } }),
      this.prisma.changeRequestOption.findMany({ where: { clientId: actor.clientId, listKey: 'status', isActive: true }, orderBy: { sortOrder: 'asc' }, select: { label: true } }),
    ]).then(([t, c]) => [t.map((o) => o.label), c.map((o) => o.label)]);

    if (rep.kind !== 'cr') {
      const labels = new Map((await this.prisma.picklistOption.findMany({
        where: { clientId: actor.clientId, listKey: 'ticketStatus' }, select: { value: true, label: true },
      })).map((o) => [o.value, o.label]));
      const held = await this.prisma.ticket.findMany({
        where: { clientId: actor.clientId, technicians: { some: { userId } }, createdAt: { lt: hi } },
        select: { id: true, ticketNumber: true, subject: true, description: true, ticketStatus: true, statusChangedAt: true, createdAt: true, customerCompany: { select: { name: true } } },
      });
      const FINISHED = ['resolved', 'closed', 'rejected', 'duplicate'];
      const live = held.filter((t) => {
        if (day(t.createdAt) > to) return false;
        const label = (labels.get(t.ticketStatus) ?? t.ticketStatus).trim().toLowerCase();
        // Finished before the period began: not part of it.
        return !(FINISHED.includes(label) && day(t.statusChangedAt ?? t.createdAt) < from);
      });
      const logs = live.length ? await this.prisma.ticketWorklog.findMany({
        where: { clientId: actor.clientId, userId, ticketId: { in: live.map((t) => t.id) }, workDate: { gte: lo, lt: hi } },
        select: { ticketId: true, hours: true, workDate: true },
      }) : [];
      const hours = new Map<string, number>();
      for (const w of logs) if (inRange(this.dayOf(w.workDate, tz, true))) hours.set(w.ticketId, (hours.get(w.ticketId) ?? 0) + Number(w.hours));
      for (const t of live) {
        tickets.push({
          type: 'ticket', id: t.id, number: t.ticketNumber,
          // A ticket reads by its description (client request), the subject only when that is empty.
          title: t.description?.replace(/\s+/g, ' ').trim() || t.subject,
          client: t.customerCompany?.name ?? 'Internal', status: labels.get(t.ticketStatus) ?? t.ticketStatus,
          stage: null, role: null, hours: r2(hours.get(t.id) ?? 0),
        });
      }
    }

    if (rep.kind !== 'ticket') {
      const labels = new Map((await this.prisma.changeRequestOption.findMany({
        where: { clientId: actor.clientId, listKey: 'status' }, select: { value: true, label: true },
      })).map((o) => [o.value, o.label]));
      const held = await this.prisma.changeRequest.findMany({
        where: { clientId: actor.clientId, OR: [{ functionalAgentUserId: userId }, { fsdAgentUserId: userId }], createdAt: { lt: hi } },
        select: { id: true, crNumber: true, title: true, customer: true, status: true, stage: true, functionalAgentUserId: true, fsdAgentUserId: true, createdAt: true, updatedAt: true },
      });
      const live = held.filter((c) => {
        if (day(c.createdAt) > to) return false;
        const label = (labels.get(c.status) ?? c.status).trim().toLowerCase();
        const finished = c.stage === 'Close' || ['rejected', 'cancelled', 'canceled'].includes(label);
        return !(finished && day(c.updatedAt) < from);
      });
      const ids = live.map((c) => c.id);
      const [taskTime, defectTime] = ids.length ? await Promise.all([
        this.prisma.changeRequestTaskTime.findMany({
          where: { userId, task: { changeRequestId: { in: ids } }, createdAt: { gte: lo, lt: hi } },
          select: { hours: true, createdAt: true, task: { select: { changeRequestId: true } } },
        }),
        this.prisma.changeRequestUatDefectTime.findMany({
          where: { userId, defect: { changeRequestId: { in: ids } }, createdAt: { gte: lo, lt: hi } },
          select: { hours: true, createdAt: true, defect: { select: { changeRequestId: true } } },
        }),
      ]) : [[], []];
      const hours = new Map<string, number>();
      for (const t of taskTime) if (inRange(day(t.createdAt))) hours.set(t.task.changeRequestId, (hours.get(t.task.changeRequestId) ?? 0) + Number(t.hours));
      for (const d of defectTime) if (inRange(day(d.createdAt))) hours.set(d.defect.changeRequestId, (hours.get(d.defect.changeRequestId) ?? 0) + Number(d.hours));
      for (const c of live) {
        const role = [c.functionalAgentUserId === userId && 'Functional agent', c.fsdAgentUserId === userId && 'FSD approval agent'].filter(Boolean).join(' · ');
        crs.push({
          type: 'cr', id: c.id, number: c.crNumber, title: c.title, client: c.customer ?? 'Internal',
          status: labels.get(c.status) ?? c.status,
          // The Commercial stage is the Admins' alone: anyone else reads it as Planning.
          stage: c.stage === 'Commercial' && !isAdmin(actor) ? 'Planning' : c.stage,
          role, hours: r2(hours.get(c.id) ?? 0),
        });
      }
    }

    const byNumber = (a: Item, b: Item) => b.number.localeCompare(a.number);
    const count = (list: Item[]) => Object.entries(list.reduce<Record<string, number>>((m, i) => ({ ...m, [i.status]: (m[i.status] ?? 0) + 1 }), {}))
      .map(([status, n]) => ({ status, count: n })).sort((a, b) => b.count - a.count || a.status.localeCompare(b.status));
    return {
      from, to, countedTo: rep.countedTo, kind: rep.kind, hoursPerDay: rep.hoursPerDay, workingDays: rep.workingDays,
      employee: row,
      tickets: tickets.sort(byNumber), crs: crs.sort(byNumber),
      ticketStatusCounts: count(tickets), crStatusCounts: count(crs), ticketStatusOptions, crStatusOptions,
    };
  }

  async employeeExport(actor: UtilActor, userId: string, f: UtilFilters) {
    const rep = await this.employeeWork(actor, userId, f);
    type Line = { type: string; number: string; client: string; title: string; status: string; stage: string; role: string; hours: number };
    // The page's status filters, so the sheet is what the screen shows.
    const pick = (list: typeof rep.tickets, status?: string) => (status ? list.filter((i) => i.status === status) : list);
    const lines: Line[] = [...pick(rep.tickets, f.ticketStatus), ...pick(rep.crs, f.crStatus)].map((i) => ({
      type: i.type === 'ticket' ? 'Ticket' : 'Change request', number: i.number, client: i.client, title: i.title,
      status: i.status, stage: i.stage ?? '', role: i.role ?? 'Assigned agent', hours: i.hours,
    }));
    const cols: SheetColumn<Line>[] = [
      { header: 'Type', value: (l) => l.type, width: 16 },
      { header: 'Ticket / CR', value: (l) => l.number, width: 14 },
      { header: 'Client', value: (l) => l.client, width: 26 },
      { header: 'Description / title', value: (l) => l.title, width: 50 },
      { header: 'Status', value: (l) => l.status, width: 18 },
      ...(rep.kind !== 'ticket' ? [{ header: 'Stage', value: (l: Line) => l.stage, width: 14 }, { header: 'Role', value: (l: Line) => l.role, width: 22 }] : []),
      { header: 'Hours (in period)', value: (l) => l.hours, width: 14 },
    ];
    const book = exportWorkbook([{ name: 'Tickets & CRs', columns: cols, rows: lines }]);
    return { book, from: rep.from, to: rep.to, name: rep.employee.employeeId || rep.employee.name };
  }
}
