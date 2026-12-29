import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { formatTenantStamp } from '../tickets/ticket-email';
import {
  FACE_HINTS, FACE_MATCH_MAX_DISTANCE, FACE_ROUND_MS, FACE_TRIES_BEFORE_APPROVAL, FaceEngineError, FaceMatchService,
} from './face-match.service';

export type FaceKind = 'CHECK_IN' | 'CHECK_OUT' | 'TRIP_START';
export const FACE_KIND_LABEL: Record<FaceKind, string> = {
  CHECK_IN: 'check-in', CHECK_OUT: 'check-out', TRIP_START: 'first trip of the day',
};
type Actor = { id: string; clientId: string };

/**
 * The face check at attendance (client request): the live photo is compared with
 * the Employee Master photo, and a punch below the threshold is refused with a
 * hint. Tries within 15 minutes of the first are one round, and a passing punch
 * is stamped at that first photo's time. After 5 failed tries (or when the check
 * itself cannot run) the employee may send it for Admin approval; nothing is
 * recorded until an Admin approves. No photo on Employee Master = refused.
 */
@Injectable()
export class FaceCheckService {
  private readonly logger = new Logger(FaceCheckService.name);

  constructor(private prisma: PrismaService, private faces: FaceMatchService, private notifications: NotificationsService) {}

  /** The Employee Master photo's face print — read again whenever the photo changed. */
  private async masterPrint(userId: string): Promise<number[]> {
    const u = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId }, select: { photoUrl: true, faceDescriptor: true, faceDescriptorFor: true },
    });
    if (!u.photoUrl) {
      throw new BadRequestException({
        statusCode: 400, error: 'Bad Request', code: 'FACE_NO_PHOTO',
        message: 'Your face photo hasn\'t been added to Employee Master yet. Contact your Admin.',
      });
    }
    let print = u.faceDescriptor;
    if (u.faceDescriptorFor !== u.photoUrl) {
      const found = await this.faces.describe(join(process.cwd(), u.photoUrl.replace(/^\//, '')));
      print = found ?? [];
      await this.prisma.user.update({ where: { id: userId }, data: { faceDescriptor: print, faceDescriptorFor: u.photoUrl } });
    }
    if (!print.length) {
      throw new BadRequestException({
        statusCode: 400, error: 'Bad Request', code: 'FACE_NO_PHOTO',
        message: 'Your Employee Master photo doesn\'t show a clear face. Contact your Admin to replace it.',
      });
    }
    return print;
  }

  /** The round this try belongs to: the open one started within 15 minutes, else a new one now. */
  private async round(actor: Actor, kind: FaceKind, day: string, at: Date) {
    const open = await this.prisma.faceCheckRound.findFirst({
      where: { userId: actor.id, kind, attendanceDate: day, status: 'TRYING', startedAt: { gte: new Date(at.getTime() - FACE_ROUND_MS) } },
      orderBy: { startedAt: 'desc' },
    });
    return open ?? this.prisma.faceCheckRound.create({
      data: { clientId: actor.clientId, userId: actor.id, kind, attendanceDate: day, startedAt: at },
    });
  }

  /** Refuses a new try while one of this kind waits for an Admin. */
  async assertNotPending(actor: Actor, kind: FaceKind, day: string) {
    const pending = await this.prisma.faceCheckRound.findFirst({
      where: { userId: actor.id, kind, attendanceDate: day, status: 'PENDING' }, select: { id: true },
    });
    if (pending) throw new BadRequestException(`Your ${FACE_KIND_LABEL[kind]} is waiting for Admin approval`);
  }

  /**
   * One try. A pass answers when the punch is to be stamped (the round's first
   * photo) and the distance; a fail is refused with the hint and whether it may
   * now go for Admin approval. A missing master photo is refused outright.
   */
  async verify(actor: Actor, kind: FaceKind, day: string, file: Express.Multer.File, keepPhoto?: string) {
    // When the photo arrived — the face check itself takes a moment.
    const at = new Date();
    await this.assertNotPending(actor, kind, day);
    let master: number[] | null = null;
    let engineDown = false;
    try { master = await this.masterPrint(actor.id); } catch (e) {
      if (!(e instanceof FaceEngineError)) throw e;
      engineDown = true;
    }
    const round = await this.round(actor, kind, day, at);
    let live: number[] | null = null;
    if (!engineDown) {
      try { live = await this.faces.describe(file.path); } catch (e) {
        if (!(e instanceof FaceEngineError)) throw e;
        engineDown = true;
      }
    }
    const distance = master && live ? FaceMatchService.distance(master, live) : null;
    if (distance != null && distance <= FACE_MATCH_MAX_DISTANCE) {
      await this.prisma.faceCheckRound.update({
        where: { id: round.id }, data: { status: 'PASSED', lastDistance: distance, ...(keepPhoto ? { photo: keepPhoto } : {}) },
      });
      return { roundId: round.id, startedAt: round.startedAt, distance: Math.round(distance * 1000) / 1000 };
    }
    const failed = await this.prisma.faceCheckRound.update({
      where: { id: round.id },
      data: { failedTries: { increment: 1 }, lastDistance: distance, engineFailed: engineDown },
    });
    const hint = FACE_HINTS[(failed.failedTries - 1) % FACE_HINTS.length];
    const canRequestApproval = engineDown || failed.failedTries >= FACE_TRIES_BEFORE_APPROVAL;
    const what = engineDown
      ? 'The face check couldn\'t run just now.'
      : !live ? 'We couldn\'t see your face in the photo.' : 'Your face didn\'t match your Employee Master photo.';
    throw new BadRequestException({
      statusCode: 400, error: 'Bad Request', code: 'FACE_MISMATCH',
      message: engineDown ? `${what} Try again, or send it for Admin approval.` : `${what} ${hint}`,
      hint: engineDown ? null : hint,
      failedTries: failed.failedTries, triesBeforeApproval: FACE_TRIES_BEFORE_APPROVAL, canRequestApproval,
    });
  }

  /**
   * Sends the current round for Admin approval: allowed after 5 failed tries in
   * it, or when the check could not run. Keeps the photo and the punch; returns
   * the round (its `startedAt` is when the punch will be stamped).
   */
  async requestApproval(
    actor: Actor, kind: FaceKind, day: string, photo: string, punch: Prisma.InputJsonValue,
    link: { attendanceId?: string; tripId?: string } = {},
  ) {
    await this.assertNotPending(actor, kind, day);
    const round = await this.prisma.faceCheckRound.findFirst({
      where: { userId: actor.id, kind, attendanceDate: day, status: 'TRYING', startedAt: { gte: new Date(Date.now() - FACE_ROUND_MS) } },
      orderBy: { startedAt: 'desc' },
    });
    if (!round || !(round.engineFailed || round.failedTries >= FACE_TRIES_BEFORE_APPROVAL)) {
      throw new BadRequestException(`Retake your photo — after ${FACE_TRIES_BEFORE_APPROVAL} tries you can send it for Admin approval`);
    }
    const sent = await this.prisma.faceCheckRound.update({
      where: { id: round.id },
      data: { status: 'PENDING', photo, punch, requestedAt: new Date(), ...link },
    });
    const [user, admins, org] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: actor.id }, select: { name: true, username: true } }),
      this.prisma.user.findMany({
        where: { clientId: actor.clientId, customerCompanyId: null, isActive: true, userRoles: { some: { role: { name: 'Admin' } } } },
        select: { id: true },
      }),
      this.prisma.client.findUnique({ where: { id: actor.clientId }, select: { dateFormat: true, timeFormat: true, timeZone: true } }),
    ]);
    const name = user?.name?.trim() || user?.username || 'An employee';
    // A short title the bell shows whole; the details go in the body, the time
    // in the organization's own date and time format (the first photo's time).
    const when = formatTenantStamp(round.startedAt, org) ?? day;
    const why = round.engineFailed
      ? "the face check couldn't run on the photo"
      : `the face didn't match the Employee Master photo after ${round.failedTries} tries`;
    await this.notifications.notifyMany(admins.map((a) => a.id).filter((x) => x !== actor.id), {
      clientId: actor.clientId, type: 'ATTENDANCE_FACE_APPROVAL',
      title: `Face check approval · ${name}`,
      body: `${FACE_KIND_LABEL[kind][0].toUpperCase()}${FACE_KIND_LABEL[kind].slice(1)} at ${when} — ${why}. Approve or reject it on Attendance → Face approvals.`,
      link: '/attendance?tab=face',
    }).catch((e) => this.logger.warn(`Face approval bell failed: ${e}`));
    return sent;
  }

  /**
   * A face verified ahead of the punch (client request: the photo is checked as
   * soon as it is taken, and Check in opens only once it matched). The punch
   * names the round; it must be this person's, of this kind and day, passed in
   * the last 15 minutes and not used yet. Answers the round (its photo and first-photo time).
   */
  async passedRound(actor: Actor, kind: FaceKind, day: string, roundId: string) {
    const round = await this.prisma.faceCheckRound.findFirst({
      where: {
        id: roundId, userId: actor.id, kind, attendanceDate: day, status: 'PASSED',
        attendanceId: null, tripId: null, photo: { not: null }, updatedAt: { gte: new Date(Date.now() - FACE_ROUND_MS) },
      },
    });
    if (!round) {
      throw new BadRequestException({
        statusCode: 400, error: 'Bad Request', code: 'FACE_NOT_VERIFIED',
        message: 'Your face check has expired — take your photo again.',
      });
    }
    return round as typeof round & { photo: string };
  }

  /** Marks a verified round as used by the punch it made. */
  async markUsed(roundId: string, link: { attendanceId?: string; tripId?: string }) {
    await this.prisma.faceCheckRound.update({ where: { id: roundId }, data: link });
  }

  /** The employee's requests of this day still waiting — today's card says so. */
  pendingFor(userId: string, day: string) {
    return this.prisma.faceCheckRound.findMany({
      where: { userId, attendanceDate: day, status: 'PENDING' }, select: { id: true, kind: true, startedAt: true, requestedAt: true },
    });
  }
}
