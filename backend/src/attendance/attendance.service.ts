import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { unlink } from 'fs/promises';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { formatTenantStamp } from '../tickets/ticket-email';
import { NotificationsService } from '../notifications/notifications.service';
import { exportSheet } from '../lib/spreadsheet';
import { ATTENDANCE_COLUMNS, type AttendanceSheetRow } from './attendance-sheet';
import type { CheckInDto, CheckOutDto, ExceptionDecisionDto, FaceDecisionDto, MissedCheckOutDto, MissedDecisionDto } from './dto/attendance.dto';
import { LOCATION_TYPES } from './dto/attendance.dto';
import { distanceMeters, distanceText, nearest } from '../lib/geo';
import { isMarketingDepartment, syncMarketingDay, TRIP_SOURCE } from './marketing';
import { FACE_KIND_LABEL, FaceCheckService, type FaceKind } from './face-check.service';
import { DAY_STATUSES, dayStatus, type LeaveOnDay } from './attendance-rules';
import { loadLop } from '../leave/paid-leave';

export type AttendanceActor = { id: string; clientId: string; roles: string[] };
export type AttendanceFilters = { scope?: string; from?: string; to?: string; userId?: string; locationType?: string; durationBand?: string; dayStatus?: string };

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
type ViewRow = {
  userId: string; durationMinutes: number | null; attendanceDate: string; checkInAt: Date; checkOutAt: Date | null;
  missedStatus: string | null; exceptionStatus?: string | null;
};
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** How long after check-in a missed check-out's "left at" may be. */
const MAX_DAY_MS = 24 * 60 * 60 * 1000;

/** The served path of a photo stored under `uploads/attendance`. */
export const photoPath = (filename: string) => `/uploads/attendance/${filename}`;

/**
 * Attendance / Field Visit (client request): one check-in and one check-out a
 * day per internal staff member, each with a live photo and the GPS position.
 * Location is captured, never checked against an office, and Marketing is
 * recorded only. A customer visit is checked (client request): check-in must be
 * within the radius of one of the client's locations — outside them the
 * employee may ask for an exception, which an Admin approves or rejects — and
 * check-out must be at a client's location: any branch of that client, or any
 * other client's (client request), unless the day already went by exception.
 * It is not linked to Client Visits (client decision).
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

  constructor(private prisma: PrismaService, private notifications: NotificationsService, private faceCheck: FaceCheckService) {}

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
      select: { id: true, name: true, username: true, employeeId: true, department: true, photoUrl: true },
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
  private status(r: { attendanceDate: string; checkOutAt: Date | null; missedStatus: string | null; exceptionStatus?: string | null }, today: string) {
    if (r.exceptionStatus === 'REJECTED') return 'Check-in rejected — outside the customer location';
    if (r.exceptionStatus === 'PENDING') return 'Check-in outside the customer location — awaiting approval';
    if (r.missedStatus === 'APPROVED') return 'Checked out (approved)';
    if (r.checkOutAt) return 'Checked out';
    if (r.attendanceDate >= today) return 'Checked in';
    if (r.missedStatus === 'PENDING') return 'Not checked out — awaiting approval';
    if (r.missedStatus === 'REJECTED') return 'Not checked out — rejected';
    return 'Not checked out';
  }

  /**
   * Approved leave on the rows' dates, keyed "userId|YYYY-MM-DD" — what HR's day
   * status reads (a full day, or which half).
   */
  private async leavesOn(clientId: string, rows: { userId: string; attendanceDate: string }[]) {
    const map = new Map<string, LeaveOnDay>();
    if (!rows.length) return map;
    const dates = rows.map((r) => r.attendanceDate).sort();
    const leaves = await this.prisma.leaveRequest.findMany({
      where: {
        clientId, kind: 'LEAVE', status: 'APPROVED', userId: { in: [...new Set(rows.map((r) => r.userId))] },
        fromDate: { lte: dates[dates.length - 1] }, toDate: { gte: dates[0] },
      },
      select: { userId: true, fromDate: true, toDate: true, dayPart: true },
    });
    for (const r of rows) {
      const on = leaves.filter((l) => l.userId === r.userId && l.fromDate <= r.attendanceDate && l.toDate >= r.attendanceDate);
      if (!on.length) continue;
      // A full day wins; two different halves of one date are the whole day.
      const parts = new Set(on.map((l) => l.dayPart));
      const part: LeaveOnDay = parts.has('FULL') || (parts.has('FIRST_HALF') && parts.has('SECOND_HALF'))
        ? 'FULL'
        : parts.has('FIRST_HALF') ? 'FIRST_HALF' : 'SECOND_HALF';
      map.set(`${r.userId}|${r.attendanceDate}`, part);
    }
    return map;
  }

  /** Rows as the screens read them, with HR's day status (leave looked up once for all). */
  private async views<T extends ViewRow>(
    rows: T[], actor: AttendanceActor, today: string,
    people?: Map<string, { name: string | null; username: string; employeeId: string | null }>,
  ) {
    const dates = rows.map((r) => r.attendanceDate).sort();
    const [leaves, timeZone, lop] = await Promise.all([
      this.leavesOn(actor.clientId, rows),
      this.timeZone(actor.clientId),
      // Leave past the payroll month's paid leave reads LOP (leave/paid-leave.ts).
      rows.length ? loadLop(this.prisma, actor.clientId, rows.map((r) => r.userId), dates[0], dates[dates.length - 1]) : null,
    ]);
    return rows.map((r) => this.view(r, actor, today, { leaves, timeZone, lopDays: lop?.byDay }, people));
  }

  private async viewOne<T extends ViewRow>(
    r: T, actor: AttendanceActor, today: string,
    people?: Map<string, { name: string | null; username: string; employeeId: string | null }>,
  ) {
    return (await this.views([r], actor, today, people))[0];
  }

  /** A row as the screens read it; the duration is withheld from the employee's own rows. */
  private view<T extends ViewRow>(
    r: T, actor: AttendanceActor, today: string,
    ctx: { leaves: Map<string, LeaveOnDay>; timeZone: string; lopDays?: Map<string, number> },
    people?: Map<string, { name: string | null; username: string; employeeId: string | null }>,
  ) {
    const own = r.userId === actor.id && !isAdmin(actor);
    const p = people?.get(r.userId);
    return {
      ...r,
      durationMinutes: own ? null : r.durationMinutes,
      durationBand: durationBand(r.durationMinutes),
      status: this.status(r, today),
      // HR's rules (5 hours to be present, half-day leave) — shown to the employee too.
      dayStatus: dayStatus(
        r, today, ctx.leaves.get(`${r.userId}|${r.attendanceDate}`), ctx.timeZone, ctx.lopDays?.get(`${r.userId}|${r.attendanceDate}`),
      ),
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
          AND: [
            { OR: [{ missedStatus: null }, { missedStatus: 'PENDING' }] },
            // A rejected check-in is no attendance, so there is nothing to check out of.
            { OR: [{ exceptionStatus: null }, { exceptionStatus: { not: 'REJECTED' } }] },
          ],
        },
        orderBy: { attendanceDate: 'desc' },
      }),
    ]);
    const missed = open;
    return {
      employee: { id: user.id, name: user.name?.trim() || user.username, employeeId: user.employeeId, photoUrl: user.photoUrl },
      // Marketing staff's attendance comes from their trips — the screen shows that instead of check-in.
      fromTrips: isMarketingDepartment(user.department),
      today,
      record: record ? await this.viewOne(record, actor, today) : null,
      missed: await this.views(missed, actor, today),
      // A check-in / check-out sent for Admin approval after the face check failed (client request).
      faceRequests: await this.faceCheck.pendingFor(actor.id, today),
    };
  }

  /**
   * The face check ahead of a punch (client request): the photo is checked the
   * moment it is taken, and the screen opens Check in / Check out / Start trip
   * only once it matched. A pass is kept (with its photo) for the punch to use;
   * a fail is refused with the hint, as before. Told first when there is nothing
   * to verify for (already checked in, not checked in, not the first trip…).
   */
  async faceVerify(actor: AttendanceActor, kind: FaceKind, file?: Express.Multer.File) {
    try {
      if (!file) throw new BadRequestException('Take your photo');
      const user = await this.staffMember(actor);
      const today = this.dayIn(await this.timeZone(actor.clientId));
      const record = await this.prisma.attendance.findUnique({ where: { userId_attendanceDate: { userId: actor.id, attendanceDate: today } } });
      if (kind === 'CHECK_IN') {
        if (isMarketingDepartment(user.department)) throw new BadRequestException('Your attendance comes from your trips — start a trip on Travel & Client Visits.');
        if (record && record.exceptionStatus !== 'REJECTED') throw new BadRequestException('You have already checked in today');
      } else if (kind === 'CHECK_OUT') {
        if (!record || record.exceptionStatus === 'REJECTED') throw new BadRequestException('You have not checked in today');
        if (record.checkOutAt) throw new BadRequestException('You have already checked out today');
        if (record.source === TRIP_SOURCE) throw new BadRequestException('Your check-out comes from your trips — end your trip on Travel & Client Visits.');
      } else {
        if (!isMarketingDepartment(user.department)) throw new BadRequestException('Only Marketing staff verify their face on a trip');
        const trips = await this.prisma.travelTrip.count({ where: { clientId: actor.clientId, userId: actor.id, travelDate: today } });
        if (trips) throw new BadRequestException('Only your first trip of the day needs your photo');
      }
      const passed = await this.faceCheck.verify(actor, kind, today, file, photoPath(file.filename));
      return { roundId: passed.roundId, startedAt: passed.startedAt, distance: passed.distance };
    } catch (e) {
      await this.discard(file);
      throw e;
    }
  }

  /**
   * The face a punch rides on: the round verified ahead of it (the normal way),
   * else — from an app that does not verify first — the photo checked now.
   */
  private async punchFace(actor: AttendanceActor, kind: FaceKind, today: string, roundId: string | undefined, file?: Express.Multer.File) {
    if (roundId) {
      const round = await this.faceCheck.passedRound(actor, kind, today, roundId);
      await this.discard(file);
      return { roundId: round.id, startedAt: round.startedAt, distance: round.lastDistance, photo: round.photo };
    }
    const passed = await this.faceCheck.verify(actor, kind, today, file!);
    return { ...passed, photo: photoPath(file!.filename) };
  }

  async checkIn(actor: AttendanceActor, dto: CheckInDto, file?: Express.Multer.File) {
    try {
      if (!file && !dto.faceRoundId) throw new BadRequestException('Take your photo to check in');
      const user = await this.staffMember(actor);
      if (isMarketingDepartment(user.department)) {
        throw new BadRequestException('Your attendance comes from your trips — start a trip on Travel & Client Visits.');
      }
      const { latitude, longitude, accuracy } = this.coords(dto.latitude, dto.longitude, dto.accuracy);
      let customerCompanyId: string | null = null;
      let customerName: string | null = null;
      let check: Awaited<ReturnType<AttendanceService['checkAgainstCustomer']>> | null = null;
      let exceptionReason: string | null = null;
      if (dto.locationType === 'CUSTOMER_VISIT') {
        if (!dto.customerCompanyId) throw new BadRequestException('Choose the customer you are visiting');
        const company = await this.prisma.customerCompany.findFirst({
          where: { id: dto.customerCompanyId, clientId: actor.clientId }, select: { id: true, name: true },
        });
        if (!company) throw new BadRequestException('Choose one of your organization\'s customers');
        customerCompanyId = company.id;
        customerName = company.name;
        check = await this.checkAgainstCustomer(company, latitude, longitude);
        if (!check.inside) {
          exceptionReason = dto.exceptionReason?.trim() || null;
          // Refused with what the screen needs to offer "Request exception".
          if (!exceptionReason) {
            throw new BadRequestException({
              statusCode: 400, error: 'Bad Request', code: 'OUTSIDE_LOCATION',
              message: this.outsideMessage(company.name, check, accuracy),
              distanceM: check.distanceM, locationName: check.locationName,
            });
          }
        }
      }
      const today = this.dayIn(await this.timeZone(actor.clientId));
      // Told before the face tries, not after them.
      const already = await this.prisma.attendance.findUnique({ where: { userId_attendanceDate: { userId: actor.id, attendanceDate: today } } });
      if (already && already.exceptionStatus !== 'REJECTED') throw new BadRequestException('You have already checked in today');
      // The face check (client request): below the threshold it is refused; after
      // 5 tries it may go for Admin approval, and nothing is written until then.
      const punch: CheckInPunch = {
        locationType: dto.locationType, customerCompanyId, customerName,
        checkInLat: latitude, checkInLng: longitude, checkInAccuracy: accuracy,
        ...(check ? { customerLocationId: check.locationId, customerLocationName: check.locationName, checkInDistanceM: check.distanceM } : {}),
        ...(exceptionReason ? { exceptionReason, exceptionStatus: 'PENDING' } : {}),
      };
      if (dto.faceApproval === 'true') {
        if (!file) throw new BadRequestException('Take your photo to send it for approval');
        const round = await this.faceCheck.requestApproval(actor, 'CHECK_IN', today, photoPath(file.filename), punch);
        return { faceApproval: 'PENDING', startedAt: round.startedAt };
      }
      const face = await this.punchFace(actor, 'CHECK_IN', today, dto.faceRoundId, file);
      // A check-in an Admin rejected may be made again the same day; it replaces the rejected one.
      const rejected = await this.prisma.attendance.findFirst({
        where: { userId: actor.id, attendanceDate: today, exceptionStatus: 'REJECTED' },
      });
      if (rejected) {
        await this.prisma.attendance.delete({ where: { id: rejected.id } });
        for (const p of [rejected.checkInPhoto, rejected.checkOutPhoto]) {
          if (p) await unlink(join(ATTENDANCE_UPLOADS, p.split('/').pop()!)).catch(() => undefined);
        }
      }
      try {
        const created = await this.prisma.attendance.create({
          data: {
            clientId: actor.clientId, userId: actor.id, attendanceDate: today, ...punch,
            // Stamped at the round's first photo (client request).
            checkInAt: face.startedAt, checkInPhoto: face.photo,
            checkInFaceStatus: 'PASSED', checkInFaceDistance: face.distance,
          },
        });
        await this.faceCheck.markUsed(face.roundId, { attendanceId: created.id });
        if (exceptionReason) await this.bellAdminsOfException(actor, created.attendanceDate, customerName!, check!.distanceM, exceptionReason);
        return this.viewOne(created, actor, today);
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
      if (!file && !dto.faceRoundId) throw new BadRequestException('Take your photo to check out');
      await this.staffMember(actor);
      const { latitude, longitude, accuracy } = this.coords(dto.latitude, dto.longitude, dto.accuracy);
      const today = this.dayIn(await this.timeZone(actor.clientId));
      const record = await this.prisma.attendance.findUnique({
        where: { userId_attendanceDate: { userId: actor.id, attendanceDate: today } },
      });
      if (!record) throw new BadRequestException('You have not checked in today');
      if (record.checkOutAt) throw new BadRequestException('You have already checked out today');
      if (record.exceptionStatus === 'REJECTED') throw new BadRequestException('Your check-in was rejected — check in again first');
      if (record.source === TRIP_SOURCE) throw new BadRequestException('Your check-out comes from your trips — end your trip on Travel & Client Visits.');
      // A customer visit checks out at a client's location (client request): any
      // branch of the check-in client, else any other client's location — unless
      // the day already went by exception, where the location could not be matched.
      let checkOutDistanceM: number | null = null;
      let at: { companyId: string; companyName: string; locationName: string } | null = null;
      if (record.locationType === 'CUSTOMER_VISIT' && record.customerCompanyId) {
        const company = { id: record.customerCompanyId, name: record.customerName ?? 'the customer' };
        const own = await this.checkAgainstCustomer(company, latitude, longitude, true);
        if (own?.inside) {
          at = { companyId: company.id, companyName: company.name, locationName: own.locationName };
          checkOutDistanceM = own.distanceM;
        } else {
          const other = await this.atAnyCustomer(actor.clientId, latitude, longitude, company.id);
          if (other) {
            at = { companyId: other.companyId, companyName: other.companyName, locationName: other.locationName };
            checkOutDistanceM = other.distanceM;
          } else {
            checkOutDistanceM = own?.distanceM ?? null;
            if (own && !record.exceptionStatus) {
              throw new BadRequestException(`You are about ${distanceText(own.distanceM)} from ${company.name} (${own.locationName}) and not at any client's location — check out while you are at a client's site.`);
            }
          }
        }
      }
      const punch: CheckOutPunch = {
        checkOutLat: latitude, checkOutLng: longitude, checkOutAccuracy: accuracy, checkOutDistanceM,
        checkOutCustomerCompanyId: at?.companyId ?? null, checkOutCustomerName: at?.companyName ?? null,
        checkOutLocationName: at?.locationName ?? null,
      };
      // The face check, as at check-in (client request).
      if (dto.faceApproval === 'true') {
        if (!file) throw new BadRequestException('Take your photo to send it for approval');
        const round = await this.faceCheck.requestApproval(actor, 'CHECK_OUT', today, photoPath(file.filename), punch, { attendanceId: record.id });
        return { faceApproval: 'PENDING', startedAt: round.startedAt };
      }
      const face = await this.punchFace(actor, 'CHECK_OUT', today, dto.faceRoundId, file);
      const now = face.startedAt;
      // Guarded on checkOutAt so a double tap cannot check out twice.
      const done = await this.prisma.attendance.updateMany({
        where: { id: record.id, checkOutAt: null },
        data: {
          ...punch, checkOutAt: now, checkOutPhoto: face.photo,
          checkOutFaceStatus: 'PASSED', checkOutFaceDistance: face.distance,
          durationMinutes: Math.max(0, Math.round((now.getTime() - record.checkInAt.getTime()) / 60000)),
        },
      });
      if (!done.count) throw new BadRequestException('You have already checked out today');
      await this.faceCheck.markUsed(face.roundId, { attendanceId: record.id });
      const updated = await this.prisma.attendance.findUniqueOrThrow({ where: { id: record.id } });
      return this.viewOne(updated, actor, today);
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
    return this.viewOne(updated, actor, today);
  }

  // ---- the customer-visit location check -------------------------------------------

  /**
   * Where a punch stands against the customer's locations: the nearest one, how
   * far, and whether it is inside that location's radius. A customer with no
   * location is refused at check-in (client request); at check-out
   * (`lenient`) it answers null, since locations may have been removed since.
   */
  private async checkAgainstCustomer(company: { id: string; name: string }, lat: number, lng: number, lenient?: false): Promise<{ inside: boolean; distanceM: number; locationId: string; locationName: string }>;
  private async checkAgainstCustomer(company: { id: string; name: string }, lat: number, lng: number, lenient: true): Promise<{ inside: boolean; distanceM: number; locationId: string; locationName: string } | null>;
  private async checkAgainstCustomer(company: { id: string; name: string }, lat: number, lng: number, lenient = false) {
    const locations = await this.prisma.customerLocation.findMany({
      where: { customerCompanyId: company.id },
      select: { id: true, name: true, latitude: true, longitude: true, radiusMeters: true },
    });
    if (!locations.length) {
      if (lenient) return null;
      throw new BadRequestException(`${company.name} has no location yet — ask an Admin to add one on the client's Edit page.`);
    }
    // Inside any one radius passes, even if a nearer location's circle is smaller.
    const inside = locations
      .map((l) => ({ l, m: distanceMeters(lat, lng, l.latitude, l.longitude) }))
      .filter((x) => x.m <= x.l.radiusMeters)
      .sort((a, b) => a.m - b.m)[0];
    if (inside) return { inside: true, distanceM: Math.round(inside.m), locationId: inside.l.id, locationName: inside.l.name };
    const near = nearest(lat, lng, locations)!;
    return { inside: false, distanceM: Math.round(near.meters), locationId: near.point.id, locationName: near.point.name };
  }

  /**
   * The nearest location of any other active client whose radius the punch is
   * inside — a customer-visit check-out may be at another client (client request).
   */
  private async atAnyCustomer(clientId: string, lat: number, lng: number, exceptCompanyId: string) {
    const locations = await this.prisma.customerLocation.findMany({
      where: { customerCompany: { clientId, status: 'ACTIVE' }, customerCompanyId: { not: exceptCompanyId } },
      select: { name: true, latitude: true, longitude: true, radiusMeters: true, customerCompany: { select: { id: true, name: true } } },
    });
    const hit = locations
      .map((l) => ({ l, m: distanceMeters(lat, lng, l.latitude, l.longitude) }))
      .filter((x) => x.m <= x.l.radiusMeters)
      .sort((a, b) => a.m - b.m)[0];
    return hit
      ? { companyId: hit.l.customerCompany.id, companyName: hit.l.customerCompany.name, locationName: hit.l.name, distanceM: Math.round(hit.m) }
      : null;
  }

  private outsideMessage(customer: string, check: { distanceM: number; locationName: string }, accuracy: number | null) {
    const vague = accuracy != null && accuracy > 100
      ? ` Your location is only accurate to about ${Math.round(accuracy)} m — move to an open spot or use your phone, then try again.`
      : '';
    return `This is not the customer's location: you are about ${distanceText(check.distanceM)} from ${customer} (${check.locationName}).${vague}`;
  }

  private async admins(clientId: string) {
    return this.prisma.user.findMany({
      where: { clientId, customerCompanyId: null, isActive: true, userRoles: { some: { role: { name: 'Admin' } } } },
      select: { id: true },
    });
  }

  private async bellAdminsOfException(actor: AttendanceActor, day: string, customer: string, distanceM: number, reason: string) {
    const user = await this.staffMember(actor);
    const name = user.name?.trim() || user.username;
    await this.notifications.notifyMany((await this.admins(actor.clientId)).map((a) => a.id).filter((x) => x !== actor.id), {
      clientId: actor.clientId, type: 'ATTENDANCE_LOCATION_EXCEPTION',
      title: `${name} checked in ${distanceText(distanceM)} from ${customer} on ${day}`,
      body: reason, link: '/attendance?tab=exceptions',
    }).catch((e) => this.logger.warn(`Location exception bell failed: ${e}`));
  }

  async exceptionList(actor: AttendanceActor) {
    if (!isAdmin(actor)) throw new ForbiddenException('Only an Admin decides location exceptions');
    const rows = await this.prisma.attendance.findMany({
      where: { clientId: actor.clientId, exceptionStatus: 'PENDING' }, orderBy: [{ attendanceDate: 'asc' }, { checkInAt: 'asc' }],
    });
    const today = this.dayIn(await this.timeZone(actor.clientId));
    const people = await this.people(actor.clientId, rows.map((r) => r.userId));
    return this.views(rows, actor, today, people);
  }

  /** Approved: the day stands. Rejected: no attendance — the duration is cleared, and they may check in again today. */
  async decideException(actor: AttendanceActor, id: string, dto: ExceptionDecisionDto) {
    if (!isAdmin(actor)) throw new ForbiddenException('Only an Admin decides location exceptions');
    const record = await this.prisma.attendance.findFirst({ where: { id, clientId: actor.clientId } });
    if (!record) throw new NotFoundException('Attendance not found');
    if (record.exceptionStatus !== 'PENDING') throw new BadRequestException('This check-in is not awaiting approval');
    const note = dto.note?.trim() || null;
    const updated = await this.prisma.attendance.update({
      where: { id },
      data: {
        exceptionStatus: dto.approve ? 'APPROVED' : 'REJECTED',
        ...(dto.approve ? {} : { durationMinutes: null }),
        exceptionDecidedById: actor.id, exceptionDecidedAt: new Date(), exceptionDecisionNote: note,
      },
    });
    await this.notifications.notify({
      clientId: actor.clientId, userId: record.userId, type: 'ATTENDANCE_EXCEPTION_DECIDED',
      title: `Your check-in at ${record.customerName ?? 'the customer'} on ${record.attendanceDate} was ${dto.approve ? 'approved' : 'rejected'}`,
      body: note ?? undefined, link: '/attendance',
    }).catch((e) => this.logger.warn(`Location exception decision bell failed: ${e}`));
    const today = this.dayIn(await this.timeZone(actor.clientId));
    return this.viewOne(updated, actor, today, await this.people(actor.clientId, [record.userId]));
  }

  // ---- face checks sent for approval (client request) --------------------------------

  /** Requests waiting for an Admin: both photos side by side, the score, and the punch. */
  async faceList(actor: AttendanceActor) {
    if (!isAdmin(actor)) throw new ForbiddenException('Only an Admin approves face checks');
    const rows = await this.prisma.faceCheckRound.findMany({
      where: { clientId: actor.clientId, status: 'PENDING' }, orderBy: { requestedAt: 'asc' },
    });
    const users = rows.length
      ? await this.prisma.user.findMany({
          where: { clientId: actor.clientId, id: { in: [...new Set(rows.map((r) => r.userId))] } },
          select: { id: true, name: true, username: true, employeeId: true, photoUrl: true },
        })
      : [];
    const byId = new Map(users.map((u) => [u.id, u]));
    const trips = rows.some((r) => r.tripId)
      ? await this.prisma.travelTrip.findMany({ where: { id: { in: rows.map((r) => r.tripId).filter((x): x is string => !!x) } } })
      : [];
    return rows.map((r) => {
      const u = byId.get(r.userId);
      const p = (r.punch ?? {}) as Partial<CheckInPunch & CheckOutPunch>;
      const trip = trips.find((t) => t.id === r.tripId);
      return {
        id: r.id, kind: r.kind, attendanceDate: r.attendanceDate, startedAt: r.startedAt, requestedAt: r.requestedAt,
        failedTries: r.failedTries, lastDistance: r.lastDistance, engineFailed: r.engineFailed,
        photo: r.photo, masterPhoto: u?.photoUrl ?? null,
        employeeName: u ? u.name?.trim() || u.username : null, employeeId: u?.employeeId ?? null,
        locationType: r.kind === 'TRIP_START' ? 'MARKETING' : p.locationType ?? null,
        customerName: r.kind === 'TRIP_START' ? trip?.customerName ?? null : p.customerName ?? p.checkOutCustomerName ?? null,
        lat: p.checkInLat ?? p.checkOutLat ?? trip?.startLat ?? null, lng: p.checkInLng ?? p.checkOutLng ?? trip?.startLng ?? null,
      };
    });
  }

  /**
   * Approved: the punch is written as it was sent, stamped at the round's first
   * photo. Rejected: nothing is recorded (a first trip keeps its trip, but the day
   * gets no attendance). The employee is belled either way.
   */
  async decideFace(actor: AttendanceActor, id: string, dto: FaceDecisionDto) {
    if (!isAdmin(actor)) throw new ForbiddenException('Only an Admin approves face checks');
    const round = await this.prisma.faceCheckRound.findFirst({ where: { id, clientId: actor.clientId } });
    if (!round) throw new NotFoundException('Request not found');
    if (round.status !== 'PENDING') throw new BadRequestException('This request has already been decided');
    const kind = round.kind as FaceKind;
    const note = dto.note?.trim() || null;
    if (dto.approve) {
      if (kind === 'CHECK_IN') {
        const p = round.punch as unknown as CheckInPunch;
        const existing = await this.prisma.attendance.findUnique({ where: { userId_attendanceDate: { userId: round.userId, attendanceDate: round.attendanceDate } } });
        if (existing && existing.exceptionStatus !== 'REJECTED') throw new BadRequestException('They have already checked in that day');
        if (existing) await this.prisma.attendance.delete({ where: { id: existing.id } });
        await this.prisma.attendance.create({
          data: {
            clientId: round.clientId, userId: round.userId, attendanceDate: round.attendanceDate, ...p,
            checkInAt: round.startedAt, checkInPhoto: round.photo!, checkInFaceStatus: 'APPROVED', checkInFaceDistance: round.lastDistance,
          },
        });
      } else if (kind === 'CHECK_OUT') {
        const p = round.punch as unknown as CheckOutPunch;
        const record = round.attendanceId ? await this.prisma.attendance.findFirst({ where: { id: round.attendanceId, clientId: actor.clientId } }) : null;
        if (!record) throw new BadRequestException('That day\'s check-in no longer exists');
        const done = await this.prisma.attendance.updateMany({
          where: { id: record.id, checkOutAt: null },
          data: {
            ...p, checkOutAt: round.startedAt, checkOutPhoto: round.photo, checkOutFaceStatus: 'APPROVED', checkOutFaceDistance: round.lastDistance,
            durationMinutes: Math.max(0, Math.round((round.startedAt.getTime() - record.checkInAt.getTime()) / 60000)),
          },
        });
        if (!done.count) throw new BadRequestException('That day already has a check-out');
      } else if (round.tripId) {
        await this.prisma.travelTrip.updateMany({ where: { id: round.tripId, clientId: actor.clientId }, data: { faceStatus: 'APPROVED' } });
        await syncMarketingDay(this.prisma as never, round.clientId, round.userId, round.attendanceDate);
      }
    } else if (round.tripId) {
      await this.prisma.travelTrip.updateMany({ where: { id: round.tripId, clientId: actor.clientId }, data: { faceStatus: 'REJECTED' } });
    }
    await this.prisma.faceCheckRound.update({
      where: { id }, data: { status: dto.approve ? 'APPROVED' : 'REJECTED', decidedById: actor.id, decidedAt: new Date(), decisionNote: note },
    });
    const label = FACE_KIND_LABEL[kind];
    const org = await this.prisma.client.findUnique({ where: { id: actor.clientId }, select: { dateFormat: true, timeFormat: true, timeZone: true } });
    const when = formatTenantStamp(round.startedAt, org) ?? round.attendanceDate;
    const verdict = dto.approve ? 'approved' : 'rejected';
    await this.notifications.notify({
      clientId: actor.clientId, userId: round.userId, type: 'ATTENDANCE_FACE_DECIDED',
      // Short title the bell shows whole; the time in the organization's format.
      title: `Face check ${verdict}`,
      body: `Your ${label} at ${when} was ${verdict}${dto.approve && kind !== 'TRIP_START' ? ' and recorded at that time' : ''}.${note ? ` ${note}` : ''}`,
      link: kind === 'TRIP_START' ? '/travel' : '/attendance',
    }).catch((e) => this.logger.warn(`Face decision bell failed: ${e}`));
    return { id, status: dto.approve ? 'APPROVED' : 'REJECTED' };
  }

  // ---- the Admin's approvals --------------------------------------------------------

  async missedList(actor: AttendanceActor) {
    if (!isAdmin(actor)) throw new ForbiddenException('Only an Admin approves missed check-outs');
    const rows = await this.prisma.attendance.findMany({
      where: { clientId: actor.clientId, missedStatus: 'PENDING' }, orderBy: { attendanceDate: 'asc' },
    });
    const today = this.dayIn(await this.timeZone(actor.clientId));
    const people = await this.people(actor.clientId, rows.map((r) => r.userId));
    return this.views(rows, actor, today, people);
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
    return this.viewOne(updated, actor, today, await this.people(actor.clientId, [record.userId]));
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
    if ((LOCATION_TYPES as readonly string[]).includes(f.locationType ?? '')) where.locationType = f.locationType;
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
    const views = await this.views(rows, actor, today, people);
    // HR's day status is worked out on read, so its filter runs here (team views).
    const wanted = f.scope === 'team' && (DAY_STATUSES as readonly string[]).includes(f.dayStatus ?? '') ? f.dayStatus : null;
    return wanted ? views.filter((v) => v.dayStatus === wanted) : views;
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

  /**
   * Customers to pick on a customer-visit check-in: the organization's active
   * clients, with how many locations each has — one with none can't be checked
   * in at, and the screen says so on the pick.
   */
  async customers(actor: AttendanceActor) {
    const rows = await this.prisma.customerCompany.findMany({
      where: { clientId: actor.clientId, status: 'ACTIVE' },
      select: { id: true, name: true, _count: { select: { locations: true } } }, orderBy: { name: 'asc' },
    });
    return rows.map((c) => ({ id: c.id, name: c.name, locationCount: c._count.locations }));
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

/** What a check-in sent for approval keeps, to be written as it was on approval. */
type CheckInPunch = {
  locationType: string; customerCompanyId: string | null; customerName: string | null;
  checkInLat: number; checkInLng: number; checkInAccuracy: number | null;
  customerLocationId?: string; customerLocationName?: string; checkInDistanceM?: number;
  exceptionReason?: string; exceptionStatus?: string;
};
type CheckOutPunch = {
  checkOutLat: number; checkOutLng: number; checkOutAccuracy: number | null; checkOutDistanceM: number | null;
  checkOutCustomerCompanyId: string | null; checkOutCustomerName: string | null; checkOutLocationName: string | null;
};

/** Where photos are written; created in main.ts at boot. */
export const ATTENDANCE_UPLOADS = join(process.cwd(), 'uploads/attendance');
