import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { unlink } from 'fs/promises';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { exportSheet } from '../lib/spreadsheet';
import { ATTENDANCE_COLUMNS, type AttendanceSheetRow } from './attendance-sheet';
import type { CheckInDto, CheckOutDto, MissedCheckOutDto, MissedDecisionDto } from './dto/attendance.dto';

export type AttendanceActor = { id: string; clientId: string; roles: string[] };
export type AttendanceFilters = { scope?: string; from?: string; to?: string; userId?: string; locationType?: string; durationBand?: string };

/**
 * Hours worked in a day, in four colour bands (client request): under 2h red,
 * 2–4h yellow, 4–6h light green, 6h and over green. Mirrored in the screen's
 * `attendanceMeta.ts`. The band reaches the employee on their own days even
 * though the duration itself does not.
 */
const DURATION_BANDS = [
  { key: 'RED', min: 0, max: 120 },
  { key: 'YELLOW', min: 120, max: 240 },
  { key: 'LIGHT_GREEN', min: 240, max: 360 },
  { key: 'GREEN', min: 360, max: null },
] as const;
export const durationBand = (minutes: number | null) =>
  minutes == null ? null : DURATION_BANDS.find((b) => minutes >= b.min && (b.max == null || minutes < b.max))?.key ?? null;

const isAdmin = (a: AttendanceActor) => a.roles.includes('Admin');
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** How long after check-in a missed check-out's "left at" may be. */
const MAX_DAY_MS = 24 * 60 * 60 * 1000;

/** The served path of a photo stored under `uploads/attendance`. */
export const photoPath = (filename: string) => `/uploads/attendance/${filename}`;

/**
 * Attendance / Field Visit (client request): one check-in and one check-out a
 * day per internal staff member, each with a live photo and the GPS position.
 * Location is captured, never checked against an office; a customer visit only
 * names the customer — it is not linked to Client Visits (client decision).
 *
 * A day left open past its date is "Not checked out": the attendance stands,
 * and the employee later gives a reason and the time they left, which an Admin
 * approves (that time becomes the check-out) or rejects (the day keeps no
 * duration). The duration is the Admins' and the employee's manager's to read —
 * never the employee's own (client request).
 */
@Injectable()
export class AttendanceService {
  private readonly logger = new Logger(AttendanceService.name);

  constructor(private prisma: PrismaService, private notifications: NotificationsService) {}

  // ---- helpers --------------------------------------------------------------------

  private async timeZone(clientId: string) {
    const c = await this.prisma.client.findUnique({ where: { id: clientId }, select: { timeZone: true } });
    return c?.timeZone || 'Asia/Kolkata';
  }

  /** Today's date in the organization's time zone, "YYYY-MM-DD" (the server runs on UTC). */
  private dayIn(timeZone: string, at = new Date()) {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
    } catch {
      return at.toISOString().slice(0, 10);
    }
  }

  private coords(lat: string, lng: string, accuracy?: string) {
    const latitude = Number(lat);
    const longitude = Number(lng);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)
      || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || (latitude === 0 && longitude === 0)) {
      throw new BadRequestException('Your location could not be read — allow location access and try again');
    }
    const acc = accuracy !== undefined && accuracy !== '' ? Number(accuracy) : null;
    return { latitude, longitude, accuracy: acc !== null && Number.isFinite(acc) ? acc : null };
  }

  /** A refused check-in/out must not leave its photo behind. */
  private async discard(file?: Express.Multer.File) {
    if (file?.path) await unlink(file.path).catch(() => undefined);
  }

  private async staffMember(actor: AttendanceActor) {
    const user = await this.prisma.user.findFirst({
      where: { id: actor.id, clientId: actor.clientId, customerCompanyId: null, isActive: true },
      select: { id: true, name: true, username: true, employeeId: true },
    });
    if (!user) throw new ForbiddenException('Attendance is for internal staff only');
    return user;
  }

  private async reporteeIds(actor: AttendanceActor) {
    const rows = await this.prisma.user.findMany({
      where: { clientId: actor.clientId, managerId: actor.id }, select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** Where a day stands, as one label the screens and the export share. */
  private status(r: { attendanceDate: string; checkOutAt: Date | null; missedStatus: string | null }, today: string) {
    if (r.missedStatus === 'APPROVED') return 'Checked out (approved)';
    if (r.checkOutAt) return 'Checked out';
    if (r.attendanceDate >= today) return 'Checked in';
    if (r.missedStatus === 'PENDING') return 'Not checked out — awaiting approval';
    if (r.missedStatus === 'REJECTED') return 'Not checked out — rejected';
    return 'Not checked out';
  }

  /** A row as the screens read it; the duration is withheld from the employee's own rows. */
  private view<T extends { userId: string; durationMinutes: number | null; attendanceDate: string; checkOutAt: Date | null; missedStatus: string | null }>(
    r: T, actor: AttendanceActor, today: string,
    people?: Map<string, { name: string | null; username: string; employeeId: string | null }>,
  ) {
    const own = r.userId === actor.id && !isAdmin(actor);
    const p = people?.get(r.userId);
    return {
      ...r,
      durationMinutes: own ? null : r.durationMinutes,
      durationBand: durationBand(r.durationMinutes),
      status: this.status(r, today),
      ...(people ? { employeeName: p ? p.name?.trim() || p.username : null, employeeId: p?.employeeId ?? null } : {}),
    };
  }

  // ---- the employee's own day -------------------------------------------------------

  /** Today's card: who they are, today's record, and past days they never checked out of. */
  async me(actor: AttendanceActor) {
    const user = await this.staffMember(actor);
    const today = this.dayIn(await this.timeZone(actor.clientId));
    const [record, open] = await Promise.all([
      this.prisma.attendance.findUnique({ where: { userId_attendanceDate: { userId: actor.id, attendanceDate: today } } }),
      this.prisma.attendance.findMany({
        where: {
          clientId: actor.clientId, userId: actor.id, checkOutAt: null, attendanceDate: { lt: today },
          OR: [{ missedStatus: null }, { missedStatus: 'PENDING' }],
        },
        orderBy: { attendanceDate: 'desc' },
      }),
    ]);
    const missed = open;
    return {
      employee: { id: user.id, name: user.name?.trim() || user.username, employeeId: user.employeeId },
      today,
      record: record ? this.view(record, actor, today) : null,
      missed: missed.map((r) => this.view(r, actor, today)),
    };
  }

  async checkIn(actor: AttendanceActor, dto: CheckInDto, file?: Express.Multer.File) {
    try {
      if (!file) throw new BadRequestException('Take your photo to check in');
      await this.staffMember(actor);
      const { latitude, longitude, accuracy } = this.coords(dto.latitude, dto.longitude, dto.accuracy);
      let customerCompanyId: string | null = null;
      let customerName: string | null = null;
      if (dto.locationType === 'CUSTOMER_VISIT') {
        if (!dto.customerCompanyId) throw new BadRequestException('Choose the customer you are visiting');
        const company = await this.prisma.customerCompany.findFirst({
          where: { id: dto.customerCompanyId, clientId: actor.clientId }, select: { id: true, name: true },
        });
        if (!company) throw new BadRequestException('Choose one of your organization\'s customers');
        customerCompanyId = company.id;
        customerName = company.name;
      }
      const today = this.dayIn(await this.timeZone(actor.clientId));
      try {
        const created = await this.prisma.attendance.create({
          data: {
            clientId: actor.clientId, userId: actor.id, attendanceDate: today,
            locationType: dto.locationType, customerCompanyId, customerName,
            checkInAt: new Date(), checkInPhoto: photoPath(file.filename),
            checkInLat: latitude, checkInLng: longitude, checkInAccuracy: accuracy,
          },
        });
        return this.view(created, actor, today);
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
          throw new BadRequestException('You have already checked in today');
        }
        throw e;
      }
    } catch (e) {
      await this.discard(file);
      throw e;
    }
  }

  async checkOut(actor: AttendanceActor, dto: CheckOutDto, file?: Express.Multer.File) {
    try {
      if (!file) throw new BadRequestException('Take your photo to check out');
      await this.staffMember(actor);
      const { latitude, longitude, accuracy } = this.coords(dto.latitude, dto.longitude, dto.accuracy);
      const today = this.dayIn(await this.timeZone(actor.clientId));
      const record = await this.prisma.attendance.findUnique({
        where: { userId_attendanceDate: { userId: actor.id, attendanceDate: today } },
      });
      if (!record) throw new BadRequestException('You have not checked in today');
      if (record.checkOutAt) throw new BadRequestException('You have already checked out today');
      const now = new Date();
      // Guarded on checkOutAt so a double tap cannot check out twice.
      const done = await this.prisma.attendance.updateMany({
        where: { id: record.id, checkOutAt: null },
        data: {
          checkOutAt: now, checkOutPhoto: photoPath(file.filename),
          checkOutLat: latitude, checkOutLng: longitude, checkOutAccuracy: accuracy,
          durationMinutes: Math.max(0, Math.round((now.getTime() - record.checkInAt.getTime()) / 60000)),
        },
      });
      if (!done.count) throw new BadRequestException('You have already checked out today');
      const updated = await this.prisma.attendance.findUniqueOrThrow({ where: { id: record.id } });
      return this.view(updated, actor, today);
    } catch (e) {
      await this.discard(file);
      throw e;
    }
  }

  /** The employee explains a day they did not check out of, and when they left. */
  async submitMissed(actor: AttendanceActor, id: string, dto: MissedCheckOutDto) {
    const user = await this.staffMember(actor);
    const record = await this.prisma.attendance.findFirst({ where: { id, clientId: actor.clientId, userId: actor.id } });
    if (!record) throw new NotFoundException('Attendance not found');
    const today = this.dayIn(await this.timeZone(actor.clientId));
    if (record.checkOutAt) throw new BadRequestException('You checked out of this day');
    if (record.attendanceDate >= today) throw new BadRequestException('Check out of today instead');
    if (record.missedStatus) throw new BadRequestException('You have already given the reason for this day');
    const reason = dto.reason.trim();
    if (!reason) throw new BadRequestException('Give the reason you did not check out');
    const leftAt = new Date(dto.leftAt);
    if (Number.isNaN(leftAt.getTime())) throw new BadRequestException('Enter the time you left');
    if (leftAt <= record.checkInAt) throw new BadRequestException('The time you left must be after your check-in');
    if (leftAt.getTime() - record.checkInAt.getTime() > MAX_DAY_MS) throw new BadRequestException('The time you left must be within a day of your check-in');
    if (leftAt > new Date()) throw new BadRequestException('The time you left cannot be in the future');
    const updated = await this.prisma.attendance.update({
      where: { id },
      data: { missedReason: reason, missedLeftAt: leftAt, missedSubmittedAt: new Date(), missedStatus: 'PENDING' },
    });
    // The Admins decide; a bell, as the rest of the app tells them of things to approve.
    const admins = await this.prisma.user.findMany({
      where: { clientId: actor.clientId, customerCompanyId: null, isActive: true, userRoles: { some: { role: { name: 'Admin' } } } },
      select: { id: true },
    });
    const name = user.name?.trim() || user.username;
    await this.notifications.notifyMany(admins.map((a) => a.id).filter((x) => x !== actor.id), {
      clientId: actor.clientId, type: 'ATTENDANCE_MISSED_CHECKOUT',
      title: `${name} did not check out on ${record.attendanceDate}`,
      body: reason, link: '/attendance?tab=missed',
    }).catch((e) => this.logger.warn(`Missed check-out bell failed: ${e}`));
    return this.view(updated, actor, today);
  }

  // ---- the Admin's approvals --------------------------------------------------------

  async missedList(actor: AttendanceActor) {
    if (!isAdmin(actor)) throw new ForbiddenException('Only an Admin approves missed check-outs');
    const rows = await this.prisma.attendance.findMany({
      where: { clientId: actor.clientId, missedStatus: 'PENDING' }, orderBy: { attendanceDate: 'asc' },
    });
    const today = this.dayIn(await this.timeZone(actor.clientId));
    const people = await this.people(actor.clientId, rows.map((r) => r.userId));
    return rows.map((r) => this.view(r, actor, today, people));
  }

  /** Approving makes the time they left the check-out; rejecting leaves the day without a duration. */
  async decideMissed(actor: AttendanceActor, id: string, dto: MissedDecisionDto) {
    if (!isAdmin(actor)) throw new ForbiddenException('Only an Admin approves missed check-outs');
    const record = await this.prisma.attendance.findFirst({ where: { id, clientId: actor.clientId } });
    if (!record) throw new NotFoundException('Attendance not found');
    if (record.missedStatus !== 'PENDING' || !record.missedLeftAt) throw new BadRequestException('This day is not awaiting approval');
    const note = dto.note?.trim() || null;
    const data: Prisma.AttendanceUpdateInput = dto.approve
      ? {
          missedStatus: 'APPROVED', checkOutAt: record.missedLeftAt,
          durationMinutes: Math.max(0, Math.round((record.missedLeftAt.getTime() - record.checkInAt.getTime()) / 60000)),
        }
      : { missedStatus: 'REJECTED' };
    const updated = await this.prisma.attendance.update({
      where: { id },
      data: { ...data, missedDecidedById: actor.id, missedDecidedAt: new Date(), missedDecisionNote: note },
    });
    await this.notifications.notify({
      clientId: actor.clientId, userId: record.userId, type: 'ATTENDANCE_MISSED_DECIDED',
      title: `Your missed check-out on ${record.attendanceDate} was ${dto.approve ? 'approved' : 'rejected'}`,
      body: note ?? undefined, link: '/attendance',
    }).catch((e) => this.logger.warn(`Missed check-out decision bell failed: ${e}`));
    const today = this.dayIn(await this.timeZone(actor.clientId));
    return this.view(updated, actor, today, await this.people(actor.clientId, [record.userId]));
  }

  // ---- lists ------------------------------------------------------------------------

  private async people(clientId: string, ids: string[]) {
    const unique = [...new Set(ids)];
    const users = unique.length
      ? await this.prisma.user.findMany({ where: { clientId, id: { in: unique } }, select: { id: true, name: true, username: true, employeeId: true } })
      : [];
    return new Map(users.map((u) => [u.id, u]));
  }

  /**
   * `mine`: the employee's own days. `team`: an Admin's everyone, a Manager's
   * reportees (Employee Master) — anyone else is refused.
   */
  private async listWhere(actor: AttendanceActor, f: AttendanceFilters): Promise<Prisma.AttendanceWhereInput> {
    const where: Prisma.AttendanceWhereInput = { clientId: actor.clientId };
    if (f.scope === 'team') {
      if (!isAdmin(actor)) {
        const reportees = await this.reporteeIds(actor);
        if (!reportees.length) throw new ForbiddenException('You have no team to view');
        where.userId = f.userId ? (reportees.includes(f.userId) ? f.userId : '__none__') : { in: reportees };
      } else if (f.userId) {
        where.userId = f.userId;
      }
    } else {
      where.userId = actor.id;
    }
    if (f.from && DAY.test(f.from)) where.attendanceDate = { ...(where.attendanceDate as object), gte: f.from };
    if (f.to && DAY.test(f.to)) where.attendanceDate = { ...(where.attendanceDate as object), lte: f.to };
    if (f.locationType === 'OFFICE' || f.locationType === 'CUSTOMER_VISIT') where.locationType = f.locationType;
    // The duration filter is the Admins' alone (client request).
    const band = isAdmin(actor) ? DURATION_BANDS.find((b) => b.key === f.durationBand) : undefined;
    if (band) where.durationMinutes = { gte: band.min, ...(band.max != null ? { lt: band.max } : {}) };
    return where;
  }

  async list(actor: AttendanceActor, f: AttendanceFilters) {
    const rows = await this.prisma.attendance.findMany({
      where: await this.listWhere(actor, f),
      orderBy: [{ attendanceDate: 'desc' }, { checkInAt: 'desc' }],
      take: 2000,
    });
    const today = this.dayIn(await this.timeZone(actor.clientId));
    const people = await this.people(actor.clientId, rows.map((r) => r.userId));
    return rows.map((r) => this.view(r, actor, today, people));
  }

  /** Who the Team view's employee filter offers: everyone for an Admin, the reportees for a Manager. */
  async teamMembers(actor: AttendanceActor) {
    const where: Prisma.UserWhereInput = isAdmin(actor)
      ? { clientId: actor.clientId, customerCompanyId: null }
      : { clientId: actor.clientId, managerId: actor.id };
    const users = await this.prisma.user.findMany({
      where, select: { id: true, name: true, username: true, employeeId: true, isActive: true },
    });
    return users
      .map((u) => ({ id: u.id, name: u.name?.trim() || u.username, employeeId: u.employeeId, isActive: u.isActive }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Customers to pick on a customer-visit check-in: the organization's active clients. */
  async customers(actor: AttendanceActor) {
    return this.prisma.customerCompany.findMany({
      where: { clientId: actor.clientId, status: 'ACTIVE' },
      select: { id: true, name: true }, orderBy: { name: 'asc' },
    });
  }

  /** The Team view as a spreadsheet — Admins and Managers only, like the view itself. */
  async exportTeam(actor: AttendanceActor, f: AttendanceFilters) {
    const rows = await this.list(actor, { ...f, scope: 'team' });
    const org = await this.prisma.client.findUnique({
      where: { id: actor.clientId }, select: { dateFormat: true, timeFormat: true, timeZone: true },
    });
    return exportSheet<AttendanceSheetRow>('Attendance', ATTENDANCE_COLUMNS(org), rows, org?.dateFormat);
  }
}

/** Where photos are written; created in main.ts at boot. */
export const ATTENDANCE_UPLOADS = join(process.cwd(), 'uploads/attendance');
