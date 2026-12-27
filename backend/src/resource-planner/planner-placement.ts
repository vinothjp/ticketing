import { BadRequestException, ConflictException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import {
  fitTask, hhmm, plannedMinutes, readTemplate, todayIn, zonedInstant,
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

/**
 * Checks a task's place on the planner and returns its instants: on a slot
 * start, fitting the day (`fitTask`), not in the past, and on none of the
 * assignee's other planned work (`skipTaskId` = the task being moved).
 */
export async function placeTask(
  prisma: PrismaService,
  p: { clientId: string; assigneeUserId: string; date: string; startMinute: number; estimatedHours: unknown; skipTaskId?: string },
): Promise<{ start: Date; end: Date }> {
  const minutes = plannedMinutes(p.estimatedHours);
  if (!minutes) throw new BadRequestException('Give the task its estimated hours before planning it');
  const { template, timeZone } = await plannerSettings(prisma, p.clientId);
  if (p.date < todayIn(timeZone)) throw new BadRequestException('Plan the task for today or a later day');
  const fit = fitTask(template, p.startMinute, minutes);
  if ('error' in fit) throw new BadRequestException(fit.error);
  const start = zonedInstant(p.date, p.startMinute, timeZone);
  const end = zonedInstant(p.date, fit.end, timeZone);
  const clash = await prisma.ticketTask.findFirst({
    where: {
      assigneeUserId: p.assigneeUserId,
      status: { not: 'CANCELLED' },
      plannedStart: { lt: end },
      plannedEnd: { gt: start },
      ticket: { clientId: p.clientId },
      ...(p.skipTaskId && { id: { not: p.skipTaskId } }),
    },
    select: { taskNumber: true, ticket: { select: { ticketNumber: true } } },
  });
  if (clash) {
    throw new ConflictException(
      `${hhmm(p.startMinute)}–${hhmm(fit.end)} is taken by ${clash.ticket.ticketNumber} ${code(clash.taskNumber)} — move that block to another slot first`,
    );
  }
  return { start, end };
}
