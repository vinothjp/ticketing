import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { LeaveNotifyService } from './leave-notify.service';
import {
  ImportResult, asDate, asEnum, asText, errorText, exportSheet, importTemplate, readSheet, rowReader,
} from '../lib/spreadsheet';
import { staffMatcher } from '../lib/staff-lookup';
import { LEAVE_COLUMNS, type LeaveSheetRow } from './leave-sheet';
import { loadLop, type LopResult } from './paid-leave';
import {
  DAY_PARTS, DAY_PART_LABELS, DAY_RE, DEFAULT_LEAVE_TYPES, KIND_LABELS, LEAVE_KINDS, LEAVE_STATUSES, STATUS_LABELS, TIME_RE,
} from './leave-meta';
import type { CreateLeaveDto, LeaveCancelDto, LeaveDecisionDto } from './dto/leave.dto';

export type LeaveActor = { id: string; clientId: string; roles: string[] };
export type LeaveFilters = {
  scope?: string; status?: string; kind?: string; userId?: string; leaveType?: string;
  from?: string; to?: string; q?: string; page?: string; pageSize?: string;
};

const isAdmin = (a: LeaveActor) => a.roles.includes('Admin');
const OPEN = ['PENDING', 'APPROVED'];
const hrs = (minutes: number) => Math.round((minutes / 60) * 100) / 100;
const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const dayNumber = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
const validDay = (d: string) =>
  DAY_RE.test(d) && !isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

type Person = {
  id: string; name: string | null; username: string; employeeId: string | null; managerId: string | null; isActive: boolean;
  /** An Admin's own request is decided by the Admins alone (client request). */
  isAdmin: boolean; isManager: boolean;
};
type Shape = {
  kind: string; leaveType: string | null; fromDate: string; toDate: string; dayPart: string;
  days: number; startTime: string | null; endTime: string | null; minutes: number;
};

/**
 * Leave & Permission (client request). A leave spans dates, a permission is a
 * few hours of one day; past dates are allowed so earlier records can be
 * entered. The manager line is the Employee Master's `managerId`:
 *   - a manager always SEES everyone beneath them, at every level;
 *   - who may APPROVE is the Organization screen's `leaveApprovalScope` —
 *     the direct manager only (IMMEDIATE) or any manager above (ALL_LEVELS);
 *   - a staff member's or a Manager's request goes up their manager line (and
 *     any Admin may decide it too);
 *   - an Admin's own request goes to the Admins alone — that Admin included,
 *     no manager above them (client request);
 *   - nobody but an Admin decides their own.
 * Permission hours a month are capped by `permissionHoursPerMonth`, checked when
 * a request is made and again when it is approved.
 */
@Injectable()
export class LeaveService {
  private readonly logger = new Logger(LeaveService.name);

  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private notify: LeaveNotifyService,
  ) {}

  // ---- people & hierarchy -----------------------------------------------------------

  private async staff(clientId: string) {
    const users = await this.prisma.user.findMany({
      where: { clientId, customerCompanyId: null },
      select: {
        id: true, name: true, username: true, employeeId: true, managerId: true, isActive: true,
        userRoles: { select: { role: { select: { name: true } } } },
      },
    });
    const rows: Person[] = users.map(({ userRoles, ...u }) => {
      const roles = userRoles.map((r) => r.role.name);
      return { ...u, isAdmin: roles.includes('Admin'), isManager: roles.includes('Manager') };
    });
    return new Map(rows.map((p) => [p.id, p]));
  }

  private nameOf(p?: Person | null) {
    return p ? p.name?.trim() || p.username : '';
  }

  /** Everyone beneath `id`, at every level (cycle-safe). */
  private descendants(staff: Map<string, Person>, id: string) {
    const kids = new Map<string, string[]>();
    for (const p of staff.values()) if (p.managerId) kids.set(p.managerId, [...(kids.get(p.managerId) ?? []), p.id]);
    const out = new Set<string>();
    const queue = [...(kids.get(id) ?? [])];
    while (queue.length) {
      const next = queue.shift()!;
      if (next === id || out.has(next)) continue;
      out.add(next);
      queue.push(...(kids.get(next) ?? []));
    }
    return out;
  }

  /** The managers above `id`, nearest first (cycle-safe). */
  private ancestors(staff: Map<string, Person>, id: string) {
    const out: string[] = [];
    let cur = staff.get(id)?.managerId;
    while (cur && cur !== id && !out.includes(cur)) {
      out.push(cur);
      cur = staff.get(cur)?.managerId;
    }
    return out;
  }

  private async settings(clientId: string) {
    const c = await this.prisma.client.findUnique({
      where: { id: clientId },
      select: { permissionHoursPerMonth: true, leaveApprovalScope: true, dateFormat: true, timeFormat: true, timeZone: true },
    });
    return {
      limitMinutes: c?.permissionHoursPerMonth != null ? Math.round(c.permissionHoursPerMonth * 60) : null,
      scope: c?.leaveApprovalScope === 'ALL_LEVELS' ? 'ALL_LEVELS' : 'IMMEDIATE',
      org: c,
    };
  }

  /**
   * Who may approve `requesterId`'s requests (not counting Admins, who always may).
   * None for an Admin: their requests go to the Admins alone.
   */
  private approverIds(staff: Map<string, Person>, requesterId: string, scope: string) {
    const me = staff.get(requesterId);
    if (me?.isAdmin) return [];
    const above = this.ancestors(staff, requesterId).filter((id) => staff.get(id)?.isActive);
    if (scope === 'ALL_LEVELS') return above;
    const direct = staff.get(requesterId)?.managerId;
    return direct && above.includes(direct) ? [direct] : [];
  }

  private canDecide(actor: LeaveActor, requesterId: string, staff: Map<string, Person>, scope: string) {
    // An Admin decides anyone's, their own included (client request).
    if (isAdmin(actor)) return true;
    if (actor.id === requesterId) return false;
    return this.approverIds(staff, requesterId, scope).includes(actor.id);
  }

  private canSee(actor: LeaveActor, userId: string, staff: Map<string, Person>) {
    return isAdmin(actor) || actor.id === userId || this.descendants(staff, actor.id).has(userId);
  }

  private async admins(clientId: string) {
    const rows = await this.prisma.user.findMany({
      where: { clientId, customerCompanyId: null, isActive: true, userRoles: { some: { role: { name: 'Admin' } } } },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  // ---- permission hours -------------------------------------------------------------

  /** One employee's permission hours for a month ("YYYY-MM"): the cap, what is approved, what waits, what is left. */
  async balance(actor: LeaveActor, userId: string | undefined, month: string) {
    const target = userId || actor.id;
    if (!/^\d{4}-\d{2}$/.test(month)) throw new BadRequestException('Month must be YYYY-MM');
    const staff = await this.staff(actor.clientId);
    if (!staff.has(target)) throw new NotFoundException('Employee not found');
    if (!this.canSee(actor, target, staff)) throw new ForbiddenException('You cannot see this employee');
    return this.monthBalance(actor.clientId, target, month);
  }

  private async monthBalance(clientId: string, userId: string, month: string, excludeId?: string) {
    const { limitMinutes } = await this.settings(clientId);
    const rows = await this.prisma.leaveRequest.findMany({
      where: {
        clientId, userId, kind: 'PERMISSION', status: { in: OPEN }, fromDate: { startsWith: month },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { status: true, minutes: true },
    });
    const approved = rows.filter((r) => r.status === 'APPROVED').reduce((n, r) => n + r.minutes, 0);
    const pending = rows.filter((r) => r.status === 'PENDING').reduce((n, r) => n + r.minutes, 0);
    return {
      month,
      limitHours: limitMinutes == null ? null : hrs(limitMinutes),
      approvedHours: hrs(approved),
      pendingHours: hrs(pending),
      // What is still free once approved AND waiting requests are counted.
      remainingHours: limitMinutes == null ? null : hrs(Math.max(0, limitMinutes - approved - pending)),
      limitMinutes,
      approvedMinutes: approved,
      pendingMinutes: pending,
    };
  }

  // ---- validation -------------------------------------------------------------------

  /** The tenant's leave types (the `leaveType` option list), else the seeded defaults. */
  private async leaveTypes(clientId: string) {
    const rows = await this.prisma.picklistOption.findMany({
      where: { clientId, listKey: 'leaveType', isActive: true }, orderBy: { sortOrder: 'asc' }, select: { value: true },
    });
    return rows.length ? rows.map((r) => r.value) : DEFAULT_LEAVE_TYPES;
  }

  /** A leave's type as the list spells it (case ignored); blank takes the list's first. Refused when not on the list. */
  private async resolveLeaveType(clientId: string, kind: string, typed?: string | null) {
    if (kind !== 'LEAVE') return undefined;
    const types = await this.leaveTypes(clientId);
    const t = typed?.trim();
    if (!t) return types[0];
    const hit = types.find((x) => x.toLowerCase() === t.toLowerCase());
    if (!hit) throw new BadRequestException(`Leave type "${t}" is not one of ${types.join(', ')}`);
    return hit;
  }

  private shape(dto: {
    kind: string; fromDate: string; toDate?: string; dayPart?: string; startTime?: string; endTime?: string; leaveType?: string;
  }): Shape {
    if (!validDay(dto.fromDate)) throw new BadRequestException('From date is not a valid date');
    if (dto.kind === 'LEAVE') {
      const toDate = dto.toDate || dto.fromDate;
      if (!validDay(toDate)) throw new BadRequestException('To date is not a valid date');
      if (toDate < dto.fromDate) throw new BadRequestException('To date cannot be before From date');
      const dayPart = dto.dayPart || 'FULL';
      if (dayPart !== 'FULL' && toDate !== dto.fromDate) throw new BadRequestException('A half day is for a single date');
      const days = dayPart === 'FULL' ? dayNumber(toDate) - dayNumber(dto.fromDate) + 1 : 0.5;
      if (days > 366) throw new BadRequestException('A leave cannot run longer than a year');
      return { kind: 'LEAVE', leaveType: dto.leaveType || null, fromDate: dto.fromDate, toDate, dayPart, days, startTime: null, endTime: null, minutes: 0 };
    }
    if (!dto.startTime || !dto.endTime) throw new BadRequestException('A permission needs a start and an end time');
    if (!TIME_RE.test(dto.startTime) || !TIME_RE.test(dto.endTime)) throw new BadRequestException('Times must be HH:mm');
    const minutes = toMinutes(dto.endTime) - toMinutes(dto.startTime);
    if (minutes <= 0) throw new BadRequestException('End time must be after start time');
    return {
      kind: 'PERMISSION', leaveType: null, fromDate: dto.fromDate, toDate: dto.fromDate, dayPart: 'FULL', days: 0,
      startTime: dto.startTime, endTime: dto.endTime, minutes,
    };
  }

  /** No request may overlap another open one of the same employee. */
  private async assertNoOverlap(clientId: string, userId: string, s: Shape) {
    const others = await this.prisma.leaveRequest.findMany({
      where: { clientId, userId, status: { in: OPEN }, fromDate: { lte: s.toDate }, toDate: { gte: s.fromDate } },
    });
    for (const o of others) {
      const clash = (what: string) =>
        new BadRequestException(`Overlaps ${o.requestNumber} (${what}, ${o.fromDate}${o.toDate !== o.fromDate ? ` to ${o.toDate}` : ''})`);
      if (s.kind === 'LEAVE' && o.kind === 'LEAVE') {
        const halves = s.fromDate === s.toDate && o.fromDate === o.toDate
          && s.dayPart !== 'FULL' && o.dayPart !== 'FULL' && s.dayPart !== o.dayPart;
        if (!halves) throw clash('leave');
      } else if (s.kind === 'LEAVE' && o.kind === 'PERMISSION') {
        if (s.dayPart === 'FULL') throw clash('permission');
      } else if (s.kind === 'PERMISSION' && o.kind === 'LEAVE') {
        if (o.dayPart === 'FULL') throw clash('leave');
      } else if (toMinutes(s.startTime!) < toMinutes(o.endTime!) && toMinutes(o.startTime!) < toMinutes(s.endTime!)) {
        throw clash('permission');
      }
    }
  }

  private async assertWithinQuota(
    clientId: string, userId: string, s: { kind: string; fromDate: string; minutes: number }, countPending: boolean, excludeId?: string,
  ) {
    if (s.kind !== 'PERMISSION') return;
    const b = await this.monthBalance(clientId, userId, s.fromDate.slice(0, 7), excludeId);
    if (b.limitMinutes == null) return;
    const used = b.approvedMinutes + (countPending ? b.pendingMinutes : 0);
    if (used + s.minutes > b.limitMinutes) {
      const left = hrs(Math.max(0, b.limitMinutes - used));
      throw new BadRequestException(
        `Only ${left} permission hour${left === 1 ? '' : 's'} left for ${s.fromDate.slice(0, 7)} (limit ${b.limitHours} h a month, ${hrs(s.minutes)} h asked)`,
      );
    }
  }

  // ---- create -----------------------------------------------------------------------

  private async insert(
    clientId: string,
    s: Shape,
    d: { userId: string; createdById: string; reason: string; status: string; decidedById?: string | null; decisionNote?: string | null },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const c = await tx.client.update({ where: { id: clientId }, data: { leaveSequence: { increment: 1 } }, select: { leaveSequence: true } });
      return tx.leaveRequest.create({
        data: {
          clientId, requestNumber: `LV-${String(c.leaveSequence).padStart(6, '0')}`,
          userId: d.userId, kind: s.kind, leaveType: s.leaveType, fromDate: s.fromDate, toDate: s.toDate,
          dayPart: s.dayPart, days: s.days, startTime: s.startTime, endTime: s.endTime, minutes: s.minutes,
          reason: d.reason, status: d.status, createdById: d.createdById,
          decidedById: d.decidedById ?? null, decidedAt: d.decidedById ? new Date() : null, decisionNote: d.decisionNote ?? null,
        },
      });
    });
  }

  async create(actor: LeaveActor, dto: CreateLeaveDto) {
    const staff = await this.staff(actor.clientId);
    const forOther = !!dto.userId && dto.userId !== actor.id;
    if ((forOther || dto.recordApproved) && !isAdmin(actor)) {
      throw new ForbiddenException('Only an Admin records a request for someone else, or as already approved');
    }
    const userId = dto.userId || actor.id;
    const person = staff.get(userId);
    if (!person) throw new BadRequestException('Employee not found');
    if (!person.isActive && !dto.recordApproved) throw new BadRequestException('That employee is inactive');

    const s = this.shape({ ...dto, leaveType: await this.resolveLeaveType(actor.clientId, dto.kind, dto.leaveType) });
    await this.assertNoOverlap(actor.clientId, userId, s);
    // A request counts approved AND waiting hours; an already-approved record counts approved ones only
    // (what waits is still to be decided against it).
    await this.assertWithinQuota(actor.clientId, userId, s, !dto.recordApproved);

    const row = await this.insert(actor.clientId, s, {
      userId, createdById: actor.id, reason: dto.reason.trim(),
      status: dto.recordApproved ? 'APPROVED' : 'PENDING', decidedById: dto.recordApproved ? actor.id : null,
    });
    if (!dto.recordApproved) await this.announce(actor, row, person, staff);
    else {
      // The Email Configuration's LEAVE_RECORDED event (by default a bell to the employee; never to the Admin who recorded it).
      this.notify.fire(actor.clientId, 'LEAVE_RECORDED', row.id, {
        actorId: actor.id, actorName: this.nameOf(staff.get(actor.id)), approverIds: [],
        bellTitle: `${KIND_LABELS[row.kind]} ${row.requestNumber} was recorded for you as approved`,
        othersTitle: `${this.nameOf(staff.get(actor.id))} recorded ${KIND_LABELS[row.kind].toLowerCase()} ${row.requestNumber} for ${this.nameOf(person)} as approved`,
      });
    }
    return this.one(actor, row.id);
  }

  /** Whoever may approve: the manager line, else the Admins (always, for a Manager's or an Admin's own). */
  private async deciders(clientId: string, staff: Map<string, Person>, userId: string) {
    const { scope } = await this.settings(clientId);
    const to = this.approverIds(staff, userId, scope);
    return to.length ? to : this.admins(clientId);
  }

  /** The Email Configuration's LEAVE_REQUESTED event — to whoever may approve it. */
  private async announce(actor: LeaveActor, row: { id: string; kind: string; requestNumber: string; fromDate: string }, person: Person, staff: Map<string, Person>) {
    this.notify.fire(actor.clientId, 'LEAVE_REQUESTED', row.id, {
      actorId: actor.id, actorName: this.nameOf(staff.get(actor.id)),
      approverIds: await this.deciders(actor.clientId, staff, person.id),
      bellTitle: `${this.nameOf(person)} requested ${row.kind === 'LEAVE' ? 'leave' : 'permission'} (${row.fromDate})`,
    });
  }

  // ---- decide / cancel --------------------------------------------------------------

  async decide(actor: LeaveActor, id: string, dto: LeaveDecisionDto) {
    const row = await this.prisma.leaveRequest.findFirst({ where: { id, clientId: actor.clientId } });
    if (!row) throw new NotFoundException('Request not found');
    if (row.status !== 'PENDING') throw new BadRequestException('This request has already been decided');
    const staff = await this.staff(actor.clientId);
    const { scope } = await this.settings(actor.clientId);
    if (!this.canDecide(actor, row.userId, staff, scope)) throw this.decideRefusal(actor, row.userId, staff, scope);
    const note = dto.note?.trim() || null;
    if (!dto.approve && !note) throw new BadRequestException('Give a reason for rejecting');
    // The monthly cap is checked again: approvals made since may have used the month up.
    if (dto.approve) await this.assertWithinQuota(actor.clientId, row.userId, row, false, row.id);
    await this.prisma.leaveRequest.update({
      where: { id },
      data: { status: dto.approve ? 'APPROVED' : 'REJECTED', decidedById: actor.id, decidedAt: new Date(), decisionNote: note },
    });
    this.notify.fire(actor.clientId, dto.approve ? 'LEAVE_APPROVED' : 'LEAVE_REJECTED', row.id, {
      actorId: actor.id, actorName: this.nameOf(staff.get(actor.id)),
      approverIds: await this.deciders(actor.clientId, staff, row.userId),
      bellTitle: `Your ${row.kind === 'LEAVE' ? 'leave' : 'permission'} ${row.requestNumber} was ${dto.approve ? 'approved' : 'rejected'}`,
      othersTitle: `${this.nameOf(staff.get(row.userId))}'s ${row.kind === 'LEAVE' ? 'leave' : 'permission'} ${row.requestNumber} was ${dto.approve ? 'approved' : 'rejected'} by ${this.nameOf(staff.get(actor.id))}`,
      note,
    });
    return this.one(actor, id);
  }

  private decideRefusal(actor: LeaveActor, userId: string, staff: Map<string, Person>, scope: string) {
    return new ForbiddenException(
      actor.id === userId
        ? 'You cannot decide your own request'
        : staff.get(userId)?.isAdmin
          ? "Only an Admin can decide an Admin's request"
          : scope === 'IMMEDIATE'
            ? "Only the employee's reporting manager (or an Admin) can decide this"
            : 'Only a manager above the employee (or an Admin) can decide this',
    );
  }

  /**
   * The employee asks to cancel their own APPROVED leave / permission (client
   * request) — it stays approved until their reporting manager or an Admin decides.
   */
  async requestCancel(actor: LeaveActor, id: string, dto: LeaveCancelDto) {
    const row = await this.prisma.leaveRequest.findFirst({ where: { id, clientId: actor.clientId } });
    if (!row) throw new NotFoundException('Request not found');
    if (row.userId !== actor.id) throw new ForbiddenException('Only the employee can ask to cancel their own request');
    if (row.status !== 'APPROVED') throw new BadRequestException('Only an approved request needs a cancellation request');
    if (row.cancelRequestStatus === 'PENDING') throw new BadRequestException('A cancellation is already waiting for approval');
    const note = dto.note?.trim() || null;
    await this.prisma.leaveRequest.update({
      where: { id },
      data: {
        cancelRequestStatus: 'PENDING', cancelRequestNote: note, cancelRequestedAt: new Date(),
        cancelDecidedById: null, cancelDecidedAt: null, cancelDecisionNote: null,
      },
    });
    const staff = await this.staff(actor.clientId);
    const what = row.kind === 'LEAVE' ? 'leave' : 'permission';
    // The Email Configuration's LEAVE_CANCEL_REQUESTED: by default a bell to the reporting manager and the Admins.
    this.notify.fire(actor.clientId, 'LEAVE_CANCEL_REQUESTED', row.id, {
      actorId: actor.id, actorName: this.nameOf(staff.get(actor.id)),
      approverIds: await this.deciders(actor.clientId, staff, row.userId),
      bellTitle: `${this.nameOf(staff.get(row.userId))} asked to cancel ${what} ${row.requestNumber}`,
      note,
    });
    return this.one(actor, id);
  }

  /** The reporting manager (per the approval setting) or an Admin approves or rejects a cancellation request. */
  async decideCancel(actor: LeaveActor, id: string, dto: LeaveDecisionDto) {
    const row = await this.prisma.leaveRequest.findFirst({ where: { id, clientId: actor.clientId } });
    if (!row) throw new NotFoundException('Request not found');
    if (row.status !== 'APPROVED' || row.cancelRequestStatus !== 'PENDING') {
      throw new BadRequestException('There is no cancellation waiting on this request');
    }
    const staff = await this.staff(actor.clientId);
    const { scope } = await this.settings(actor.clientId);
    if (!this.canDecide(actor, row.userId, staff, scope)) throw this.decideRefusal(actor, row.userId, staff, scope);
    const note = dto.note?.trim() || null;
    if (!dto.approve && !note) throw new BadRequestException('Give a reason for rejecting the cancellation');
    const now = new Date();
    await this.prisma.leaveRequest.update({
      where: { id },
      data: {
        cancelRequestStatus: dto.approve ? 'APPROVED' : 'REJECTED', cancelDecidedById: actor.id, cancelDecidedAt: now, cancelDecisionNote: note,
        // Approved: the request is cancelled — it stops counting towards the month's permission hours.
        ...(dto.approve ? { status: 'CANCELLED' } : {}),
      },
    });
    const what = row.kind === 'LEAVE' ? 'leave' : 'permission';
    this.notify.fire(actor.clientId, dto.approve ? 'LEAVE_CANCEL_APPROVED' : 'LEAVE_CANCEL_REJECTED', row.id, {
      actorId: actor.id, actorName: this.nameOf(staff.get(actor.id)),
      approverIds: await this.deciders(actor.clientId, staff, row.userId),
      bellTitle: dto.approve
        ? `Your ${what} ${row.requestNumber} was cancelled as you asked`
        : `Your request to cancel ${what} ${row.requestNumber} was rejected`,
      othersTitle: `${this.nameOf(staff.get(actor.id))} ${dto.approve ? 'approved' : 'rejected'} the cancellation of ${this.nameOf(staff.get(row.userId))}'s ${what} ${row.requestNumber}`,
      note,
    });
    return this.one(actor, id);
  }

  async cancel(actor: LeaveActor, id: string, dto: LeaveCancelDto) {
    const row = await this.prisma.leaveRequest.findFirst({ where: { id, clientId: actor.clientId } });
    if (!row) throw new NotFoundException('Request not found');
    const own = row.userId === actor.id;
    if (!(isAdmin(actor) || (own && row.status === 'PENDING'))) {
      throw new ForbiddenException(own ? 'An approved request is cancelled by asking for it — use Request cancellation' : 'You cannot cancel this request');
    }
    if (!OPEN.includes(row.status)) throw new BadRequestException('This request is already closed');
    await this.prisma.leaveRequest.update({
      where: { id },
      data: {
        status: 'CANCELLED', decidedById: actor.id, decidedAt: new Date(), decisionNote: dto.note?.trim() || null,
        // An Admin cancelling it outright also settles a cancellation the employee had asked for.
        ...(row.cancelRequestStatus === 'PENDING' ? { cancelRequestStatus: 'APPROVED', cancelDecidedById: actor.id, cancelDecidedAt: new Date() } : {}),
      },
    });
    // The Email Configuration's LEAVE_CANCELLED event: by default a bell to the
    // approver (the employee withdrew it) and to the employee (an Admin cancelled it).
    const staff = await this.staff(actor.clientId);
    const what = row.kind === 'LEAVE' ? 'leave' : 'permission';
    this.notify.fire(actor.clientId, 'LEAVE_CANCELLED', row.id, {
      actorId: actor.id, actorName: this.nameOf(staff.get(actor.id)),
      approverIds: await this.deciders(actor.clientId, staff, row.userId),
      bellTitle: own
        ? `${this.nameOf(staff.get(row.userId))} cancelled ${what} ${row.requestNumber}`
        : `Your ${what} ${row.requestNumber} was cancelled`,
      othersTitle: own ? undefined : `${this.nameOf(staff.get(actor.id))} cancelled ${this.nameOf(staff.get(row.userId))}'s ${what} ${row.requestNumber}`,
      note: dto.note?.trim() || null,
    });
    return this.one(actor, id);
  }

  // ---- reads ------------------------------------------------------------------------

  /** LOP for these rows (leave/paid-leave.ts): every approved request of the payroll months they touch. */
  private lopFor(clientId: string, rows: { userId: string; fromDate: string; toDate: string }[]) {
    if (!rows.length) return Promise.resolve<LopResult>({ byRequest: new Map(), byDay: new Map() });
    const from = rows.reduce((m, r) => (r.fromDate < m ? r.fromDate : m), rows[0].fromDate);
    const to = rows.reduce((m, r) => (r.toDate > m ? r.toDate : m), rows[0].toDate);
    return loadLop(this.prisma, clientId, rows.map((r) => r.userId), from, to);
  }

  private view(
    actor: LeaveActor, r: Prisma.LeaveRequestGetPayload<object>, staff: Map<string, Person>, scope: string, lop: LopResult,
  ) {
    const emp = staff.get(r.userId);
    return {
      id: r.id, requestNumber: r.requestNumber, kind: r.kind, leaveType: r.leaveType,
      fromDate: r.fromDate, toDate: r.toDate, dayPart: r.dayPart, days: r.days,
      startTime: r.startTime, endTime: r.endTime, minutes: r.minutes, hours: hrs(r.minutes),
      reason: r.reason, status: r.status, decisionNote: r.decisionNote, decidedAt: r.decidedAt, createdAt: r.createdAt,
      // Past the payroll month's paid leave / permissions: LOP days of a leave, 1 for a permission (approved only).
      lop: r.status === 'APPROVED' ? lop.byRequest.get(r.id) ?? 0 : null,
      userId: r.userId, employeeName: this.nameOf(emp), employeeId: emp?.employeeId ?? null,
      managerName: this.nameOf(emp?.managerId ? staff.get(emp.managerId) : null),
      createdByName: this.nameOf(staff.get(r.createdById)),
      decidedByName: r.decidedById ? this.nameOf(staff.get(r.decidedById)) : null,
      // Who decides it: the manager line, else (and always for a Manager's or an Admin's own) an Admin.
      approverNote: this.approverIds(staff, r.userId, scope).map((i) => this.nameOf(staff.get(i))).join(', ') || 'An Admin',
      canDecide: r.status === 'PENDING' && this.canDecide(actor, r.userId, staff, scope),
      // While the employee's cancellation request waits, an Admin answers it (Approve / Reject cancellation)
      // rather than also being offered a plain Cancel beside it.
      canCancel: isAdmin(actor)
        ? OPEN.includes(r.status) && r.cancelRequestStatus !== 'PENDING'
        : r.userId === actor.id && r.status === 'PENDING',
      // Cancelling an approved request (client request): the employee asks; the approver decides.
      cancelRequestStatus: r.cancelRequestStatus, cancelRequestNote: r.cancelRequestNote, cancelRequestedAt: r.cancelRequestedAt,
      cancelDecidedByName: r.cancelDecidedById ? this.nameOf(staff.get(r.cancelDecidedById)) : null,
      cancelDecidedAt: r.cancelDecidedAt, cancelDecisionNote: r.cancelDecisionNote,
      canRequestCancel: r.userId === actor.id && !isAdmin(actor) && r.status === 'APPROVED' && r.cancelRequestStatus !== 'PENDING',
      canDecideCancel: r.status === 'APPROVED' && r.cancelRequestStatus === 'PENDING' && this.canDecide(actor, r.userId, staff, scope),
    };
  }

  async one(actor: LeaveActor, id: string) {
    const r = await this.prisma.leaveRequest.findFirst({ where: { id, clientId: actor.clientId } });
    if (!r) throw new NotFoundException('Request not found');
    const staff = await this.staff(actor.clientId);
    if (!this.canSee(actor, r.userId, staff)) throw new NotFoundException('Request not found');
    const { scope } = await this.settings(actor.clientId);
    const v = this.view(actor, r, staff, scope, await this.lopFor(actor.clientId, [r]));
    const approvers = this.approverIds(staff, r.userId, scope).map((i) => this.nameOf(staff.get(i)));
    return {
      ...v,
      approvalScope: scope,
      approvers,
      // Nobody above the employee able to decide means the Admins do.
      approverNote: approvers.length ? approvers.join(', ') : 'An Admin',
      // The permission hours of the request's month, this request included.
      balance: r.kind === 'PERMISSION' ? await this.monthBalance(actor.clientId, r.userId, r.fromDate.slice(0, 7)) : null,
    };
  }

  private where(actor: LeaveActor, f: LeaveFilters, staff: Map<string, Person>, scope: string): Prisma.LeaveRequestWhereInput {
    const and: Prisma.LeaveRequestWhereInput[] = [{ clientId: actor.clientId }];
    if (f.scope === 'approvals') {
      const ids = [...staff.keys()].filter((id) => this.canDecide(actor, id, staff, scope));
      // New requests, and approved ones whose cancellation is waiting.
      and.push({ userId: { in: ids }, OR: [{ status: 'PENDING' }, { status: 'APPROVED', cancelRequestStatus: 'PENDING' }] });
    } else if (f.scope === 'team') {
      if (!isAdmin(actor)) {
        const team = [...this.descendants(staff, actor.id)];
        if (!team.length) throw new ForbiddenException('You have no team to view');
        and.push({ userId: { in: team } });
      }
    } else if (f.scope === 'all') {
      if (!isAdmin(actor)) throw new ForbiddenException('Only an Admin sees every request');
    } else {
      and.push({ userId: actor.id });
    }
    if (f.userId) and.push({ userId: f.userId });
    if (f.status && (LEAVE_STATUSES as readonly string[]).includes(f.status)) and.push({ status: f.status });
    if (f.kind && (LEAVE_KINDS as readonly string[]).includes(f.kind)) and.push({ kind: f.kind });
    if (f.leaveType?.trim()) and.push({ leaveType: f.leaveType.trim() });
    // The date range matches any request that touches it.
    if (f.from && DAY_RE.test(f.from)) and.push({ toDate: { gte: f.from } });
    if (f.to && DAY_RE.test(f.to)) and.push({ fromDate: { lte: f.to } });
    const q = f.q?.trim();
    if (q) {
      const lower = q.toLowerCase();
      const hit = [...staff.values()]
        .filter((p) => [p.name, p.username, p.employeeId].some((x) => x?.toLowerCase().includes(lower)))
        .map((p) => p.id);
      and.push({
        OR: [
          { requestNumber: { contains: q, mode: 'insensitive' } },
          { reason: { contains: q, mode: 'insensitive' } },
          { userId: { in: hit } },
        ],
      });
    }
    return { AND: and };
  }

  async list(actor: LeaveActor, f: LeaveFilters) {
    const staff = await this.staff(actor.clientId);
    const { scope } = await this.settings(actor.clientId);
    const where = this.where(actor, f, staff, scope);
    const pageSize = Math.min(100, Math.max(5, Number(f.pageSize) || 25));
    const total = await this.prisma.leaveRequest.count({ where });
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(pages, Math.max(1, Number(f.page) || 1));
    const rows = await this.prisma.leaveRequest.findMany({
      where, orderBy: [{ fromDate: 'desc' }, { createdAt: 'desc' }], skip: (page - 1) * pageSize, take: pageSize,
    });
    const lop = await this.lopFor(actor.clientId, rows);
    return { items: rows.map((r) => this.view(actor, r, staff, scope, lop)), total, page, pageSize, pages };
  }

  /** What the list's header needs: what waits on me, and how big my team is. */
  async summary(actor: LeaveActor) {
    const staff = await this.staff(actor.clientId);
    const { scope, limitMinutes } = await this.settings(actor.clientId);
    const ids = [...staff.keys()].filter((id) => this.canDecide(actor, id, staff, scope));
    const awaitingMe = ids.length
      ? await this.prisma.leaveRequest.count({
          where: { clientId: actor.clientId, userId: { in: ids }, OR: [{ status: 'PENDING' }, { status: 'APPROVED', cancelRequestStatus: 'PENDING' }] },
        })
      : 0;
    return {
      awaitingMe,
      teamSize: isAdmin(actor) ? Math.max(0, staff.size - 1) : this.descendants(staff, actor.id).size,
      isAdmin: isAdmin(actor),
      approvalScope: scope,
      permissionLimitHours: limitMinutes == null ? null : hrs(limitMinutes),
    };
  }

  /** Employee filter / picker: self and everyone beneath for a manager; every employee for an Admin. */
  async people(actor: LeaveActor) {
    const staff = await this.staff(actor.clientId);
    const ids = isAdmin(actor) ? [...staff.keys()] : [actor.id, ...this.descendants(staff, actor.id)];
    return ids
      .map((id) => staff.get(id)!)
      .filter(Boolean)
      .map((p) => ({ id: p.id, name: this.nameOf(p), employeeId: p.employeeId, isActive: p.isActive }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  // ---- export / import --------------------------------------------------------------

  async exportRows(actor: LeaveActor, f: LeaveFilters) {
    const staff = await this.staff(actor.clientId);
    const { scope, org } = await this.settings(actor.clientId);
    const rows = await this.prisma.leaveRequest.findMany({
      // Every filtered row — no cap, so the file always matches the screen's filter.
      where: this.where(actor, f, staff, scope), orderBy: [{ fromDate: 'desc' }, { createdAt: 'desc' }],
    });
    const lop = await this.lopFor(actor.clientId, rows);
    const data: LeaveSheetRow[] = rows.map((r) => ({
      ...r,
      lop: r.status === 'APPROVED' ? lop.byRequest.get(r.id) ?? 0 : null,
      employeeId: staff.get(r.userId)?.employeeId,
      employeeName: this.nameOf(staff.get(r.userId)),
      decidedByName: r.decidedById ? this.nameOf(staff.get(r.decidedById)) : null,
    }));
    return exportSheet<LeaveSheetRow>('Leave and permission', LEAVE_COLUMNS, data, org?.dateFormat);
  }

  importTemplate() {
    return importTemplate<LeaveSheetRow>('Leave and permission', LEAVE_COLUMNS, [
      'One row per leave or permission. Rows are always added — nothing is updated.',
      'Past dates are accepted, so earlier records can be entered. A blank Status means Approved.',
      'Overlapping requests are refused with their reason; a permission over the monthly limit is saved with a note.',
    ]);
  }

  /** Admin only. Add-only; each row goes through the form's own checks. */
  async importSheet(actor: LeaveActor, file?: Express.Multer.File): Promise<ImportResult> {
    if (!isAdmin(actor)) throw new ForbiddenException('Only an Admin imports leave and permission records');
    const records = readSheet(file);
    const result: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [] };
    const match = await staffMatcher(this.prisma, actor.clientId);
    const staff = await this.staff(actor.clientId);
    const col = (h: string) => LEAVE_COLUMNS.find((c) => c.header === h)!;
    const [EMP, TYPE, LTYPE, FROM, TO, PART, START, END, REASON, STATUS, NOTE] = [
      'Employee ID', 'Type', 'Leave type', 'From date', 'To date', 'Day part', 'Start time', 'End time', 'Reason', 'Status', 'Decision note',
    ].map(col);

    for (const [i, record] of records.entries()) {
      const line = i + 2; // the header is row 1
      try {
        if (!Object.values(record).some((v) => asText(v))) continue;
        const read = rowReader(record);
        const who = asText(read(EMP));
        if (!who) throw new BadRequestException('Employee ID is required');
        const found = match(who);
        if (!found.id) {
          throw new BadRequestException(
            found.problem === 'that user is inactive' ? `Employee "${who}" is inactive` : `Employee "${who}": ${found.problem}`,
          );
        }
        const kind = asEnum(read(TYPE), LEAVE_KINDS, KIND_LABELS, 'Type');
        if (!kind) throw new BadRequestException('Type is required (Leave or Permission)');
        const fromDate = asDate(read(FROM), 'From date');
        if (!fromDate) throw new BadRequestException('From date is required');
        const reason = asText(read(REASON));
        if (!reason) throw new BadRequestException('Reason is required');

        const leaveType = await this.resolveLeaveType(actor.clientId, kind, asText(read(LTYPE)));

        const s = this.shape({
          kind, fromDate, leaveType,
          toDate: asDate(read(TO), 'To date') ?? undefined,
          dayPart: asEnum(read(PART), DAY_PARTS, DAY_PART_LABELS, 'Day part') ?? undefined,
          startTime: asClock(read(START), 'Start time'),
          endTime: asClock(read(END), 'End time'),
        });
        const status = asEnum(read(STATUS), ['PENDING', 'APPROVED', 'REJECTED'], STATUS_LABELS, 'Status') ?? 'APPROVED';
        if (status !== 'REJECTED') await this.assertNoOverlap(actor.clientId, found.id, s);
        // A history load is not blocked by the monthly cap, but says when it is over it. A pending
        // row counts waiting hours too, as the form does; its approval checks the cap again.
        if (status !== 'REJECTED') {
          try {
            await this.assertWithinQuota(actor.clientId, found.id, s, status === 'PENDING');
          } catch (e) {
            (result.notes ??= []).push({ row: line, message: `Saved, but over the monthly permission limit — ${errorText(e)}` });
          }
        }
        const created = await this.insert(actor.clientId, s, {
          userId: found.id, createdById: actor.id, reason, status,
          decidedById: status === 'PENDING' ? null : actor.id, decisionNote: asText(read(NOTE)) || null,
        });
        // A pending row is a live request: it lands in its approver's Awaiting my approval, and they are told.
        const person = staff.get(found.id);
        if (status === 'PENDING' && person) await this.announce(actor, created, person, staff);
        result.created++;
      } catch (e) {
        result.errors.push({ row: line, message: errorText(e) });
      }
    }
    return result;
  }
}

/** A time cell as "HH:mm": text as typed, or an Excel time (a day fraction or a Date). */
function asClock(v: unknown, label: string): string | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (v instanceof Date) return `${pad(v.getHours())}:${pad(v.getMinutes())}`;
  if (typeof v === 'number' && v >= 0 && v < 1) {
    const total = Math.round(v * 1440);
    return `${pad(Math.floor(total / 60) % 24)}:${pad(total % 60)}`;
  }
  const m = String(v).trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new BadRequestException(`${label}: "${String(v)}" is not a time (HH:mm)`);
  return `${pad(Number(m[1]))}:${m[2]}`;
}
