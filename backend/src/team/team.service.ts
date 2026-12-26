import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { teamBelow, teamTicketWhere, type TeamMember } from '../tickets/team-scope';
import { SETTLED_TASK_STATUSES } from '../tasks/task-status';
import { AWAITING_SAP_LABEL } from '../tickets/ticket-closers';

const FINISHED_TICKET_LABELS = ['resolved', 'closed', 'rejected', 'duplicate', AWAITING_SAP_LABEL];

const num = (v: unknown) => (v == null ? null : Number(v));

/**
 * What a manager's Team screen is built from: the people below them, and the
 * open tickets and tasks held by those people and by the manager. The resource
 * plan, capacity load, timeline and Gantt chart are all worked out from this one
 * payload on screen, so the four can't disagree.
 */
@Injectable()
export class TeamService {
  constructor(private prisma: PrismaService) {}

  async access(clientId: string, userId: string) {
    const [reports, accounts, products] = await Promise.all([
      this.prisma.user.count({ where: { clientId, managerId: userId, customerCompanyId: null } }),
      this.prisma.customerCompany.count({ where: { clientId, accountManagerId: userId } }),
      this.prisma.customerCompanyProduct.count({ where: { productManagerId: userId, customerCompany: { clientId } } }),
    ]);
    // A client's account manager or project manager gets the screen too, for
    // their clients' tickets — whether or not anyone reports to them (client request).
    return { hasTeam: reports > 0, hasClients: accounts + products > 0 };
  }

  /**
   * Every live ticket of the clients this user looks after: all of a client's
   * tickets as its account manager, a client product's as its project manager.
   * `open` (the default) leaves out finished ones; otherwise the newest 1000.
   */
  async clientTickets(clientId: string, userId: string, scope: string | undefined) {
    const [accounts, products] = await Promise.all([
      this.prisma.customerCompany.findMany({ where: { clientId, accountManagerId: userId }, select: { id: true } }),
      this.prisma.customerCompanyProduct.findMany({
        where: { productManagerId: userId, customerCompany: { clientId } },
        select: { customerCompanyId: true, productId: true },
      }),
    ]);
    const accountIds = new Set(accounts.map((a) => a.id));
    const productKeys = new Set(products.map((p) => `${p.customerCompanyId}|${p.productId}`));
    if (!accountIds.size && !productKeys.size) return { tickets: [] };

    const [statuses, priorities] = await Promise.all(
      ['ticketStatus', 'priority'].map((listKey) =>
        this.prisma.picklistOption.findMany({ where: { clientId, listKey }, select: { value: true, label: true } }),
      ),
    );
    const labels = (rows: { value: string; label: string | null }[]) =>
      new Map(rows.map((r) => [r.value, (r.label ?? r.value).trim()]));
    const statusLabel = labels(statuses);
    const priorityLabel = labels(priorities);
    const finished = (status: string) => FINISHED_TICKET_LABELS.includes((statusLabel.get(status) ?? status).toLowerCase());
    const openOnly = scope !== 'all';

    const rows = await this.prisma.ticket.findMany({
      where: {
        clientId,
        approvalStatus: { in: ['NONE', 'APPROVED'] },
        OR: [
          ...(accountIds.size ? [{ customerCompanyId: { in: [...accountIds] } }] : []),
          ...products.map((p) => ({ customerCompanyId: p.customerCompanyId, productId: p.productId })),
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: openOnly ? undefined : 1000,
      select: {
        id: true, ticketNumber: true, subject: true, ticketStatus: true, priority: true,
        createdAt: true, dueDate: true, customerCompanyId: true, productId: true,
        customerCompany: { select: { name: true } },
        technicians: { select: { user: { select: { name: true, username: true } } } },
      },
    });
    const kept = openOnly ? rows.filter((t) => !finished(t.ticketStatus)) : rows;
    const productIds = [...new Set(kept.map((t) => t.productId).filter((id): id is string => !!id))];
    const productNames = new Map(productIds.length
      ? (await this.prisma.product.findMany({ where: { id: { in: productIds }, clientId }, select: { id: true, name: true } }))
          .map((p) => [p.id, p.name] as const)
      : []);
    const now = Date.now();
    return {
      tickets: kept.map((t) => {
        const agent = t.technicians[0]?.user;
        return {
          id: t.id,
          ticketNumber: t.ticketNumber,
          subject: t.subject,
          status: statusLabel.get(t.ticketStatus) ?? t.ticketStatus,
          priority: t.priority ? priorityLabel.get(t.priority) ?? t.priority : null,
          client: t.customerCompany?.name ?? null,
          product: t.productId ? productNames.get(t.productId) ?? null : null,
          agent: agent ? agent.name?.trim() || agent.username : null,
          createdAt: t.createdAt,
          dueDate: t.dueDate,
          overdue: !!t.dueDate && t.dueDate.getTime() < now && !finished(t.ticketStatus),
          // Why it is listed: the whole client (account manager), this product (project manager).
          asAccountManager: accountIds.has(t.customerCompanyId ?? ''),
          asProjectManager: productKeys.has(`${t.customerCompanyId}|${t.productId}`),
        };
      }),
    };
  }

  async overview(clientId: string, userId: string) {
    const [self, below] = await Promise.all([
      this.prisma.user.findFirstOrThrow({
        where: { id: userId, clientId },
        select: {
          id: true, username: true, name: true, employeeId: true, department: true,
          designation: true, isActive: true, managerId: true,
        },
      }),
      teamBelow(this.prisma, clientId, userId),
    ]);
    const members: TeamMember[] = below.length ? [{ ...self, depth: 0 }, ...below] : [];
    const ids = members.map((m) => m.id);
    if (!ids.length) return { members, tickets: [], tasks: [] };

    const [statuses, priorities] = await Promise.all(
      ['ticketStatus', 'priority'].map((listKey) =>
        this.prisma.picklistOption.findMany({ where: { clientId, listKey }, select: { value: true, label: true } }),
      ),
    );
    const labels = (rows: { value: string; label: string | null }[]) =>
      new Map(rows.map((r) => [r.value, (r.label ?? r.value).trim()]));
    const statusLabel = labels(statuses);
    const priorityLabel = labels(priorities);
    const open = (status: string) =>
      !FINISHED_TICKET_LABELS.includes((statusLabel.get(status) ?? status).toLowerCase());

    const rows = (
      await this.prisma.ticket.findMany({
        where: { clientId, AND: [teamTicketWhere(ids)] },
        orderBy: { createdAt: 'desc' },
        select: {
          id: true, ticketNumber: true, subject: true, ticketStatus: true, priority: true,
          createdAt: true, dueDate: true, estimatedHours: true,
          customerCompany: { select: { name: true } },
          technicians: { select: { userId: true } },
        },
      })
    ).filter((t) => open(t.ticketStatus));
    const ticketIds = rows.map((t) => t.id);

    // Every task of those tickets: a ticket's own remaining effort is its estimate
    // less what its tasks were estimated at, finished ones included.
    const [allTasks, logs] = await Promise.all([
      this.prisma.ticketTask.findMany({
        where: { ticketId: { in: ticketIds } },
        orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true, ticketId: true, taskNumber: true, title: true, assigneeUserId: true,
          status: true, createdAt: true, dueDate: true, estimatedHours: true,
        },
      }),
      this.prisma.ticketWorklog.groupBy({
        by: ['ticketId', 'taskId'],
        where: { ticketId: { in: ticketIds } },
        _sum: { hours: true },
      }),
    ]);
    const taskLogged = new Map<string, number>();
    const ticketLogged = new Map<string, number>();
    for (const l of logs) {
      const hours = Number(l._sum.hours ?? 0);
      if (l.taskId) taskLogged.set(l.taskId, hours);
      else ticketLogged.set(l.ticketId, hours);
    }
    const taskEstimates = new Map<string, number>();
    for (const t of allTasks) {
      taskEstimates.set(t.ticketId, (taskEstimates.get(t.ticketId) ?? 0) + Number(t.estimatedHours ?? 0));
    }

    const mine = new Set(ids);
    const tickets = rows.map((t) => {
      const estimate = num(t.estimatedHours);
      return {
        id: t.id,
        ticketNumber: t.ticketNumber,
        subject: t.subject,
        status: statusLabel.get(t.ticketStatus) ?? t.ticketStatus,
        priority: t.priority ? priorityLabel.get(t.priority) ?? t.priority : null,
        client: t.customerCompany?.name ?? null,
        assigneeId: t.technicians[0]?.userId ?? null,
        createdAt: t.createdAt,
        dueDate: t.dueDate,
        estimatedHours: estimate,
        remainingHours: estimate == null
          ? null
          : Math.max(0, estimate - (taskEstimates.get(t.id) ?? 0) - (ticketLogged.get(t.id) ?? 0)),
      };
    });

    // Resolved tasks are settled as work: they only wait for their judge.
    const finished = new Set([...SETTLED_TASK_STATUSES, 'RESOLVED']);
    const tasks = allTasks
      .filter((t) => t.assigneeUserId && mine.has(t.assigneeUserId) && !finished.has(t.status))
      .map((t) => {
        const estimate = num(t.estimatedHours);
        return {
          id: t.id,
          ticketId: t.ticketId,
          taskNumber: t.taskNumber,
          title: t.title,
          status: t.status,
          assigneeId: t.assigneeUserId!,
          createdAt: t.createdAt,
          dueDate: t.dueDate,
          estimatedHours: estimate,
          remainingHours: estimate == null ? null : Math.max(0, estimate - (taskLogged.get(t.id) ?? 0)),
        };
      });

    return { members, tickets, tasks };
  }
}
