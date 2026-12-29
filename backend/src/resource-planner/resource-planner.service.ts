import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TicketsService } from '../tickets/tickets.service';
import { ActivityService } from '../activity/activity.service';
import { NotificationsService } from '../notifications/notifications.service';
import { TasksService } from '../tasks/tasks.service';
import {
  activeStaff, applicableCategories, categoryLabels, customerPlannerPool, functionalHead, isFunctionalOwner, leadsTicketCategory, plannerPool,
  techAssistanceEnabled, techRoster, type TechRosterRow, type TicketScope,
} from '../tickets/tech-assistance';
import { plannerTicketWhere } from './planner-scope';
import {
  MOVABLE_TASK_STATUSES, buildColumns, hoursText, nextDay, plannedMinutes, readSegments, segmentsText, todayIn,
  validateTemplate, zonedDayMinute, zonedInstant, type PlannerTemplate,
} from './planner-rules';
import { placeTask, plannerSettings } from './planner-placement';
import { taskBellText } from '../tasks/task-status';
import type { PlanTaskDto, PlannerTemplateDto } from './dto/planner.dto';

export type PlannerActor = { id: string; clientId: string; roles: string[] };

const code = (n: number | null) => (n ? `T-${String(n).padStart(3, '0')}` : 'Task');
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const personName = (u: { name: string | null; username: string } | null | undefined) => (u ? u.name?.trim() || u.username : '');

/**
 * The Resource planner (client request): every active staff member as a row,
 * the Organization template's slots as columns, each planned ticket task as a
 * block (one piece per stretch — work stops for breaks and runs on into the
 * next day). Internal staff only (`StaffGuard`). Blocks are moved, stretched
 * and dropped on another row (a reassignment) by an Admin, any agent of the
 * block's ticket, the agent of the ticket the planner was opened from, or
 * whoever raised the task — never by the assignee themselves unless they are
 * the ticket's agent — and a change bells the task's ticket agents and its
 * assignees, old and new (client request).
 */
@Injectable()
export class ResourcePlannerService {
  constructor(
    private prisma: PrismaService,
    private tickets: TicketsService,
    private activity: ActivityService,
    private notifications: NotificationsService,
    private tasks: TasksService,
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

  /**
   * The tickets (of those given) whose task blocks the actor rearranges as the
   * people who run it (client request): its assigned agent, its functional lead
   * (the client product's primary functional consultant), its client product's
   * project manager and its client's account manager.
   */
  private async runTickets(ticketIds: (string | undefined | null)[], actor: PlannerActor): Promise<Set<string>> {
    const ids = [...new Set(ticketIds.filter((x): x is string => !!x))];
    const out = new Set<string>();
    if (!ids.length) return out;
    const [tickets, managed] = await Promise.all([
      this.prisma.ticket.findMany({
        where: { id: { in: ids }, clientId: actor.clientId },
        select: {
          id: true, customerCompanyId: true, productId: true, moduleId: true,
          customerCompany: { select: { accountManagerId: true } },
          technicians: { select: { userId: true } },
        },
      }),
      this.prisma.customerCompanyProduct.findMany({
        where: { productManagerId: actor.id, customerCompany: { clientId: actor.clientId } },
        select: { customerCompanyId: true, productId: true },
      }),
    ]);
    for (const t of tickets) {
      if (t.technicians.some((x) => x.userId === actor.id)
        || t.customerCompany?.accountManagerId === actor.id
        || managed.some((m) => m.customerCompanyId === t.customerCompanyId && m.productId === t.productId)
        || (await functionalHead(this.prisma, actor.clientId, t)) === actor.id) out.add(t.id);
    }
    return out;
  }

  /**
   * The technical lead of a task, for the planner's rights: its category's lead,
   * or — a Tech-labelled task a lead raised from the Tasks tab — whoever raised it.
   * Null for a functional task.
   */
  private leadOf(t: {
    techAssistance?: { consultantUserId: string } | null; technicalAssistance: boolean; createdBy: string | null;
  }) {
    return t.techAssistance?.consultantUserId ?? (t.technicalAssistance ? t.createdBy : null);
  }

  /**
   * Who may change a task's block (client request): an Admin, whoever runs its
   * ticket (`runTickets` — agent, functional lead, project manager, account
   * manager), whoever runs the ticket the planner was opened from, or whoever
   * raised it — but never its own assignee once it is placed, unless they run
   * that ticket (time given to the work is given by someone else).
   * Returns the reason when refused.
   */
  private refusal(
    actor: PlannerActor, t: { assigneeUserId: string | null; createdBy: string | null; plannedStart: Date | null },
    runs: boolean, contextAgent: boolean, techLead?: string | null,
  ): string | null {
    const isAdmin = actor.roles.includes('Admin');
    if (isAdmin) return null;
    // A technical task's lead (client request) moves, stretches and hands on its
    // block — their own included — as the ticket's agent does a functional one.
    // Only their technical tasks: a functional task's block stays closed to them.
    if (techLead && techLead === actor.id) return null;
    if (t.plannedStart && t.assigneeUserId === actor.id && !runs) {
      return "You can't move or stretch your own block — ask the ticket's agent, its functional lead or an Admin";
    }
    if (runs || contextAgent || t.createdBy === actor.id) return null;
    return "Only an Admin, the ticket's agent, functional lead, project manager or account manager, or whoever raised the task can move it on the planner";
  }

  async board(
    actor: PlannerActor, date?: string, ticketId?: string, at?: string,
    // From the Tickets list (client request): the rows narrowed to a customer's consultants.
    customerCompanyId?: string, moduleId?: string,
    // The Tickets list's planner with no customer picked: a non-Admin's rows are their world (`mineRows`).
    mine?: boolean,
    // "Assign to technical team" (client request): the technical roster as rows.
    tech?: boolean, category?: string | null,
  ) {
    const { template, timeZone } = await plannerSettings(this.prisma, actor.clientId);
    const today = todayIn(timeZone);
    // `at` (an instant — a task's planned start) opens the board on its day.
    const atDay = at && !Number.isNaN(Date.parse(at)) ? zonedDayMinute(new Date(at), timeZone).date : null;
    const day = date && DAY.test(date) ? date : atDay ?? today;
    const from = zonedInstant(day, 0, timeZone);
    const to = zonedInstant(nextDay(day), 0, timeZone);
    const contextAgent = (await this.runTickets([ticketId], actor)).size > 0;
    // Opened from a ticket, the rows are the people its tasks may go to (client
    // request): the client's consultants on that product and its defaults.
    const context = ticketId
      ? await this.prisma.ticket.findFirst({
          where: { id: ticketId, clientId: actor.clientId },
          select: { id: true, productId: true, moduleId: true, customerCompanyId: true },
        })
      : null;
    const techOn = await techAssistanceEnabled(this.prisma, actor.clientId);
    const isAdmin = actor.roles.includes('Admin');
    // The box (client request): the ticket's functional side and Admins, with the switch on.
    let techBox: { canAssign: boolean; categories: { value: string; label: string }[] } | null = null;
    let roster: TechRosterRow[] | null = null;
    if (techOn && (context || customerCompanyId)) {
      const scopes: TicketScope[] = context
        ? [context]
        : (await this.prisma.customerCompanyProduct.findMany({
            where: { customerCompanyId: customerCompanyId!, customerCompany: { clientId: actor.clientId } },
            select: { productId: true },
          })).map((p) => ({ customerCompanyId: customerCompanyId!, productId: p.productId, moduleId: null }));
      const labels = await categoryLabels(this.prisma, actor.clientId, true);
      const values = new Set<string>();
      for (const sc of scopes) for (const c of await applicableCategories(this.prisma, actor.clientId, sc)) values.add(c);
      techBox = {
        canAssign: isAdmin || !context || (await isFunctionalOwner(this.prisma, actor.clientId, context, actor.id)),
        categories: [...labels.entries()].filter(([v]) => values.has(v)).map(([value, label]) => ({ value, label })),
      };
      // A category's lead gets the roster too when a technical task is re-planned (their team as rows).
      const leads = !techBox.canAssign && !!context && (await leadsTicketCategory(this.prisma, context.id, actor.id));
      if (tech && (techBox.canAssign || leads)) roster = await techRoster(this.prisma, actor.clientId, scopes, category);
    }
    const eligibleIds = roster
      ? roster.map((r) => r.userId)
      : context
      ? await plannerPool(this.prisma, actor.clientId, context)
      : customerCompanyId
        ? await customerPlannerPool(this.prisma, actor.clientId, customerCompanyId, moduleId || null)
        : mine && !actor.roles.includes('Admin')
          ? await this.mineRows(actor)
          : null;

    const [staff, tasks] = await Promise.all([
      this.prisma.user.findMany({
        where: {
          clientId: actor.clientId, customerCompanyId: null, isActive: true,
          userRoles: { none: { role: { name: { in: ['CustomerAdmin', 'Customer'] } } } },
        },
        select: { id: true, name: true, username: true, employeeId: true, department: true, designation: true, photoUrl: true, managerId: true },
      }),
      // Every task with any stretch on this day — a long one started earlier included.
      this.prisma.ticketTask.findMany({
        where: {
          plannedStart: { lt: to }, plannedEnd: { gt: from },
          status: { not: 'CANCELLED' }, ticket: { clientId: actor.clientId },
        },
        select: {
          id: true, taskNumber: true, title: true, description: true, status: true, assigneeUserId: true,
          plannedStart: true, plannedEnd: true, plannedMinutes: true, plannedSegments: true,
          overrunMinutes: true, createdBy: true, estimatedHours: true, technicalAssistance: true,
          techAssistance: { select: { consultantUserId: true } },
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
    const runs = await this.runTickets(tasks.map((t) => t.ticket.id), actor);
    const blocks = tasks.flatMap((t) => {
      const segs = readSegments(t.plannedSegments, t.plannedStart, t.plannedEnd, timeZone);
      const pieces = segs.filter((g) => g.date === day).map((g) => ({ from: g.from, to: g.to }));
      if (!pieces.length) return [];
      const first = segs[0]; const last = segs[segs.length - 1];
      const minutes = t.plannedMinutes ?? segs.reduce((n, g) => n + g.to - g.from, 0);
      const agentIds = t.ticket.technicians.map((x) => x.userId);
      const movable = MOVABLE_TASK_STATUSES.includes(t.status);
      const why = this.refusal(actor, t, runs.has(t.ticket.id), contextAgent, this.leadOf(t));
      return [{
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
        startDate: first.date,
        startMinute: first.from,
        minutes,
        // Working minutes laid on days before this one — what a stretch on this day adds to.
        minutesBefore: segs.filter((g) => g.date < day).reduce((n, g) => n + g.to - g.from, 0),
        pieces,
        continuesBefore: first.date < day,
        continuesAfter: last.date > day,
        when: segmentsText(segs),
        overrunMinutes: t.overrunMinutes,
        agentNames: t.ticket.technicians.map((x) => personName(x.user)).filter(Boolean),
        thisTicket: !!ticketId && t.ticket.id === ticketId,
        technical: !!t.techAssistance || t.technicalAssistance,
        // Moving re-places its start (not on a past day); stretching keeps it.
        canMove: movable && !why && first.date >= today,
        canResize: movable && !why && last.date >= today,
        lockedReason: !movable ? 'No longer being worked — its slot stays where it was' : why,
      }];
    });
    return {
      date: day, today, timeZone, template, columns: buildColumns(template),
      canBump: actor.roles.includes('Admin') || contextAgent,
      eligibleIds,
      techEnabled: techOn,
      // Who is looking (the Reporting manager filter: an Admin gets every manager, anyone else their own line).
      viewer: { id: actor.id, isAdmin },
      techBox,
      roster,
      staff: staff.map((u) => ({
        id: u.id, name: personName(u), username: u.username, employeeId: u.employeeId,
        department: u.department, designation: u.designation, photoUrl: u.photoUrl,
        // The Employee Master's reporting manager — the planner's Reporting manager filter.
        managerId: u.managerId,
      })),
      blocks,
    };
  }

  /**
   * A non-Admin's rows on the Tickets list's planner before a customer is
   * picked (client request): the consultants and default consultants of the
   * clients of the tickets they plan, their team (a Manager), and themselves.
   */
  private async mineRows(actor: PlannerActor): Promise<string[]> {
    const { where, team } = await plannerTicketWhere(this.prisma, actor.clientId, actor.id);
    const settled = await this.tickets.settledStatusValues(actor.clientId);
    const tickets = await this.prisma.ticket.findMany({
      where: { clientId: actor.clientId, ticketStatus: { notIn: settled }, approvalStatus: { in: ['NONE', 'APPROVED'] }, ...where },
      select: { customerCompanyId: true },
      distinct: ['customerCompanyId'],
    });
    const customers = tickets.map((t) => t.customerCompanyId).filter((x): x is string => !!x);
    const rows = customers.length
      ? await this.prisma.customerConsultant.findMany({
          where: { clientId: actor.clientId, customerCompanyId: { in: customers } }, select: { userId: true },
        })
      : [];
    return activeStaff(this.prisma, actor.clientId, [actor.id, ...team, ...rows.map((r) => r.userId)]);
  }

  /**
   * The open tickets the Tickets list's planner offers (client request): not
   * finished (Resolved, Closed, Rejected, Duplicate, Awaiting from SAP) and not
   * held for approval — every one for an Admin; for anyone else the ones they
   * plan: theirs as agent or functional lead, their clients' as account manager,
   * their client products' as project manager, their team's as a Manager
   * (`plannerTicketWhere`). Each carries the people its tasks may go to: the
   * client's consultants on its product and the client's defaults (null = the
   * server decides — an internal ticket, or one with no product).
   */
  async openTickets(actor: PlannerActor) {
    const clientId = actor.clientId;
    const settled = await this.tickets.settledStatusValues(clientId);
    const isAdmin = actor.roles.includes('Admin');
    const tickets = await this.prisma.ticket.findMany({
      where: {
        clientId,
        ticketStatus: { notIn: settled },
        approvalStatus: { in: ['NONE', 'APPROVED'] },
        // Not an Admin: their tickets, their clients' and their team's (`plannerTicketWhere`).
        ...(!isAdmin && (await plannerTicketWhere(this.prisma, clientId, actor.id)).where),
      },
      select: {
        id: true, ticketNumber: true, subject: true, description: true, priority: true, ticketStatus: true,
        customerCompanyId: true, productId: true, moduleId: true,
        customerCompany: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 1000,
    });
    const ids = (key: 'productId' | 'moduleId' | 'customerCompanyId') =>
      [...new Set(tickets.map((t) => t[key]).filter((x): x is string => !!x))];
    const [products, modules, options, consultants] = await Promise.all([
      this.prisma.product.findMany({ where: { id: { in: ids('productId') } }, select: { id: true, name: true } }),
      this.prisma.productModule.findMany({ where: { id: { in: ids('moduleId') } }, select: { id: true, name: true } }),
      this.prisma.picklistOption.findMany({
        where: { clientId, listKey: { in: ['ticketStatus', 'priority'] } },
        select: { listKey: true, value: true, label: true },
      }),
      this.prisma.customerConsultant.findMany({
        where: { clientId, customerCompanyId: { in: ids('customerCompanyId') } },
        select: { customerCompanyId: true, productId: true, moduleId: true, userId: true },
      }),
    ]);
    const active = new Set(await activeStaff(this.prisma, clientId, consultants.map((c) => c.userId)));
    // Each ticket's technical assistance categories (client request: the drop's
    // category is picked from them), worked out once per client product.
    const techCats = new Map<string, string[]>();
    if (await techAssistanceEnabled(this.prisma, clientId)) {
      for (const t of tickets) {
        const key = `${t.customerCompanyId ?? ''}|${t.productId ?? ''}`;
        if (!t.productId || techCats.has(key)) continue;
        techCats.set(key, await applicableCategories(this.prisma, clientId, t));
      }
    }
    const catLabels = techCats.size ? await categoryLabels(this.prisma, clientId, true) : new Map<string, string>();
    const nameOf = new Map([...products, ...modules].map((x) => [x.id, x.name]));
    const label = (listKey: string, v: string | null) =>
      (v && options.find((o) => o.listKey === listKey && o.value === v)?.label) || v || '';
    return tickets.map((t) => ({
      id: t.id,
      ticketNumber: t.ticketNumber,
      subject: t.subject,
      description: t.description.length > 400 ? `${t.description.slice(0, 400)}…` : t.description,
      priority: label('priority', t.priority),
      status: label('ticketStatus', t.ticketStatus),
      customerCompanyId: t.customerCompanyId,
      customerName: t.customerCompany?.name ?? null,
      productId: t.productId,
      productName: t.productId ? nameOf.get(t.productId) ?? null : null,
      moduleId: t.moduleId,
      moduleName: t.moduleId ? nameOf.get(t.moduleId) ?? null : null,
      techCategories: (techCats.get(`${t.customerCompanyId ?? ''}|${t.productId ?? ''}`) ?? [])
        .map((value) => ({ value, label: catLabels.get(value) ?? value })),
      eligibleIds: t.customerCompanyId && t.productId
        ? [...new Set(consultants
          .filter((c) => c.customerCompanyId === t.customerCompanyId
            && (c.productId === t.productId || (!c.productId && !c.moduleId)) && active.has(c.userId))
          .map((c) => c.userId))]
        : null,
    }));
  }

  /**
   * Places, moves, stretches or shortens a task's block — and, dropped on
   * another employee's row, hands it to them (the task's own reassignment
   * rules apply). Only while it is being worked (Open / In progress) and its
   * ticket is open.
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
    const agentIds = task.ticket.technicians.map((x) => x.userId);
    const runs = await this.runTickets([task.ticket.id, dto.ticketId], actor);
    const contextAgent = !!dto.ticketId && runs.has(dto.ticketId);
    // A technical task: its lead too (client request).
    const why = this.refusal(actor, task, runs.has(task.ticket.id), contextAgent, this.leadOf(task));
    if (why) throw new ForbiddenException(why);
    if (!MOVABLE_TASK_STATUSES.includes(task.status)) {
      throw new BadRequestException(`${code(task.taskNumber)} is no longer being worked — its slot stays where it was`);
    }
    await this.tickets.assertTicketOpen(task.ticket, actor.clientId, 'planning its tasks');
    if (!task.assigneeUserId) throw new BadRequestException('Assign the task to someone before planning it');
    const { timeZone } = await plannerSettings(this.prisma, actor.clientId);
    const oldSegs = readSegments(task.plannedSegments, task.plannedStart, task.plannedEnd, timeZone);
    const oldMinutes = task.plannedMinutes ?? (oldSegs.length ? oldSegs.reduce((n, g) => n + g.to - g.from, 0) : null);
    const minutes = dto.minutes ?? oldMinutes ?? plannedMinutes(task.estimatedHours);
    if (!minutes) throw new BadRequestException('Stretch the block to the time the task needs');
    const newAssignee = dto.assigneeUserId && dto.assigneeUserId !== task.assigneeUserId ? dto.assigneeUserId : null;
    if (newAssignee) {
      const ok = await this.prisma.user.findFirst({
        where: { id: newAssignee, clientId: actor.clientId, customerCompanyId: null, isActive: true }, select: { id: true },
      });
      if (!ok) throw new BadRequestException('Tasks go to active staff only');
    }
    const sameStart = !!oldSegs.length && oldSegs[0].date === dto.date && oldSegs[0].from === dto.startMinute;
    // Checked before anything is written: a refused place leaves the task as it was.
    const placed = await placeTask(this.prisma, {
      clientId: actor.clientId, assigneeUserId: newAssignee ?? task.assigneeUserId,
      date: dto.date, startMinute: dto.startMinute, minutes, skipTaskId: task.id,
      keepStart: sameStart && !newAssignee,
    });
    // Another row = a reassignment, through the task's own rules (its judge
    // alone, someone who may hold it) — and the task-assigned notice.
    if (newAssignee) {
      try {
        await this.tasks.update(
          task.ticket.id, task.id, actor.clientId, { assigneeUserId: newAssignee }, actor.id,
          { id: actor.id, roles: actor.roles }, { keepSlot: true },
        );
      } catch (e) {
        // Someone who can't open the task's ticket (an agent bumping another
        // ticket's block) may move it along its row, never hand it on.
        if (e instanceof NotFoundException) {
          throw new ForbiddenException(`Only ${task.ticket.ticketNumber}'s agent or an Admin can give ${code(task.taskNumber)} to someone else — move it along its own row instead`);
        }
        throw e;
      }
    }
    const updated = await this.prisma.ticketTask.update({
      where: { id: task.id },
      data: {
        plannedStart: placed.start, plannedEnd: placed.end,
        plannedMinutes: placed.minutes, plannedSegments: placed.segments as unknown as object,
      },
    });
    const was = oldSegs.length ? segmentsText(oldSegs) : null;
    const people = await this.prisma.user.findMany({
      where: { id: { in: [actor.id, task.assigneeUserId, ...(newAssignee ? [newAssignee] : [])] } },
      select: { id: true, name: true, username: true },
    });
    const nameOf = (id: string) => personName(people.find((u) => u.id === id));
    const what = newAssignee
      ? `moved from ${nameOf(task.assigneeUserId)} to ${nameOf(newAssignee)}`
      : !was ? 'planned' : sameStart ? (minutes > (oldMinutes ?? 0) ? 'stretched' : 'shortened') : 'moved';
    await this.activity.log({
      ticketId: task.ticket.id, actorUserId: actor.id, type: 'TASK_PLANNED',
      summary: `${code(task.taskNumber)} "${task.title}" ${what} on the resource planner: `
        + (was ? `${was} → ${placed.text}` : placed.text) + ` (${hoursText(minutes)})`,
      meta: { taskId: task.id, plannedStart: placed.start, plannedEnd: placed.end, minutes, ...(newAssignee && { assigneeUserId: newAssignee }) },
    });
    // A bump is news to the moved task's people (client request), never to the mover.
    if (was || newAssignee) {
      const recipients = [...new Set([...agentIds, task.assigneeUserId, ...(newAssignee ? [newAssignee] : [])])]
        .filter((id) => id !== actor.id);
      await this.notifications.notifyMany(recipients, {
        clientId: actor.clientId,
        type: 'TASK_REPLANNED',
        title: `${task.ticket.ticketNumber} ${code(task.taskNumber)} ${what} on the resource planner`,
        body: `"${taskBellText(task)}" (${nameOf(newAssignee ?? task.assigneeUserId)}) is now ${placed.text} — by ${nameOf(actor.id)}`,
        ticketId: task.ticket.id,
      });
    }
    return {
      id: updated.id, plannedStart: updated.plannedStart, plannedEnd: updated.plannedEnd,
      plannedMinutes: updated.plannedMinutes, when: placed.text,
    };
  }
}
