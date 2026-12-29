import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { unlink } from 'fs/promises';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { exportSheet } from '../lib/spreadsheet';
import { TRAVEL_COLUMNS, type TravelSheetRow } from './travel-sheet';
import type { EndTripDto, StartTripDto } from './dto/travel.dto';
import { isMarketingDepartment, syncMarketingDay } from '../attendance/marketing';
import { FaceCheckService } from '../attendance/face-check.service';

export type TravelActor = { id: string; clientId: string; roles: string[] };
export type TravelFilters = { scope?: string; from?: string; to?: string; userId?: string; vehicle?: string; customerCompanyId?: string };

/** The vehicle list (an option list); this applies while the tenant's list is empty. */
export const DEFAULT_VEHICLES = ['Car', 'Bike'];
export const VEHICLE_LIST = 'travelVehicle';

/** Where odometer and receipt photos are written; created in main.ts at boot. */
export const TRAVEL_UPLOADS = join(process.cwd(), 'uploads/travel');
export const travelPath = (filename: string) => `/uploads/travel/${filename}`;

const isAdmin = (a: TravelActor) => a.roles.includes('Admin');
const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** An odometer reading or toll amount people can type: not negative, at most one decimal place worth keeping. */
const MAX_ODOMETER = 10_000_000;

/**
 * Travel & Client Visits (client request): every internal staff member logs
 * their travel as trips. A trip starts with the vehicle, where it is going
 * (a client, the office or home), the start odometer reading, its photo and
 * the GPS position, and ends with the end reading, its photo, the GPS and the
 * toll (No by default; Yes needs the amount, the receipt photo is optional).
 * Distance is the odometer difference. GPS is captured, never checked (client
 * decision). Several trips a day; at most one open at a time. Separate from
 * Client Visits on purpose. No approval: a trip is a record — the employee's,
 * their manager's (Employee Master reportees) and the Admins'.
 */
@Injectable()
export class TravelService {
  private readonly logger = new Logger(TravelService.name);

  constructor(private prisma: PrismaService, private faceCheck: FaceCheckService) {}

  // ---- helpers --------------------------------------------------------------------

  private async timeZone(clientId: string) {
    const c = await this.prisma.client.findUnique({ where: { id: clientId }, select: { timeZone: true } });
    return c?.timeZone || 'Asia/Kolkata';
  }

  private dayIn(timeZone: string, at = new Date()) {
    try {
      return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
    } catch {
      return at.toISOString().slice(0, 10);
    }
  }

  private async staffMember(actor: TravelActor) {
    const user = await this.prisma.user.findFirst({
      where: { id: actor.id, clientId: actor.clientId, customerCompanyId: null, isActive: true },
      select: { id: true, name: true, username: true, employeeId: true, department: true, photoUrl: true },
    });
    if (!user) throw new ForbiddenException('Travel is for internal staff only');
    return user;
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

  private reading(value: string) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > MAX_ODOMETER) throw new BadRequestException('Enter the odometer reading in km');
    return Math.round(n * 10) / 10;
  }

  private async discard(...files: (Express.Multer.File | undefined)[]) {
    for (const f of files) if (f?.path) await unlink(f.path).catch(() => undefined);
  }

  /** The tenant's vehicles: the active values of the travelVehicle option list, else Car and Bike. */
  async vehicles(clientId: string) {
    const rows = await this.prisma.picklistOption.findMany({
      where: { clientId, listKey: VEHICLE_LIST, isActive: true },
      orderBy: { sortOrder: 'asc' }, select: { value: true },
    });
    return rows.length ? rows.map((r) => r.value) : DEFAULT_VEHICLES;
  }

  private async reporteeIds(actor: TravelActor) {
    const rows = await this.prisma.user.findMany({ where: { clientId: actor.clientId, managerId: actor.id }, select: { id: true } });
    return rows.map((r) => r.id);
  }

  private async people(clientId: string, ids: string[]) {
    const unique = [...new Set(ids)];
    const users = unique.length
      ? await this.prisma.user.findMany({ where: { clientId, id: { in: unique } }, select: { id: true, name: true, username: true, employeeId: true } })
      : [];
    return new Map(users.map((u) => [u.id, u]));
  }

  private view<T extends { userId: string }>(r: T, people?: Map<string, { name: string | null; username: string; employeeId: string | null }>) {
    const p = people?.get(r.userId);
    return { ...r, ...(people ? { employeeName: p ? p.name?.trim() || p.username : null, employeeId: p?.employeeId ?? null } : {}) };
  }

  // ---- the employee's own trips -------------------------------------------------------

  /** Today's card: the open trip, if any (from any day), today's trips, and the vehicle list. */
  async me(actor: TravelActor) {
    const user = await this.staffMember(actor);
    const today = this.dayIn(await this.timeZone(actor.clientId));
    const [open, todays, vehicles] = await Promise.all([
      this.prisma.travelTrip.findFirst({ where: { clientId: actor.clientId, userId: actor.id, endAt: null }, orderBy: { startAt: 'desc' } }),
      this.prisma.travelTrip.findMany({ where: { clientId: actor.clientId, userId: actor.id, travelDate: today }, orderBy: { startAt: 'asc' } }),
      this.vehicles(actor.clientId),
    ]);
    return {
      employee: { id: user.id, name: user.name?.trim() || user.username, employeeId: user.employeeId, photoUrl: user.photoUrl },
      today, open, trips: todays, vehicles,
      // A Marketing employee's first trip of the day carries the face check (client request).
      faceRequired: isMarketingDepartment(user.department) && !todays.length,
    };
  }

  async start(actor: TravelActor, dto: StartTripDto, photo?: Express.Multer.File, face?: Express.Multer.File) {
    let keepFace = false;
    try {
      if (!photo) throw new BadRequestException('Take the photo of the odometer');
      const user = await this.staffMember(actor);
      const { latitude, longitude, accuracy } = this.coords(dto.latitude, dto.longitude, dto.accuracy);
      const odometer = this.reading(dto.odometer);
      const vehicles = await this.vehicles(actor.clientId);
      const vehicle = vehicles.find((v) => v.toLowerCase() === dto.vehicle.trim().toLowerCase());
      if (!vehicle) throw new BadRequestException(`Travel by must be one of ${vehicles.join(', ')}`);
      let customerCompanyId: string | null = null;
      let customerName: string | null = null;
      if (dto.destinationType === 'CLIENT') {
        if (!dto.customerCompanyId) throw new BadRequestException('Choose the client you are travelling to');
        const company = await this.prisma.customerCompany.findFirst({
          where: { id: dto.customerCompanyId, clientId: actor.clientId }, select: { id: true, name: true },
        });
        if (!company) throw new BadRequestException('Choose one of your organization\'s clients');
        customerCompanyId = company.id;
        customerName = company.name;
      }
      const open = await this.prisma.travelTrip.findFirst({ where: { clientId: actor.clientId, userId: actor.id, endAt: null }, select: { id: true } });
      if (open) throw new BadRequestException('End your current trip before starting a new one');
      const today = this.dayIn(await this.timeZone(actor.clientId));
      // Everyone sets out from home, so the day's first trip can't be going home (client request).
      if (dto.destinationType === 'HOME') {
        const earlier = await this.prisma.travelTrip.count({ where: { clientId: actor.clientId, userId: actor.id, travelDate: today } });
        if (!earlier) throw new BadRequestException('Your first trip of the day can\'t be going home — choose a client or the office');
      }
      const data = {
        clientId: actor.clientId, userId: actor.id, travelDate: today, vehicle,
        destinationType: dto.destinationType, customerCompanyId, customerName,
        startAt: new Date(), startOdometer: odometer, startPhoto: travelPath(photo.filename),
        startLat: latitude, startLng: longitude, startAccuracy: accuracy,
      };
      // A Marketing employee's first trip of the day is their check-in, so it
      // carries the face check (client request) — later trips need no face photo.
      const first = isMarketingDepartment(user.department)
        && !(await this.prisma.travelTrip.count({ where: { clientId: actor.clientId, userId: actor.id, travelDate: today } }));
      if (first) {
        // The face verified ahead of the trip (the screen checks it as soon as the photo is taken).
        if (dto.faceRoundId && dto.faceApproval !== 'true') {
          const round = await this.faceCheck.passedRound(actor, 'TRIP_START', today, dto.faceRoundId);
          if (face) await this.discard(face);
          const created = await this.prisma.travelTrip.create({
            data: { ...data, startAt: round.startedAt, facePhoto: round.photo, faceDistance: round.lastDistance, faceStatus: 'PASSED' },
          });
          await this.faceCheck.markUsed(round.id, { tripId: created.id });
          await this.syncMarketingAttendance(actor, created.id);
          return created;
        }
        if (!face) throw new BadRequestException('Take your photo (your face) for your first trip of the day');
        if (dto.faceApproval === 'true') {
          // Sent for an Admin after failed tries: the trip is kept, the day's attendance waits.
          await this.faceCheck.assertNotPending(actor, 'TRIP_START', today);
          const created = await this.prisma.travelTrip.create({ data: { ...data, facePhoto: travelPath(face.filename), faceStatus: 'PENDING' } });
          try {
            const round = await this.faceCheck.requestApproval(actor, 'TRIP_START', today, travelPath(face.filename), {}, { tripId: created.id });
            keepFace = true;
            return this.prisma.travelTrip.update({ where: { id: created.id }, data: { startAt: round.startedAt } });
          } catch (e) {
            await this.prisma.travelTrip.delete({ where: { id: created.id } });
            throw e;
          }
        }
        const check = await this.faceCheck.verify(actor, 'TRIP_START', today, face);
        keepFace = true;
        const created = await this.prisma.travelTrip.create({
          data: { ...data, startAt: check.startedAt, facePhoto: travelPath(face.filename), faceDistance: check.distance, faceStatus: 'PASSED' },
        });
        await this.faceCheck.markUsed(check.roundId, { tripId: created.id });
        await this.syncMarketingAttendance(actor, created.id);
        return created;
      }
      if (face) await this.discard(face);
      const created = await this.prisma.travelTrip.create({ data });
      await this.syncMarketingAttendance(actor, created.id);
      return created;
    } catch (e) {
      await this.discard(photo, keepFace ? undefined : face);
      throw e;
    }
  }

  async end(actor: TravelActor, id: string, dto: EndTripDto, photo?: Express.Multer.File, receipt?: Express.Multer.File) {
    try {
      if (!photo) throw new BadRequestException('Take the photo of the odometer');
      await this.staffMember(actor);
      const trip = await this.prisma.travelTrip.findFirst({ where: { id, clientId: actor.clientId, userId: actor.id } });
      if (!trip) throw new NotFoundException('Trip not found');
      if (trip.endAt) throw new BadRequestException('This trip has already ended');
      const { latitude, longitude, accuracy } = this.coords(dto.latitude, dto.longitude, dto.accuracy);
      const odometer = this.reading(dto.odometer);
      if (odometer < trip.startOdometer) {
        throw new BadRequestException(`The end reading can't be less than the start reading (${trip.startOdometer} km)`);
      }
      const toll = dto.toll === 'true';
      let tollAmount: number | null = null;
      if (toll) {
        tollAmount = Number(dto.tollAmount);
        if (!dto.tollAmount || !Number.isFinite(tollAmount) || tollAmount <= 0) throw new BadRequestException('Enter the toll amount');
        tollAmount = Math.round(tollAmount * 100) / 100;
      } else if (receipt) {
        await this.discard(receipt);
        receipt = undefined;
      }
      // Guarded on endAt so a double tap cannot end it twice.
      const done = await this.prisma.travelTrip.updateMany({
        where: { id, endAt: null },
        data: {
          endAt: new Date(), endOdometer: odometer, endPhoto: travelPath(photo.filename),
          endLat: latitude, endLng: longitude, endAccuracy: accuracy,
          distanceKm: Math.round((odometer - trip.startOdometer) * 10) / 10,
          toll, tollAmount, tollReceipt: receipt ? travelPath(receipt.filename) : null,
        },
      });
      if (!done.count) throw new BadRequestException('This trip has already ended');
      await this.syncMarketingAttendance(actor, id);
      return this.prisma.travelTrip.findUniqueOrThrow({ where: { id } });
    } catch (e) {
      await this.discard(photo, receipt);
      throw e;
    }
  }

  // ---- Marketing staff's attendance ----------------------------------------------------

  /**
   * A Marketing employee's attendance is written by their trips (client
   * request): the first trip start of the day is the check-in, each trip end
   * moves the check-out later. The photo is their Employee Master photo (the
   * odometer photo when they have none). A day they checked in to by hand is
   * left alone. Best-effort — a trip is never refused because this failed.
   */
  private async syncMarketingAttendance(actor: TravelActor, tripId: string) {
    try {
      const trip = await this.prisma.travelTrip.findUniqueOrThrow({ where: { id: tripId }, select: { travelDate: true } });
      await syncMarketingDay(this.prisma as never, actor.clientId, actor.id, trip.travelDate);
    } catch (e) {
      this.logger.warn(`Marketing attendance from trip ${tripId} failed: ${e}`);
    }
  }

  // ---- lists ------------------------------------------------------------------------

  /** `mine`: the employee's own trips. `team`: an Admin's everyone, a Manager's reportees — anyone else is refused. */
  private async listWhere(actor: TravelActor, f: TravelFilters): Promise<Prisma.TravelTripWhereInput> {
    const where: Prisma.TravelTripWhereInput = { clientId: actor.clientId };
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
    if (f.from && DAY.test(f.from)) where.travelDate = { ...(where.travelDate as object), gte: f.from };
    if (f.to && DAY.test(f.to)) where.travelDate = { ...(where.travelDate as object), lte: f.to };
    if (f.vehicle) where.vehicle = { equals: f.vehicle, mode: 'insensitive' };
    if (f.customerCompanyId) where.customerCompanyId = f.customerCompanyId;
    return where;
  }

  async list(actor: TravelActor, f: TravelFilters) {
    const rows = await this.prisma.travelTrip.findMany({
      where: await this.listWhere(actor, f),
      orderBy: [{ travelDate: 'desc' }, { startAt: 'desc' }],
      take: 3000,
    });
    const people = await this.people(actor.clientId, rows.map((r) => r.userId));
    return rows.map((r) => this.view(r, people));
  }

  /** Who the Team view's employee filter offers: everyone for an Admin, the reportees for a Manager. */
  async teamMembers(actor: TravelActor) {
    const where: Prisma.UserWhereInput = isAdmin(actor)
      ? { clientId: actor.clientId, customerCompanyId: null }
      : { clientId: actor.clientId, managerId: actor.id };
    const users = await this.prisma.user.findMany({ where, select: { id: true, name: true, username: true, employeeId: true } });
    return users
      .map((u) => ({ id: u.id, name: u.name?.trim() || u.username, employeeId: u.employeeId }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Clients to pick as a destination: the organization's active clients. */
  async customers(actor: TravelActor) {
    return this.prisma.customerCompany.findMany({
      where: { clientId: actor.clientId, status: 'ACTIVE' }, select: { id: true, name: true }, orderBy: { name: 'asc' },
    });
  }

  /** The list as a spreadsheet — the viewer's own trips, or (Admin / Manager) the team's. */
  async export(actor: TravelActor, f: TravelFilters) {
    const rows = await this.list(actor, f);
    const org = await this.prisma.client.findUnique({
      where: { id: actor.clientId }, select: { dateFormat: true, timeFormat: true, timeZone: true },
    });
    return exportSheet<TravelSheetRow>('Travel', TRAVEL_COLUMNS(org), rows, org?.dateFormat);
  }
}
