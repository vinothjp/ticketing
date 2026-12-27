import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TicketsService } from '../tickets/tickets.service';
import { ActivityService } from '../activity/activity.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  MOVABLE_TASK_STATUSES, buildColumns, hhmm, nextDay, todayIn, validateTemplate, zonedDayMinute, zonedInstant,
  type PlannerTemplate,
} from './planner-rules';
import { placeTask, plannerSettings } from './planner-placement';
import type { PlanTaskDto, PlannerTemplateDto } from './dto/planner.dto';

export type PlannerActor = { id: string; clientId: string; roles: string[] };

const code = (n: number | null) => (n ? `T-${String(n).padStart(3, '0')}` : 'Task');
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const personName = (u: { name: string | null; username: string } | null | undefined) => (u ? u.name?.trim() || u.username : '');

/**
 * The Resource planner (client request): every active staff member as a row,
 * the Organization template's slots as columns, each planned ticket task as a
 * block. Internal staff only (`StaffGuard`). Blocks move along their row — an
 * Admin, any agent of the block's ticket, the agent of the ticket the planner
 * was opened from, or whoever raised the task — and a move bells the moved
 * task's ticket agents and its assignee (client request).
 */
@Injectable()
export class ResourcePlannerService {
  constructor(
    private prisma: PrismaService,
    private tickets: TicketsService,
    private activity: ActivityService,
    private notifications: NotificationsService,
  ) {}

  async getTemplate(clientId: string) {
    const { template, timeZone } = await plannerSettings(this.prisma, clientId);
    return { template, columns: buildColumns(template), timeZone };
  }

  async saveTemplate(clientId: string, dto: PlannerTemplateDto) {
    const t: PlannerTemplate = validateTemplate(dto);
    await this.prisma.client.update({
      where: { id: clientId },
      data: {
        plannerDayStart: t.dayStart, plannerDayEnd: t.dayEnd, plannerSlotMinutes: t.slotMinutes,
        plannerBreaks: t.breaks as unknown as object,
      },
    });
    return this.getTemplate(clientId);
  }

  /** Is the actor an assigned agent of this ticket? */
  private async agentOf(ticketId: string | undefined, actorId: string, clientId: string) {
    if (!ticketId) return false;
    return !!(await this.prisma.ticketTechnician.findFirst({ where: { ticketId, userId: actorId, ticket: { clientId } } }));
  }

  async board(actor: PlannerActor, date?: string, ticketId?: string, at?: string) {
    const { template, timeZone } = await plannerSettings(this.prisma, actor.clientId);
    const today = todayIn(timeZone);
    // `at` (an instant — a task's planned start) opens the board on its day.
    const atDay = at && !Number.isNaN(Date.parse(at)) ? zonedDayMinute(new Date(at), timeZone).date : null;
    const day = date && DAY.test(date) ? date : atDay ?? today;
    const from = zonedInstant(day, 0, timeZone);
    const to = zonedInstant(nextDay(day), 0, timeZone);
    const isAdmin = actor.roles.includes('Admin');
    const contextAgent = await this.agentOf(ticketId, actor.id, actor.clientId);

    const [staff, tasks] = await Promise.all([
      this.prisma.user.findMany({
        where: {
          clientId: actor.clientId, customerCompanyId: null, isActive: true,
          userRoles: { none: { role: { name: { in: ['CustomerAdmin', 'Customer'] } } } },
        },
        select: { id: true, name: true, username: true, employeeId: true, department: true, designation: true, photoUrl: true },
      }),
      this.prisma.ticketTask.findMany({
        where: {
          plannedStart: { gte: from, lt: to }, plannedEnd: { not: null },
          status: { not: 'CANCELLED' }, ticket: { clientId: actor.clientId },
        },
        select: {
          id: true, taskNumber: true, title: true, description: true, status: true, assigneeUserId: true,
          plannedStart: true, plannedEnd: true, overrunMinutes: true, createdBy: true, estimatedHours: true,
          ticket: {
            select: {
              id: true, ticketNumber: true, subject: true,
              technicians: { select: { userId: true, user: { select: { name: true, username: true } } } },
            },
          },
        },
        orderBy: { plannedStart: 'asc' },
      }),
    ]);
    staff.sort((a, b) => personName(a).localeCompare(personName(b)));
    const blocks = tasks.map((t) => {
      const s = zonedDayMinute(t.plannedStart!, timeZone);
      const e = zonedDayMinute(t.plannedEnd!, timeZone);
      const agentIds = t.ticket.technicians.map((x) => x.userId);
      const movable = MOVABLE_TASK_STATUSES.includes(t.status) && day >= today;
      return {
        taskId: t.id,
        ticketId: t.ticket.id,
        ticketNumber: t.ticket.ticketNumber,
        subject: t.ticket.subject,
        taskCode: code(t.taskNumber),
        title: t.title,
        description: t.description,
        status: t.status,
        assigneeUserId: t.assigneeUserId,
        estimatedHours: t.estimatedHours,
        start: t.plannedStart,
        end: t.plannedEnd,
        startMinute: s.minute,
        // A block never crosses midnight (it fits one working day).
        endMinute: e.date === s.date ? e.minute : 24 * 60,
        overrunMinutes: t.overrunMinutes,
        agentNames: t.ticket.technicians.map((x) => personName(x.user)).filter(Boolean),
        thisTicket: !!ticketId && t.ticket.id === ticketId,
        canMove: movable && (isAdmin || contextAgent || agentIds.includes(actor.id) || t.createdBy === actor.id),
      };
    });
    return {
      date: day, today, timeZone, template, columns: buildColumns(template),
      canBump: isAdmin || contextAgent,
      staff: staff.map((u) => ({
        id: u.id, name: personName(u), username: u.username, employeeId: u.employeeId,
        department: u.department, designation: u.designation, photoUrl: u.photoUrl,
      })),
      blocks,
    };
  }

  /**
   * Places or moves a task on its assignee's row. A planned task moves only
   * while it is still being worked (Open / In progress) and its ticket is open.
   */
  async plan(actor: PlannerActor, taskId: string, dto: PlanTaskDto) {
    const task = await this.prisma.ticketTask.findFirst({
      where: { id: taskId, ticket: { clientId: actor.clientId } },
      include: {
        ticket: { select: { id: true, ticketNumber: true, ticketStatus: true, technicians: { select: { userId: true } } } },
        techAssistance: { select: { consultantUserId: true } },
      },
    });
    if (!task) throw new NotFoundException('Task not found');
    const isAdmin = actor.roles.includes('Admin');
    const agentIds = task.ticket.technicians.map((x) => x.userId);
    const contextAgent = await this.agentOf(dto.ticketId, actor.id, actor.clientId);
    const may = isAdmin || contextAgent || agentIds.includes(actor.id) || task.createdBy === actor.id
      // A technical assistance task nobody planned yet: its category's lead plans it.
      || (!task.plannedStart && task.techAssistance?.consultantUserId === actor.id);
    if (!may) {
      throw new ForbiddenException("Only an Admin, the ticket's assigned agent or whoever raised the task can move it on the planner");
    }
    if (!MOVABLE_TASK_STATUSES.includes(task.status)) {
      throw new BadRequestException(`${code(task.taskNumber)} is no longer being worked — its slot stays where it was`);
    }
    await this.tickets.assertTicketOpen(task.ticket, actor.clientId, 'planning its tasks');
    if (!task.assigneeUserId) throw new BadRequestException('Assign the task to someone before planning it');
    const { start, end } = await placeTask(this.prisma, {
      clientId: actor.clientId, assigneeUserId: task.assigneeUserId, date: dto.date, startMinute: dto.startMinute,
      estimatedHours: task.estimatedHours, skipTaskId: task.id,
    });
    const was = task.plannedStart;
    const updated = await this.prisma.ticketTask.update({
      where: { id: task.id },
      data: { plannedStart: start, plannedEnd: end },
    });
    const { timeZone } = await plannerSettings(this.prisma, actor.clientId);
    const when = (d: Date, e: Date) => {
      const a = zonedDayMinute(d, timeZone); const b = zonedDayMinute(e, timeZone);
      return `${a.date.split('-').reverse().join('/')} ${hhmm(a.minute)}–${hhmm(b.minute)}`;
    };
    const slot = when(start, end);
    await this.activity.log({
      ticketId: task.ticket.id, actorUserId: actor.id, type: 'TASK_PLANNED',
      summary: was && task.plannedEnd
        ? `${code(task.taskNumber)} "${task.title}" moved on the resource planner: ${when(was, task.plannedEnd)} → ${slot}`
        : `${code(task.taskNumber)} "${task.title}" planned on the resource planner: ${slot}`,
      meta: { taskId: task.id, plannedStart: start, plannedEnd: end },
    });
    // A bump is news to the moved task's people (client request), never to the mover.
    if (was) {
      const actorUser = await this.prisma.user.findUnique({ where: { id: actor.id }, select: { name: true, username: true } });
      const assignee = await this.prisma.user.findUnique({ where: { id: task.assigneeUserId }, select: { name: true, username: true } });
      const recipients = [...agentIds, task.assigneeUserId].filter((id) => id !== actor.id);
      await this.notifications.notifyMany(recipients, {
        clientId: actor.clientId,
        type: 'TASK_REPLANNED',
        title: `${task.ticket.ticketNumber} ${code(task.taskNumber)} moved on the resource planner`,
        body: `${personName(assignee)}'s "${task.title}" is now ${slot} — moved by ${personName(actorUser)}`,
        ticketId: task.ticket.id,
      });
    }
    return { id: updated.id, plannedStart: updated.plannedStart, plannedEnd: updated.plannedEnd };
  }
}
