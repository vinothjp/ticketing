import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TicketsService, TicketViewer } from '../tickets/tickets.service';
import { ActivityService } from '../activity/activity.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  applicableCategories, categoryLabels, categoryTeam, functionalPool, techAssistanceEnabled, technicalTaskTeam,
  TECH_COMPLETED, TECH_OPEN, isFunctionalOwner,
} from '../tickets/tech-assistance';
import { COMPLETED_TASK_STATUS, SETTLED_TASK_STATUSES } from './task-status';

type Person = { id: string; username: string; name: string | null };

/**
 * Technical assistance on a ticket (client request). The ticket's functional
 * owner marks it needed per category and names a technical (secondary)
 * consultant; that consultant raises the tasks, closes the completed ones and
 * marks the category completed. Every category must be completed before the
 * ticket can be resolved; the owner may reopen one for rework.
 */
@Injectable()
export class TechAssistanceService {
  constructor(
    private prisma: PrismaService,
    private tickets: TicketsService,
    private activity: ActivityService,
    private notifications: NotificationsService,
  ) {}

  async list(ticketId: string, clientId: string, viewer: TicketViewer) {
    const ticket = await this.tickets.findOne(ticketId, clientId, viewer);
    const enabled = await techAssistanceEnabled(this.prisma, clientId);
    const [entries, labels, allLabels, allowed] = await Promise.all([
      this.prisma.ticketTechAssistance.findMany({
        where: { ticketId },
        orderBy: { requestedAt: 'asc' },
        include: { tasks: { select: { status: true, reviewedAt: true, title: true }, orderBy: { createdAt: 'asc' } } },
      }),
      categoryLabels(this.prisma, clientId),
      categoryLabels(this.prisma, clientId, true),
      applicableCategories(this.prisma, clientId, ticket),
    ]);
    const isAdmin = viewer.roles.includes('Admin');
    const isOwner = await isFunctionalOwner(this.prisma, clientId, ticket, viewer.id);

    const applicable = enabled ? [...labels.keys()].filter((v) => allowed.includes(v)) : [];
    const categoryIds = new Map<string, string[]>();
    for (const value of applicable) categoryIds.set(value, await categoryTeam(this.prisma, clientId, ticket, value));
    const taskIds = new Map<string, string[]>();
    for (const e of entries) {
      const team = await technicalTaskTeam(this.prisma, clientId, ticket, e.category);
      taskIds.set(e.id, [...new Set([e.consultantUserId, ...team])]);
    }
    const functionalIds = enabled ? await functionalPool(this.prisma, clientId, ticket) : [];

    const everyone = [
      ...functionalIds, ...[...categoryIds.values()].flat(), ...[...taskIds.values()].flat(),
    ];
    const users: Person[] = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(everyone)] } },
      select: { id: true, username: true, name: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    const people = (ids: string[]) => ids.map((id) => byId.get(id)).filter((u): u is Person => !!u);

    return {
      enabled,
      canRequest: enabled && (isAdmin || isOwner),
      // The box shows only to whom it belongs: the functional lead, the ticket's
      // agent and Admins — not the technical lead or their consultants.
      canManage: isAdmin || isOwner,
      categories: applicable.map((value) => ({
        value, label: labels.get(value)!, team: people(categoryIds.get(value) ?? []),
      })),
      functionalTeam: people(functionalIds),
      entries: entries.map(({ tasks, ...e }) => {
        const consultant = byId.get(e.consultantUserId);
        return {
          ...e,
          label: allLabels.get(e.category) ?? e.category,
          consultantName: consultant ? consultant.name?.trim() || consultant.username : null,
          canWork: isAdmin || e.consultantUserId === viewer.id,
          taskTeam: people(taskIds.get(e.id) ?? []),
          taskCount: tasks.length,
          openTasks: tasks.filter((t) => !SETTLED_TASK_STATUSES.includes(t.status as never)).length,
          unclosedTasks: tasks.filter((t) => t.status === COMPLETED_TASK_STATUS && !t.reviewedAt).length,
          // The dialog names the current task on the row (client request): the
          // newest still-open one, else the newest of all.
          currentTask: (() => {
            const open = tasks.filter((t) => !SETTLED_TASK_STATUSES.includes(t.status as never));
            const t = (open.length ? open : tasks).at(-1);
            return t ? { title: t.title, status: t.status } : null;
          })(),
        };
      }),
    };
  }

  /** The owner's side: the ticket's own consultant or an Admin, on a live, open ticket. */
  private async openTicket(ticketId: string, clientId: string, viewer: TicketViewer) {
    const ticket = await this.tickets.findOne(ticketId, clientId, viewer);
    this.tickets.assertNotHeld(ticket);
    await this.tickets.assertTicketOpen(ticket, clientId, 'changing its technical assistance');
    return ticket;
  }

  /**
   * The Technical assistance box belongs to the ticket's functional side — the
   * holder now, the functional head and Admins (client request) — never to the
   * technical lead or their consultants, who work from the Tasks tab.
   */
  private async assertOwner(
    clientId: string,
    ticket: { id: string; customerCompanyId: string | null; productId: string | null; moduleId: string | null },
    viewer: TicketViewer,
  ) {
    if (viewer.roles.includes('Admin') || (await isFunctionalOwner(this.prisma, clientId, ticket, viewer.id))) return;
    throw new ForbiddenException("Only the ticket's functional lead, its agent or an Admin can do this");
  }

  private async entry(ticketId: string, id: string) {
    const row = await this.prisma.ticketTechAssistance.findFirst({ where: { id, ticketId } });
    if (!row) throw new NotFoundException('Technical assistance not found on this ticket');
    return row;
  }

  private async assertInTeam(
    clientId: string,
    ticket: { customerCompanyId: string | null; productId: string | null; moduleId: string | null },
    category: string, userId: string,
  ) {
    const team = await categoryTeam(this.prisma, clientId, ticket, category);
    if (!team.includes(userId)) {
      throw new BadRequestException('Pick one of the technical consultants set up for this category');
    }
  }

  private async label(clientId: string, category: string) {
    return (await categoryLabels(this.prisma, clientId, true)).get(category) ?? category;
  }

  /**
   * Tick a category on a ticket. It goes to the category's lead — the first
   * (starred) technical consultant on the client's product page, else the
   * Products screen's — never to someone the requester picks (client request).
   * The lead hands its tasks on to their consultants or does them.
   */
  async request(ticketId: string, clientId: string, category: string, viewer: TicketViewer) {
    const ticket = await this.openTicket(ticketId, clientId, viewer);
    await this.assertOwner(clientId, ticket, viewer);
    if (!(await techAssistanceEnabled(this.prisma, clientId))) {
      throw new BadRequestException('Technical assistance categories are switched off');
    }
    const applicable = await applicableCategories(this.prisma, clientId, ticket);
    const labels = await categoryLabels(this.prisma, clientId);
    if (!applicable.includes(category) || !labels.has(category)) {
      throw new BadRequestException(ticket.customerCompanyId
        ? "That category is not ticked for this client's product"
        : "That category does not apply to this ticket's product");
    }
    const [consultantUserId] = await categoryTeam(this.prisma, clientId, ticket, category);
    if (!consultantUserId) throw new BadRequestException('No technical consultant is set up for this category on the product');
    if (await this.prisma.ticketTechAssistance.findFirst({ where: { ticketId, category } })) {
      throw new BadRequestException('That category is already on this ticket — reopen it instead');
    }
    const row = await this.prisma.ticketTechAssistance.create({
      data: { ticketId, category, consultantUserId, requestedById: viewer.id },
    });
    await this.activity.log({
      ticketId, actorUserId: viewer.id, type: 'TECH_ASSISTANCE_REQUESTED',
      summary: `Technical assistance requested: ${labels.get(category)}`,
    });
    await this.tickets.announceTechAssistance(clientId, ticketId, {
      userId: consultantUserId, category: labels.get(category)!, actorId: viewer.id,
    });
    return row;
  }

  /** Hand an open category to another of its technical consultants. */
  async reassign(ticketId: string, id: string, clientId: string, consultantUserId: string, viewer: TicketViewer) {
    const ticket = await this.openTicket(ticketId, clientId, viewer);
    await this.assertOwner(clientId, ticket, viewer);
    const row = await this.entry(ticketId, id);
    if (row.status === TECH_COMPLETED) throw new BadRequestException('Reopen this category first');
    if (row.consultantUserId === consultantUserId) return row;
    await this.assertInTeam(clientId, ticket, row.category, consultantUserId);
    const updated = await this.prisma.ticketTechAssistance.update({ where: { id }, data: { consultantUserId } });
    const label = await this.label(clientId, row.category);
    await this.activity.log({
      ticketId, actorUserId: viewer.id, type: 'TECH_ASSISTANCE_REQUESTED',
      summary: `Technical assistance (${label}) handed to another consultant`,
    });
    await this.tickets.announceTechAssistance(clientId, ticketId, { userId: consultantUserId, category: label, actorId: viewer.id });
    return updated;
  }

  /** Withdraw a category nobody has raised work under. */
  async remove(ticketId: string, id: string, clientId: string, viewer: TicketViewer) {
    const ticket = await this.openTicket(ticketId, clientId, viewer);
    await this.assertOwner(clientId, ticket, viewer);
    const row = await this.entry(ticketId, id);
    if (await this.prisma.ticketTask.count({ where: { techAssistanceId: id } })) {
      throw new BadRequestException('This category has tasks — mark it completed once they are closed');
    }
    await this.prisma.ticketTechAssistance.delete({ where: { id } });
    await this.activity.log({
      ticketId, actorUserId: viewer.id, type: 'TECH_ASSISTANCE_WITHDRAWN',
      summary: `Technical assistance withdrawn: ${await this.label(clientId, row.category)}`,
    });
    return { message: 'Removed' };
  }

  /** The category's consultant (or an Admin) declares it done, once every task is closed. */
  async complete(ticketId: string, id: string, clientId: string, viewer: TicketViewer) {
    const ticket = await this.openTicket(ticketId, clientId, viewer);
    const row = await this.entry(ticketId, id);
    if (!viewer.roles.includes('Admin') && row.consultantUserId !== viewer.id) {
      throw new ForbiddenException("Only the category's technical consultant or an Admin can mark it completed");
    }
    if (row.status === TECH_COMPLETED) return row;
    const tasks = await this.prisma.ticketTask.findMany({
      where: { techAssistanceId: id }, select: { status: true, reviewedAt: true },
    });
    if (!tasks.length) throw new BadRequestException('Add a task for this category before marking it completed');
    if (tasks.some((t) => !SETTLED_TASK_STATUSES.includes(t.status as never))) {
      throw new BadRequestException('Some tasks of this category are still open');
    }
    if (tasks.some((t) => t.status === COMPLETED_TASK_STATUS && !t.reviewedAt)) {
      throw new BadRequestException('Review and close the completed tasks first');
    }
    const updated = await this.prisma.ticketTechAssistance.update({
      where: { id }, data: { status: TECH_COMPLETED, completedById: viewer.id, completedAt: new Date() },
    });
    const label = await this.label(clientId, row.category);
    await this.activity.log({
      ticketId, actorUserId: viewer.id, type: 'TECH_ASSISTANCE_COMPLETED',
      summary: `Technical assistance completed: ${label}`,
    });
    await this.notifications.notifyMany(
      ticket.technicians.map((t) => t.user.id).filter((uid) => uid !== viewer.id),
      {
        clientId, ticketId, type: 'TECH_ASSISTANCE_COMPLETED', title: 'Technical assistance completed',
        body: `${label} on ${ticket.ticketNumber} — ${ticket.subject}`, link: `/tickets/${ticketId}?tab=tasks`,
      },
    );
    return updated;
  }

  /** The owner sends a completed category back for rework, to the same consultant unless another is picked. */
  async reopen(
    ticketId: string, id: string, clientId: string,
    dto: { note: string; consultantUserId?: string }, viewer: TicketViewer,
  ) {
    const ticket = await this.openTicket(ticketId, clientId, viewer);
    await this.assertOwner(clientId, ticket, viewer);
    const row = await this.entry(ticketId, id);
    if (row.status !== TECH_COMPLETED) throw new BadRequestException('This category is not completed');
    const note = dto.note?.trim();
    if (!note) throw new BadRequestException('Say what has to be reworked');
    const consultantUserId = dto.consultantUserId || row.consultantUserId;
    if (consultantUserId !== row.consultantUserId) await this.assertInTeam(clientId, ticket, row.category, consultantUserId);
    const updated = await this.prisma.ticketTechAssistance.update({
      where: { id },
      data: {
        status: TECH_OPEN, consultantUserId, completedById: null, completedAt: null,
        reopenCount: { increment: 1 }, reopenNote: note,
      },
    });
    const label = await this.label(clientId, row.category);
    await this.activity.log({
      ticketId, actorUserId: viewer.id, type: 'TECH_ASSISTANCE_REOPENED',
      summary: `Technical assistance reopened: ${label} — ${note}`,
    });
    await this.tickets.announceTechAssistance(clientId, ticketId, {
      userId: consultantUserId, category: label, actorId: viewer.id, note,
    });
    return updated;
  }
}
