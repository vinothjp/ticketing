import { BadRequestException, ConflictException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import {
  layTask, readSegments, readTemplate, segmentsOverlap, segmentsText, todayIn, zonedInstant,
  type PlannedSegment,
} from './planner-rules';

const code = (n: number | null) => (n ? `T-${String(n).padStart(3, '0')}` : 'a task');

/** The tenant's template and time zone. */
export async function plannerSettings(prisma: PrismaService, clientId: string) {
  const c = await prisma.client.findUnique({
    where: { id: clientId },
    select: { plannerDayStart: true, plannerDayEnd: true, plannerSlotMinutes: true, plannerBreaks: true, timeZone: true },
  });
  return { template: readTemplate(c ?? {}), timeZone: c?.timeZone || 'Asia/Kolkata' };
}

export interface Placement { start: Date; end: Date; minutes: number; segments: PlannedSegment[]; text: string }

/**
 * Checks a task's place on the planner and returns where it lands: starting
 * on a slot, laid over whole slots across breaks and days (`layTask`), not
 * starting on a past day (unless `keepStart` — a resize leaves a started
 * task's start alone), and on none of the assignee's other planned work
 * (`skipTaskId` = the task being moved).
 */
export async function placeTask(
  prisma: PrismaService,
  p: {
    clientId: string; assigneeUserId: string; date: string; startMinute: number; minutes: number;
    skipTaskId?: string; keepStart?: boolean;
  },
): Promise<Placement> {
  const { template, timeZone } = await plannerSettings(prisma, p.clientId);
  const today = todayIn(timeZone);
  if (!p.keepStart && p.date < today) throw new BadRequestException('Plan the task for today or a later day');
  const laid = layTask(template, p.date, p.startMinute, p.minutes);
  if ('error' in laid) throw new BadRequestException(laid.error);
  const segs = laid.segments;
  const last = segs[segs.length - 1];
  if (last.date < today) throw new BadRequestException('The task would end on a past day');
  const start = zonedInstant(segs[0].date, segs[0].from, timeZone);
  const end = zonedInstant(last.date, last.to, timeZone);
  const others = await prisma.ticketTask.findMany({
    where: {
      assigneeUserId: p.assigneeUserId,
      status: { not: 'CANCELLED' },
      plannedStart: { lt: end },
      plannedEnd: { gt: start },
      ticket: { clientId: p.clientId },
      ...(p.skipTaskId && { id: { not: p.skipTaskId } }),
    },
    select: {
      taskNumber: true, plannedStart: true, plannedEnd: true, plannedSegments: true,
      ticket: { select: { ticketNumber: true } },
    },
  });
  const clash = others.find((o) => segmentsOverlap(segs, readSegments(o.plannedSegments, o.plannedStart, o.plannedEnd, timeZone)));
  if (clash) {
    throw new ConflictException(
      `That time is taken by ${clash.ticket.ticketNumber} ${code(clash.taskNumber)} — move that block to another slot first`,
    );
  }
  return { start, end, minutes: p.minutes, segments: segs, text: segmentsText(segs) };
}
