import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TicketsService, TicketViewer } from '../tickets/tickets.service';
import { ActivityService } from '../activity/activity.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CreateTaskDto, UpdateTaskDto } from './dto/task.dto';
import { TechAssistanceService } from './tech-assistance.service';
import {
  COMPLETED_TASK_STATUS,
  NOT_COMPLETED_TASK_STATUS,
  RESOLVED_TASK_STATUS,
  RUNNING_TASK_STATUS,
  SETTLED_TASK_STATUSES,
  TASK_STATUSES,
  TASK_STATUS_LABELS,
  UNRESOLVED_TASK_STATUS,
  DEFAULT_NOT_FINISHED_REASONS,
  NOT_FINISHED_REASON_LIST,
  taskBellText,
  taskTitleFrom,
} from './task-status';
import {
  categoryLabels, categoryTeam, functionalPool, plannerPool, techAssistanceEnabled, technicalTaskTeam, TECH_COMPLETED, TECH_OPEN,
  isFunctionalOwner, leadsTicketCategory,
} from '../tickets/tech-assistance';
import { technicalLeadFor } from '../tickets/technical-lead';
import { placeTask, type Placement } from '../resource-planner/planner-placement';
import { plansTicket } from '../resource-planner/planner-scope';
import { Prisma } from '@prisma/client';
import {
  assertNoLiveTransports, assertTicketTaskTransportsDone, assertTrRequiredChange,
} from '../transports/transport-rules';

/** A task's grid id, `T-001` — as `taskCode()` renders it on the frontend. */
const taskCode = (n: number | null | undefined) => `T-${String(n ?? 0).padStart(3, '0')}`;

/**
 * Hours between two stamps, to four decimals. Fine enough that a short stretch —
 * a task started and stopped seconds apart while testing, say — still books a
 * real, non-zero figure instead of rounding away to nothing. Only a sub-second
 * stretch (< 0.36s) rounds to zero.
 */
function hoursBetween(start: Date, end: Date): number {
  return round4((end.getTime() - start.getTime()) / 3_600_000);
}

/** Hours, at the four decimals every figure in this module is kept to. */
function round4(hours: number): number {
  return Math.round(hours * 10000) / 10000;
}

interface StatusEvent {
  toStatus: string;
  at: Date;
}

/**
 * Time the task stood in IN_PROGRESS, summed over its status trail.
 *
 * `openUntil` closes a stretch that is still running — pass `now` to show live
 * elapsed on a read, and leave it out when computing the figure to store, so the
 * stored number only ever counts finished stretches and never drifts.
 */
export function hoursFromEvents(events: StatusEvent[], openUntil?: Date): number {
  const ordered = [...events].sort((a, b) => a.at.getTime() - b.at.getTime());
  let total = 0;
  let startedAt: Date | null = null;
  for (const e of ordered) {
    if (e.toStatus === RUNNING_TASK_STATUS) {
      // Two events into IN_PROGRESS in a row can't happen — a change is only
      // recorded on a real transition — but keep the first stamp if they did.
      startedAt ??= e.at;
      continue;
    }
    if (startedAt) {
      total += hoursBetween(startedAt, e.at);
      startedAt = null;
    }
  }
  if (startedAt && openUntil) total += hoursBetween(startedAt, openUntil);
  return Math.round(total * 10000) / 10000;
}

/** The activity type a transition is logged under, so History keeps its icons. */
const ACTIVITY_TYPE: Record<string, string> = {
  DONE: 'TASK_COMPLETED',
  CANCELLED: 'TASK_CANCELLED',
  IN_PROGRESS: 'TASK_STARTED',
  OPEN: 'TASK_REOPENED',
  RESOLVED: 'TASK_RESOLVED',
  UNRESOLVED: 'TASK_UNRESOLVED',
  NOT_COMPLETED: 'TASK_NOT_COMPLETED',
};

/** A task the assignee did not finish stays against their name — a follow-up takes over. */
/** Completed / Cancelled: assignee and due date are locked until the task is reopened. */
const FINISHED_TASK_STATUSES: string[] = [COMPLETED_TASK_STATUS, 'CANCELLED'];
const UNFINISHED = [UNRESOLVED_TASK_STATUS, NOT_COMPLETED_TASK_STATUS];

/** "1.5", "2" — hours to two decimals at most, for History text. */
const hoursText = (h: number) => String(Math.round(h * 100) / 100);

type TaskTicket = {
  id: string; customerCompanyId: string | null; productId: string | null; moduleId: string | null;
  technicians?: { user: { id: string } }[];
};

@Injectable()
export class TasksService {
  constructor(
    private prisma: PrismaService,
    private tickets: TicketsService,
    private activity: ActivityService,
    private notifications: NotificationsService,
    private techAssistance: TechAssistanceService,
  ) {}

  /** A person's full name for History text (username only as a fallback). */
  private async personName(userId?: string | null) {
    if (!userId) return null;
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { username: true, name: true } });
    return u ? u.name?.trim() || u.username : null;
  }

  /** "<actor> assigned "<task>" to <assignee>" — the History line for every assignment (client request). */
  private async logAssignment(
    ticketId: string, actorId: string, title: string, toUserId: string | null, fromUserId: string | null,
  ) {
    const [actor, to, from] = await Promise.all([
      this.personName(actorId), this.personName(toUserId), this.personName(fromUserId),
    ]);
    const who = actor ?? 'Someone';
    const summary = to
      ? from
        ? `${who} reassigned "${title}" from ${from} to ${to}`
        : `${who} assigned "${title}" to ${to}`
      : `${who} unassigned "${title}"${from ? ` from ${from}` : ''}`;
    await this.activity.log({
      ticketId, actorUserId: actorId, type: 'TASK_ASSIGNED', summary,
      meta: { to: toUserId, from: fromUserId },
    });
  }

  /** Σ hours booked against one task — what its completion line quotes. */
  private async taskHours(ticketId: string, taskId: string): Promise<number> {
    const r = await this.prisma.ticketWorklog.aggregate({ where: { ticketId, taskId }, _sum: { hours: true } });
    return Number(r._sum.hours ?? 0);
  }

  /** Full name (else username) per user id, for text a person reads. */
  private async fullNames(ids: (string | null)[]): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((id): id is string => !!id))];
    if (!wanted.length) return new Map();
    const users = await this.prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, username: true } });
    return new Map(users.map((u) => [u.id, u.name?.trim() || u.username]));
  }

  private async assigneeName(userId?: string | null) {
    if (!userId) return null;
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { username: true, name: true } });
    return u ? u.name?.trim() || u.username : null;
  }

  /**
   * A task's status belongs to the consultant doing the work: only the assignee
   * moves it, with a tenant Admin able to correct it. Other agents can see the
   * task but not rewrite someone else's timeline — the status trail is the
   * timesheet now, so the rule that guarded the old clock guards this instead.
   */
  private assertMayTrack(task: { assigneeUserId: string | null }, viewer: TicketViewer) {
    if (viewer.roles.includes('Admin')) return;
    if (task.assigneeUserId && task.assigneeUserId === viewer.id) return;
    throw new ForbiddenException(
      'Only the consultant this task is assigned to can change its status',
    );
  }

  /**
   * The ticket's functional authority: whoever holds it now **and** its
   * functional head (client request) — a reassignment hands the work on without
   * taking the head's rights away.
   */
  private async ownsTicket(ticketId: string, userId: string): Promise<boolean> {
    const t = await this.prisma.ticket.findUnique({
      where: { id: ticketId },
      select: { id: true, clientId: true, customerCompanyId: true, productId: true, moduleId: true },
    });
    return !!t && isFunctionalOwner(this.prisma, t.clientId, t, userId);
  }

  /**
   * The technical lead who judges a technical task, or null for a functional one:
   * the category's lead for a task raised under a category (the Details tab's
   * box), or — for a Tech-labelled task a category lead raised from the Tasks tab
   * (client request: separate tasks, not under a category) — whoever raised it.
   * A legacy technical task (switch off) has neither and is judged as functional.
   */
  async taskLead(task: {
    ticketId: string; techAssistanceId?: string | null; technicalAssistance?: boolean; createdBy?: string | null;
  }): Promise<string | null> {
    if (task.techAssistanceId) {
      const entry = await this.prisma.ticketTechAssistance.findUnique({
        where: { id: task.techAssistanceId }, select: { consultantUserId: true },
      });
      return entry?.consultantUserId ?? null;
    }
    if (task.technicalAssistance && task.createdBy && (await leadsTicketCategory(this.prisma, task.ticketId, task.createdBy))) {
      return task.createdBy;
    }
    return null;
  }

  /** Who a lead's own Tech task may go to: the lead and the teams of every category they lead on this ticket. */
  private async leadTeam(clientId: string, ticket: TaskTicket, leadId: string): Promise<string[]> {
    const entries = await this.prisma.ticketTechAssistance.findMany({
      where: { ticketId: ticket.id, consultantUserId: leadId }, select: { category: true },
    });
    const teams = await Promise.all(entries.map((e) => technicalTaskTeam(this.prisma, clientId, ticket, e.category)));
    return [leadId, ...teams.flat()];
  }

  /**
   * A task's head — who judges it ("Not completed", sending a "Not resolved"
   * task back to work): an Admin, plus the category's technical lead for a
   * technical task, or the ticket's functional consultant for a functional one.
   * The functional consultant does not judge technical work (client request).
   */
  private async isHead(
    ticketId: string,
    task: { ticketId: string; techAssistanceId?: string | null; technicalAssistance?: boolean; createdBy?: string | null },
    viewer: TicketViewer,
  ) {
    if (viewer.roles.includes('Admin')) return true;
    const lead = await this.taskLead(task);
    if (lead) return lead === viewer.id;
    return this.ownsTicket(ticketId, viewer.id);
  }

  /**
   * Start a completed category again for a new task: Open, under whoever is its
   * lead now (the client product's starred head), told so like a fresh request.
   */
  private async restartCategory(
    clientId: string, ticket: TaskTicket,
    entry: { id: string; category: string; consultantUserId: string; status: string },
    actorId: string,
  ) {
    const [head] = await categoryTeam(this.prisma, clientId, ticket, entry.category);
    const updated = await this.prisma.ticketTechAssistance.update({
      where: { id: entry.id },
      data: { status: 'OPEN', completedAt: null, completedById: null, consultantUserId: head ?? entry.consultantUserId },
    });
    const label = (await categoryLabels(this.prisma, clientId, true)).get(entry.category) ?? entry.category;
    await this.activity.log({
      ticketId: ticket.id, actorUserId: actorId, type: 'TECH_ASSISTANCE_REQUESTED',
      summary: `Technical assistance requested again: ${label}`,
    });
    await this.tickets.announceTechAssistance(clientId, ticket.id, { userId: updated.consultantUserId, category: label, actorId });
    return updated;
  }

  /**
   * The reason a task was not finished is picked from the tenant's
   * `taskNotFinishedReason` option list; the seeded values stand in while the
   * list has no values at all. Stored as the label, so history reads as words.
   */
  private async notFinishedReason(clientId: string, picked: string): Promise<string> {
    const rows = await this.prisma.picklistOption.findMany({
      where: { clientId, listKey: NOT_FINISHED_REASON_LIST },
      select: { value: true, label: true, isActive: true },
    });
    const choices = rows.length
      ? rows.filter((r) => r.isActive).map((r) => ({ value: r.value, label: r.label || r.value }))
      : DEFAULT_NOT_FINISHED_REASONS.map((v) => ({ value: v, label: v }));
    const key = picked.trim().toLowerCase();
    const hit = choices.find((c) => c.label.toLowerCase() === key || c.value.toLowerCase() === key);
    if (!hit) throw new BadRequestException('Pick why the work was not finished from the list');
    return hit.label;
  }

  /**
   * Who a task may be given to with technical assistance categories on: a
   * technical task goes to that category's technical team, a functional one to a
   * functional consultant (or the ticket's own holder).
   */
  private async assertMayHold(
    clientId: string, ticket: TaskTicket,
    entry: { category: string; consultantUserId: string } | null,
    userId: string,
    techLead: string | null = null,
  ) {
    if (!entry && techLead) {
      if ((await this.leadTeam(clientId, ticket, techLead)).includes(userId)) return;
      throw new BadRequestException('A technical task goes to the technical lead or one of their consultants');
    }
    if (entry) {
      const team = await technicalTaskTeam(this.prisma, clientId, ticket, entry.category);
      if (userId === entry.consultantUserId || team.includes(userId)) return;
      throw new BadRequestException('A technical assistance task goes to a technical consultant of this product');
    }
    const team = await functionalPool(this.prisma, clientId, ticket);
    // No functional list at all (a ticket with no product) restricts nothing.
    if (!team.length || team.includes(userId) || ticket.technicians?.some((t) => t.user.id === userId)) return;
    // The people the Resource planner offers (client request): the client's own
    // consultants on this product, any track, and its default consultants.
    if ((await plannerPool(this.prisma, clientId, ticket))?.includes(userId)) return;
    throw new BadRequestException('A functional task goes to a functional consultant of this product');
  }

  /**
   * A task's fields — title, description, assignee, due date — belong to the
   * people answerable for the work: the ticket's assigned agent, the task's own
   * assignee, or a tenant Admin. Anyone else who can merely see the ticket (a
   * task assignee on a sibling task, an approver) reads it but cannot rewrite it.
   * The ticket's agent is what keeps an *unassigned* task editable by someone
   * other than an Admin — they can hand it to themselves or a colleague.
   */
  private async assertMayEdit(
    ticketId: string,
    task: { ticketId: string; assigneeUserId: string | null; techAssistanceId?: string | null; technicalAssistance?: boolean; createdBy?: string | null },
    viewer: TicketViewer,
  ) {
    if (viewer.roles.includes('Admin')) return;
    if (task.assigneeUserId && task.assigneeUserId === viewer.id) return;
    if ((await this.taskLead(task)) === viewer.id) return;
    if (await this.ownsTicket(ticketId, viewer.id)) return;
    throw new ForbiddenException(
      "Only the ticket's agent, this task's assignee or an admin can edit this task",
    );
  }

  /**
   * Pulling a completed task back open is a *wider* right than running it, and a
   * deliberately different one: the task's own assignee is the person who called
   * it finished, so letting them quietly undo that would make "completed" mean
   * nothing. It belongs to whoever owns the ticket — its assigned agent — or to
   * a tenant Admin, and it is checked here in place of `assertMayTrack`, never
   * alongside it.
   *
   * A ticket holds at most one agent, but the assignment still lives in the
   * `TicketTechnician` join table, so this reads the join rather than a column.
   */
  private async assertMayReopen(ticketId: string, viewer: TicketViewer, lead: string | null) {
    if (viewer.roles.includes('Admin')) return;
    // A technical task is reopened by its technical lead alone.
    if (lead) {
      if (lead === viewer.id) return;
      throw new ForbiddenException('Only the technical lead or an Admin can reopen a technical task');
    }
    if (await this.ownsTicket(ticketId, viewer.id)) return;
    throw new ForbiddenException(
      'Only the agent this ticket is assigned to, or an admin, can reopen a completed task',
    );
  }

  /**
   * What a task has actually booked, per task id.
   *
   * `TicketWorklog` — not the derived status trail — is the figure every other
   * surface quotes: the ticket header's Time spent, the task dialog's own total
   * and the customer's support-hours pool are all sums of these rows. Reading the
   * grid off the same table is what keeps those numbers equal by construction —
   * the stored `hoursSpent` (time the task stood in progress) is audit only and
   * would otherwise quote hours the contract was never charged.
   */
  private async bookedHours(ticketId: string): Promise<Map<string, number>> {
    const rows = await this.prisma.ticketWorklog.groupBy({
      by: ['taskId'],
      where: { ticketId, taskId: { not: null } },
      _sum: { hours: true },
    });
    return new Map(
      rows.map((r) => [String(r.taskId), Number(r._sum.hours ?? 0)]),
    );
  }

  /**
   * Which of a ticket's tasks a viewer is shown. The grid is open to every agent
   * — an agent lands on a ticket because a task on it is theirs, and the tab has
   * to be there for them to work in — but a plain agent sees **their own tasks
   * only**, not the rest of the ticket's board.
   *
   * Two viewers still see all of them, because the module's other rights already
   * assume they can: a tenant Admin, and the agent the *ticket* is assigned to —
   * who resolves it, and who `assertMayReopen` lets pull a completed task back
   * open. Hiding the tasks they delegated from the person accountable for the
   * ticket would break both.
   */
  private async taskScope(ticketId: string, viewer: TicketViewer, clientId: string) {
    if (viewer.roles.includes('Admin')) return {};
    // A manager whose team is on the ticket reads the whole board.
    if ((await this.tickets.teamOnTicket(ticketId, clientId, viewer)).length) return {};
    // The functional side — the ticket's agent and its functional lead — sees the whole board.
    return (await this.ownsTicket(ticketId, viewer.id))
      ? {}
      // A technical lead also sees every task of their category and every task they raised.
      : { OR: [{ assigneeUserId: viewer.id }, { techAssistance: { consultantUserId: viewer.id } }, { createdBy: viewer.id }] };
  }

  async list(ticketId: string, clientId: string, viewer: TicketViewer) {
    await this.tickets.findOne(ticketId, clientId, viewer);
    const scope = await this.taskScope(ticketId, viewer, clientId);
    const [tasks, booked] = await Promise.all([
      this.prisma.ticketTask.findMany({
        where: { ticketId, ...scope },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        include: { _count: { select: { comments: true } }, transports: { select: { status: true } } },
      }),
      this.bookedHours(ticketId),
    ]);
    // Names resolved live (full name, else username): the stored assigneeName
    // was a username on rows written before.
    const names = await this.fullNames(tasks.flatMap((t) => [t.assigneeUserId, t.acknowledgedById]));
    return tasks.map(({ _count, transports, ...t }) => ({
      ...t,
      // The TR column: each TR's status (the TR Review screen holds the rest).
      transportStatuses: transports.map((x) => x.status),
      assigneeName: (t.assigneeUserId && names.get(t.assigneeUserId)) || t.assigneeName,
      acknowledgedByName: t.acknowledgedById ? names.get(t.acknowledgedById) ?? null : null,
      hoursSpent: round4(booked.get(t.id) ?? 0),
      commentCount: _count.comments,
    }));
  }

  /** One task with its full status trail and comments — the task detail dialog. */
  async findOne(ticketId: string, taskId: string, clientId: string, viewer: TicketViewer) {
    await this.tickets.findOne(ticketId, clientId, viewer);
    // Scoped like the list: a task an agent is not shown must not open by id
    // either, or the filter is only a filter on the grid.
    const scope = await this.taskScope(ticketId, viewer, clientId);
    const task = await this.prisma.ticketTask.findFirst({
      where: { id: taskId, ticketId, ...scope },
      include: {
        statusEvents: { orderBy: { at: 'asc' } },
        comments: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!task) throw new NotFoundException('Task not found');
    const [booked, round, logs] = await Promise.all([
      this.bookedHours(ticketId),
      this.reopenRound(task.id),
      this.prisma.ticketWorklog.findMany({ where: { ticketId, taskId }, select: { hours: true, createdAt: true } }),
    ]);
    const assignee = task.assigneeUserId ? await this.assigneeName(task.assigneeUserId) : null;
    return {
      ...task,
      assigneeName: assignee ?? task.assigneeName,
      acknowledgedByName: task.acknowledgedById ? await this.assigneeName(task.acknowledgedById) : null,
      hoursSpent: round4(booked.get(task.id) ?? 0),
      reopenCount: round.count,
      // Start of the current time round — hours booked before it belong to earlier rounds.
      roundStartedAt: round.since,
      rounds: taskRounds(task, logs, await this.fullNames(task.statusEvents.map((e) => e.actorUserId))),
    };
  }

  /**
   * Open tasks assigned to a user across all tickets in the tenant — including tasks
   * created by other agents on their own tickets. Non-admins only ever see their own;
   * admins may target another agent via `assigneeId`.
   */
  async myTasks(clientId: string, viewer: TicketViewer, assigneeId?: string, status?: string) {
    if (status && !(TASK_STATUSES as readonly string[]).includes(status)) {
      throw new BadRequestException('Unknown task status');
    }
    const isAdmin = viewer.roles.includes('Admin');
    const assignee = assigneeId && isAdmin ? assigneeId : viewer.id;
    return this.prisma.ticketTask.findMany({
      where: {
        assigneeUserId: assignee,
        // A cancelled task is settled, so it leaves the queue the same way a
        // completed one does.
        status: status ? status : { notIn: SETTLED_TASK_STATUSES },
        ticket: { clientId },
      },
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
      include: {
        ticket: {
          select: { id: true, ticketNumber: true, subject: true, ticketStatus: true, priority: true },
        },
      },
    });
  }

  async create(ticketId: string, clientId: string, dto: CreateTaskDto, actorId: string, viewer: TicketViewer) {
    // One field describes a task (client request): the description, required —
    // a title sent alone (an older client) stands in for it. The stored title is
    // derived from it, so every screen, email and History line keeps reading one.
    const description = (dto.description?.trim() || dto.title?.trim() || '');
    if (!description) throw new BadRequestException('Describe the task');
    dto = { ...dto, description, title: taskTitleFrom(description) };
    const ticket = await this.tickets.findOne(ticketId, clientId, viewer);
    this.tickets.assertNotHeld(ticket);
    await this.tickets.assertTicketOpen(ticket, clientId);
    // Both counters are max+1 rather than a count, so deleting a task never hands
    // its number to the next one — the grid's Task ID has to keep meaning the same
    // task in a comment or a conversation about it.
    // Technical assistance (client request): refused when no technical lead
    // applies to this ticket's product line — the Add task tick is blocked for
    // the same reason. The task goes to the lead unless the agent picked
    // someone else.
    const enforced = await techAssistanceEnabled(this.prisma, clientId);
    let assigneeUserId = dto.assigneeUserId || undefined;
    const isAdmin = viewer.roles.includes('Admin');
    // A task under a technical assistance category is raised by that category's
    // consultant; a functional one by the ticket's owner (or an Admin).
    let entry: { id: string; category: string; consultantUserId: string; status: string } | null = null;
    let leadTask = false;
    let categoryJustAnnounced = false;
    // The Resource planner's "Assign to technical team" (client request): dropped
    // on a technical person with a category. Already ticked on the ticket → the
    // task goes under it; not yet → it is ticked first, as the Details tab's box
    // does (the functional side or an Admin only), once the drop is known to fit —
    // so a refused drop never leaves a category ticked with nothing under it.
    if (dto.techCategory && !dto.techAssistanceId) {
      if (!enforced) throw new BadRequestException('Technical assistance categories are switched off');
      const ticked = await this.prisma.ticketTechAssistance.findFirst({
        where: { ticketId, category: dto.techCategory }, select: { id: true },
      });
      if (ticked) {
        dto.techAssistanceId = ticked.id;
      } else {
        if (!isAdmin && !(await isFunctionalOwner(this.prisma, clientId, ticket, viewer.id))) {
          throw new ForbiddenException("Only the ticket's functional lead, its agent or an Admin can assign it to the technical team");
        }
        if (!assigneeUserId) throw new BadRequestException('Drop the task on a technical consultant');
        const team = await technicalTaskTeam(this.prisma, clientId, ticket, dto.techCategory);
        if (!team.includes(assigneeUserId)) {
          throw new BadRequestException('That person is not on the technical team for this category on the ticket\'s product');
        }
        if (dto.plan) {
          await placeTask(this.prisma, {
            clientId, assigneeUserId, date: dto.plan.date, startMinute: dto.plan.startMinute, minutes: dto.plan.minutes,
          });
        }
        dto.techAssistanceId = (await this.techAssistance.request(ticketId, clientId, dto.techCategory, viewer)).id;
      }
    }
    if (dto.techAssistanceId) {
      entry = await this.prisma.ticketTechAssistance.findFirst({ where: { id: dto.techAssistanceId, ticketId } });
      if (!entry) throw new NotFoundException('Technical assistance category not found on this ticket');
      // The ticket's functional consultant raises the first task as they tick
      // the category (client request); its lead raises the rest.
      if (!isAdmin && entry.consultantUserId !== viewer.id && !(await this.ownsTicket(ticketId, viewer.id))) {
        throw new ForbiddenException("Only the ticket's consultant, that category's technical consultant or an Admin can add its tasks");
      }
      // A completed category is simply ticked again for new work (client
      // request) — no reopen step. It starts again under the current lead.
      // The category's lead has just been emailed about it when it is new (no
      // task under it yet) or restarted here — see the announcement below.
      categoryJustAnnounced = entry.status === TECH_COMPLETED
        || !(await this.prisma.ticketTask.count({ where: { techAssistanceId: entry.id } }));
      if (entry.status === TECH_COMPLETED) entry = await this.restartCategory(clientId, ticket, entry, actorId);
      assigneeUserId ??= entry.consultantUserId;
    } else if (enforced) {
      // Who plans the ticket's work may add its tasks too (client request): its
      // client's account manager, its client product's project manager, a Manager
      // over its agent (`plansTicket`).
      const owner = isAdmin || (await this.ownsTicket(ticketId, viewer.id))
        || (await plansTicket(this.prisma, clientId, ticket, viewer.id));
      // A category's technical lead adds more tasks from the Tasks tab (client
      // request) — separate tasks, not under the category, Tech-labelled
      // automatically and judged by the lead who raised them (`taskLead`).
      if (!owner && (await leadsTicketCategory(this.prisma, ticketId, viewer.id))) {
        leadTask = true;
        assigneeUserId ??= viewer.id;
      } else if (dto.technicalAssistance) {
        throw new BadRequestException('Tick the category under Technical assistance on the Details tab to ask for technical help');
      } else if (!owner) {
        throw new ForbiddenException("Only the ticket's functional lead, its agent, a technical lead on it or an Admin can add a task");
      }
    }
    if (enforced && assigneeUserId) {
      await this.assertMayHold(clientId, ticket, entry, assigneeUserId, leadTask ? viewer.id : null);
    }
    if (dto.followsTaskId) {
      const previous = await this.prisma.ticketTask.findFirst({ where: { id: dto.followsTaskId, ticketId } });
      if (!previous || previous.status !== NOT_COMPLETED_TASK_STATUS) {
        throw new BadRequestException('A follow-up task takes over from a task marked Unable to complete');
      }
      if (assigneeUserId && assigneeUserId === previous.assigneeUserId) {
        throw new BadRequestException('Give the follow-up task to another consultant');
      }
    }
    const technical = !!entry || leadTask || !!dto.technicalAssistance;
    // The legacy flow (switch off): an Add task tick goes to the Organization's lead.
    if (technical && !entry && !leadTask) {
      const { lead, reason } = await technicalLeadFor(this.prisma, clientId, ticket);
      if (!lead) throw new BadRequestException(reason ?? 'Assign a technical lead first');
      assigneeUserId ??= lead.id;
    }
    if (dto.trRequired) await assertTrRequiredChange(this.prisma, 'TICKET_TASK', { parentId: ticketId, required: true });
    // Every task is somebody's (client request): the assignee is required — the
    // form's pick, or the lead a technical assistance task goes to.
    if (!assigneeUserId) throw new BadRequestException('Pick an assignee for the task');
    // Its place on the Resource planner (client request): dropped on the
    // assignee's free slots and stretched to its length — that length is the
    // task's estimate, so Add task no longer asks for one.
    let planned: Placement | null = null;
    if (dto.plan) {
      planned = await placeTask(this.prisma, {
        clientId, assigneeUserId, date: dto.plan.date, startMinute: dto.plan.startMinute, minutes: dto.plan.minutes,
      });
    }
    const last = await this.prisma.ticketTask.aggregate({
      where: { ticketId },
      _max: { sortOrder: true, taskNumber: true },
    });
    const task = await this.prisma.ticketTask.create({
      data: {
        ticketId,
        taskNumber: (last._max.taskNumber ?? 0) + 1,
        title: dto.title!,
        description: dto.description,
        technicalAssistance: technical,
        techAssistanceId: entry?.id,
        followsTaskId: dto.followsTaskId,
        assigneeUserId,
        assigneeName: await this.assigneeName(assigneeUserId),
        dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
        estimatedHours: planned ? Math.round((planned.minutes / 60) * 100) / 100 : dto.estimatedHours ?? null,
        trRequired: !!dto.trRequired,
        sortOrder: (last._max.sortOrder ?? -1) + 1,
        plannedStart: planned?.start ?? null,
        plannedEnd: planned?.end ?? null,
        plannedMinutes: planned?.minutes ?? null,
        plannedSegments: planned ? (planned.segments as unknown as object) : undefined,
        createdBy: actorId,
      },
    });
    await this.activity.log({
      ticketId, actorUserId: actorId, type: 'TASK_ADDED',
      summary: `${technical ? 'Technical assistance task' : 'Task'} added: ${dto.title}`
        // Where it sits on the Resource planner (client request).
        + (planned ? ` — planned ${planned.text}` : ''),
    });
    if (assigneeUserId) await this.logAssignment(ticketId, actorId, task.title, assigneeUserId, null);
    // A task is often raised unassigned and picked up later; only an assignment
    // made here — or a call for technical assistance — is news to anyone. Who
    // hears of it is the Email Configuration's task events.
    // A category's first task going to its lead is not a second email to the
    // lead (client request): the "Technical Assistance <category>" one just
    // reached them. Everyone else the event names is told as before.
    const leadAlreadyTold = !!entry && categoryJustAnnounced && assigneeUserId === entry.consultantUserId;
    if (assigneeUserId || technical) {
      await this.tickets.announceTask(clientId, ticketId, {
        taskTitle: task.title, taskCode: taskCode(task.taskNumber), description: task.description,
        assigneeUserId: assigneeUserId ?? null, actorId, reassigned: false,
        technicalAssistance: technical && !entry && !leadTask,
        emailSkipUserIds: leadAlreadyTold && entry ? [entry.consultantUserId] : undefined,
      });
    }
    return task;
  }

  async update(
    ticketId: string, taskId: string, clientId: string, dto: UpdateTaskDto, actorId: string, viewer: TicketViewer,
    // The planner's row-to-row move is a reassignment that keeps the slot it sets itself.
    opts?: { keepSlot?: boolean },
  ) {
    const ticket = await this.tickets.findOne(ticketId, clientId, viewer);
    // A Resolved or Closed ticket's tasks are frozen — every edit, Admins included
    // (client request). Reopening the ticket opens them again.
    await this.tickets.assertTicketOpen(ticket, clientId, 'changing its tasks');
    const existing = await this.prisma.ticketTask.findFirst({ where: { id: taskId, ticketId } });
    if (!existing) throw new NotFoundException('Task not found');

    // Only a real transition counts. The status control emits on every pick,
    // including the option already selected, and re-recording that would stamp a
    // zero-length event and muddy the audit.
    const movingTo = dto.status && dto.status !== existing.status ? dto.status : null;

    // Leaving COMPLETED is a reopen, and answers to its own rule: the ticket's
    // agent or an admin, never the task assignee who closed it, and never
    // without saying why. Every other move stays with the consultant doing the
    // work. Both doors — the timer's Reopen button and the status dropdown —
    // come through here, so neither can slip past the note.
    const reopening = isReopenMove(existing.status, movingTo);
    const reopenNote = dto.reopenNote?.trim() ?? '';
    const unfinished = !!movingTo && UNFINISHED.includes(movingTo);
    let outcomeNote = dto.outcomeNote?.trim() ?? '';
    const entry = existing.techAssistanceId
      ? await this.prisma.ticketTechAssistance.findUnique({ where: { id: existing.techAssistanceId } })
      : null;
    // One hierarchy for every task (client request). Its **judge** — a technical
    // task's lead (the category's lead, or whoever raised a Tech-labelled task from
    // the Tasks tab), a functional task's ticket side (its agent or functional
    // head), an Admin always — runs it with every status, alone completes, cancels,
    // reopens, reassigns and re-dates it, and books its own time optionally. The
    // assignee works it to Resolved (or Unable to complete) with their time booked.
    // A judge assigning the task to themselves is both.
    const lead = await this.taskLead(existing);
    const isAdmin = viewer.roles.includes('Admin');
    const technical = !!existing.techAssistanceId || existing.technicalAssistance;
    const isLead = isAdmin || (lead ? lead === viewer.id : await this.ownsTicket(ticketId, viewer.id));
    const isAssignee = !!existing.assigneeUserId && existing.assigneeUserId === viewer.id;
    const judgeName = lead ? 'the technical lead' : "the ticket's functional lead or agent";
    if (movingTo === COMPLETED_TASK_STATUS && !isLead) {
      throw new ForbiddenException(`Only ${judgeName} or an Admin can complete this task — resolve it instead`);
    }
    // A completed technical task may be reopened (client request). Pulled back
    // into work under a category someone has since unticked, it ticks it again.
    const settled = (s: string) => (SETTLED_TASK_STATUSES as string[]).includes(s);
    const reticks = !!entry && entry.status === TECH_COMPLETED && !!movingTo && settled(existing.status) && !settled(movingTo);
    if (reopening) {
      // Out of Resolved the task's own assignee may take it back to work too —
      // nobody has judged it yet — but it still counts as a reopen, with a reason.
      const ownResolved = existing.status === RESOLVED_TASK_STATUS && isAssignee;
      if (!ownResolved) await this.assertMayReopen(ticketId, viewer, lead);
      if (!reopenNote) {
        throw new BadRequestException('Say why this task is being reopened');
      }
    } else if (movingTo === UNRESOLVED_TASK_STATUS) {
      // Retired (client request): Unable to complete alone records work not
      // finished. A task already standing at Not resolved keeps it until moved on.
      throw new BadRequestException('Not resolved is no longer used — mark the task Unable to complete instead');
    } else if (movingTo === NOT_COMPLETED_TASK_STATUS) {
      // The judge's verdict, or the assignee reporting it — never out of Completed.
      if (!isLead && !(isAssignee && existing.status !== COMPLETED_TASK_STATUS)) {
        throw new ForbiddenException(`Only the task's assignee, ${judgeName} or an Admin can mark a task unable to complete`);
      }
    } else if (movingTo) {
      if (!isLead) this.assertMayTrack(existing, viewer);
    }
    if (unfinished) {
      if (!outcomeNote) throw new BadRequestException('Say why the work was not finished');
      outcomeNote = await this.notFinishedReason(clientId, outcomeNote);
      if (!existing.assigneeUserId) throw new BadRequestException('This task was never assigned to anyone');
    }
    const handingOver = dto.assigneeUserId !== undefined && (dto.assigneeUserId || null) !== existing.assigneeUserId;
    // A Completed or Cancelled task keeps its assignee and due date (client
    // request) — Admins included. Reopening it (a move out, same PATCH or earlier)
    // unlocks both. Unable to complete is deliberately left out of this rule.
    const finished = FINISHED_TASK_STATUSES.includes(existing.status)
      && !(movingTo && !FINISHED_TASK_STATUSES.includes(movingTo));
    const dueMoves = dto.dueDate !== undefined
      && (dto.dueDate ? new Date(dto.dueDate).getTime() : null) !== (existing.dueDate?.getTime() ?? null);
    if (finished && (handingOver || dueMoves)) {
      throw new BadRequestException(
        `This task is ${existing.status === COMPLETED_TASK_STATUS ? 'completed' : 'cancelled'} — reopen it to change its ${handingOver ? 'assignee' : 'due date'}`,
      );
    }
    if (handingOver) {
      if (UNFINISHED.includes(movingTo ?? existing.status)) {
        throw new BadRequestException('This task stays against the consultant who could not finish it — add a follow-up task instead');
      }
      // Handed on by its judge alone — never by its own assignee (client request).
      if (!isLead) throw new ForbiddenException(`Only ${judgeName} or an Admin can reassign this task`);
      if (dto.assigneeUserId && (await techAssistanceEnabled(this.prisma, clientId))) {
        await this.assertMayHold(clientId, ticket, entry, dto.assigneeUserId, entry ? null : lead);
      }
    }
    // The due date is the judge's — never the assignee's (client request). On a
    // technical task the functional side that raised it may still set it; on one
    // the lead raised themselves, they have no say either.
    const dueChanges = dto.dueDate !== undefined
      && (dto.dueDate ? new Date(dto.dueDate).getTime() : null) !== (existing.dueDate?.getTime() ?? null);
    if (dueChanges && !isLead
      && !(lead && existing.createdBy !== lead && (await this.ownsTicket(ticketId, viewer.id)))) {
      throw new ForbiddenException(`Only ${judgeName} can change this task's due date`);
    }
    // A task's two texts belong to opposite sides (client request): the description
    // to whoever asked for the work — the ticket's functional side, or whoever
    // raised it — and the resolution notes to whoever did it — its assignee or
    // judge. Each side reads the other's.
    const descriptionChanges = dto.description !== undefined && dto.description !== (existing.description ?? '');
    if (descriptionChanges && !dto.description!.trim()) throw new BadRequestException('A task needs a description');
    if (descriptionChanges && !isAdmin && existing.createdBy !== viewer.id
      && !(await this.ownsTicket(ticketId, viewer.id))) {
      throw new ForbiddenException("Only the ticket's functional side or whoever raised this task can change its description");
    }
    const notesChange = dto.resolutionNotes !== undefined
      && dto.resolutionNotes.trim() !== (existing.resolutionNotes ?? '');
    // Locked once judged (client request): Completed signs them off and Unable to
    // complete closes the task — a reopen (with its reason) is how they change,
    // and the old notes stay in the audit history.
    if (notesChange && (existing.status === COMPLETED_TASK_STATUS || existing.status === NOT_COMPLETED_TASK_STATUS)) {
      throw new BadRequestException('This task is settled — reopen it to change its resolution notes');
    }
    if (notesChange && !isLead && !isAssignee) {
      throw new ForbiddenException(`Only the task's assignee or ${judgeName} can write its resolution notes`);
    }
    // Required on Resolved / Completed: on the move there, and on any later edit
    // of the notes while the task stands there.
    const standsAt = movingTo ?? existing.status;
    if ((standsAt === RESOLVED_TASK_STATUS || standsAt === COMPLETED_TASK_STATUS)
      && (movingTo || notesChange)
      && !(dto.resolutionNotes ?? existing.resolutionNotes ?? '').trim()) {
      throw new BadRequestException(`Write how "${existing.title}" was resolved before ${movingTo === RESOLVED_TASK_STATUS ? 'resolving' : movingTo ? 'completing' : 'saving'} it`);
    }
    // Cancelling is the judge's call alone, and has to say why (client request).
    // The reason is kept in `outcomeNote` — the task's "why it ended unfinished" —
    // and on the trail.
    const cancelling = movingTo === 'CANCELLED';
    if (cancelling && !isLead) {
      throw new ForbiddenException(`Only ${judgeName} or an Admin can cancel this task`);
    }
    if (cancelling) {
      if (!outcomeNote) throw new BadRequestException(`Say why "${existing.title}" is being cancelled`);
    }
    // Editing the task itself, as opposed to moving its status.
    const trRequiredChanges = dto.trRequired !== undefined && dto.trRequired !== existing.trRequired;
    if (dto.title !== undefined || dto.assigneeUserId !== undefined || dto.dueDate !== undefined || trRequiredChanges) {
      await this.assertMayEdit(ticketId, existing, viewer);
    }
    // A finished task takes no TRs, so ticking it would leave it "TR pending" for
    // good — reopen it first (a move out of finished in this same save counts).
    if (trRequiredChanges && dto.trRequired && ['DONE', 'CANCELLED', 'NOT_COMPLETED'].includes(movingTo ?? existing.status)) {
      throw new BadRequestException(`"${existing.title}" is finished — reopen it to mark it TR required`);
    }
    if (trRequiredChanges) {
      await assertTrRequiredChange(this.prisma, 'TICKET_TASK', { parentId: ticketId, taskId, required: !!dto.trRequired });
    }
    // A task can't be cancelled out from under a TR still on its way (TR Review).
    if (cancelling) await assertNoLiveTransports(this.prisma, 'TICKET_TASK', taskId, 'cancelling the task');

    // Work in progress is somebody's work. A task may be *raised* unassigned —
    // often it is, before anyone has picked it up — but it cannot be started
    // that way, or the status trail records a stretch with no one on it and
    // `assertMayTrack` has nobody to answer to afterwards. The assignee may
    // arrive in this very PATCH (that is what the edit screen's prompt sends),
    // so read the incoming value first and fall back to the stored one.
    if (movingTo === RUNNING_TASK_STATUS) {
      const assignee = dto.assigneeUserId !== undefined
        ? dto.assigneeUserId || null
        : existing.assigneeUserId;
      if (!assignee) {
        throw new BadRequestException(
          `Assign "${existing.title}" to someone before starting it`,
        );
      }
    }

    // TR required (SAP S/4HANA): Completed waits until its TRs are Imported to
    // PRD — the change is live. Checked before the hours below are booked, so a
    // refused completion charges nothing. Read with the tick as this save leaves it.
    if (movingTo === COMPLETED_TASK_STATUS && (dto.trRequired ?? existing.trRequired)) {
      await assertTicketTaskTransportsDone(this.prisma, taskId, existing.title);
    }

    // The hours typed on the edit screen's completion prompt, booked as a worklog —
    // that entry, not the status trail, is what charges the customer's
    // support-hours pool. It runs *before* the DONE gate below, so the time just
    // entered is what satisfies it, and before the status is written, so an
    // exhausted pool refuses the whole move rather than settling the task with
    // nothing behind it.
    // A planned task books its Resource planner block (client request): resolving
    // it — or completing it straight from work, or giving it up — charges the
    // block's hours, whatever time is typed (the screen asks for none). Finishing
    // late charges no more: the overrun is a record. One block, one booking — a
    // reopen clears the block, and the rework is planned as a new one.
    const blockMinutes = existing.plannedStart && existing.plannedEnd
      ? existing.plannedMinutes ?? Math.round((existing.plannedEnd.getTime() - existing.plannedStart.getTime()) / 60_000)
      : null;
    const booksBlock = !!blockMinutes && !handingOver && existing.status !== RESOLVED_TASK_STATUS
      && (movingTo === RESOLVED_TASK_STATUS || movingTo === COMPLETED_TASK_STATUS || movingTo === NOT_COMPLETED_TASK_STATUS);
    const logHours = booksBlock ? Math.round((blockMinutes! / 60) * 100) / 100 : Number(dto.logHours ?? 0);
    const overrun = existing.plannedEnd && !handingOver && (movingTo === RESOLVED_TASK_STATUS
      || (movingTo === COMPLETED_TASK_STATUS && existing.status !== RESOLVED_TASK_STATUS))
      ? Math.max(0, Math.round((Date.now() - existing.plannedEnd.getTime()) / 60_000))
      : null;
    if (logHours > 0) {
      await this.tickets.addWorklog(
        ticketId,
        { hours: logHours, taskId },
        clientId,
        actorId,
        viewer,
      );
    }

    // Done means the work is finished and booked. CANCELLED is deliberately
    // exempt — a task that turned out not to be needed is settled honestly with
    // no time against it.
    // Time is booked once per task before it is completed or given up on.
    // The technical lead's (or an Admin's) own time on a technical task is
    // optional; its consultants must book theirs (client request).
    if ((movingTo === 'DONE' || movingTo === RESOLVED_TASK_STATUS || unfinished) && !isLead) {
      await this.assertTaskTimeLogged(ticketId, taskId, existing.title, unfinished ? 'unable to complete' : movingTo === 'DONE' ? 'done' : 'resolved');
    }

    const hours = movingTo
      ? await this.recordStatusChange(
        existing, movingTo, actorId, reopening ? reopenNote : unfinished || cancelling ? outcomeNote : null,
        // The notes as they stand: on a reopen, the round being closed; on a
        // resolve / complete, the ones that settled it.
        reopening ? existing.resolutionNotes
          : movingTo === RESOLVED_TASK_STATUS || movingTo === COMPLETED_TASK_STATUS
            ? (notesChange ? dto.resolutionNotes!.trim() || null : existing.resolutionNotes)
            : null,
      )
      : undefined;

    const task = await this.prisma.ticketTask.update({
      where: { id: taskId },
      data: {
        ...(dto.title !== undefined && !descriptionChanges && { title: dto.title }),
        // The title follows the description (client request: one field describes a task).
        ...(descriptionChanges && { description: dto.description!.trim(), title: taskTitleFrom(dto.description!) }),
        ...(notesChange && { resolutionNotes: dto.resolutionNotes!.trim() || null }),
        ...(dto.assigneeUserId !== undefined && {
          assigneeUserId: dto.assigneeUserId || null,
          assigneeName: await this.assigneeName(dto.assigneeUserId),
        }),
        // The planned slot was the old assignee's (client request): a handover
        // clears it, and the task window asks for it to be planned again.
        ...(handingOver && !opts?.keepSlot && {
          plannedStart: null, plannedEnd: null, plannedMinutes: null, plannedSegments: Prisma.DbNull, overrunMinutes: null,
        }),
        ...(dueChanges && { dueDate: dto.dueDate ? new Date(dto.dueDate) : null }),
        ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
        ...(trRequiredChanges && { trRequired: !!dto.trRequired }),
        ...(movingTo && {
          status: movingTo,
          completedAt: movingTo === 'DONE' ? new Date() : null,
          hoursSpent: hours || null,
          // Any move unsigns an earlier close. A technical task is completed by
          // its lead only, so that completion is the review.
          ...(movingTo === COMPLETED_TASK_STATUS && lead
            ? { reviewedAt: new Date(), reviewedByName: await this.assigneeName(actorId) }
            : { reviewedAt: null, reviewedByName: null }),
          // A task that moves again — a reopen above all — has to be acknowledged afresh.
          acknowledgedAt: null,
          acknowledgedById: null,
          // The planner's inefficiency record (client request): how far past its
          // planned end the work was finished — the assignee's Resolved, or a
          // Completed that wasn't preceded by one.
          ...(overrun !== null && { overrunMinutes: overrun }),
        }),
        // A reopen's rework gets a block of its own (client request): the old one
        // was booked on its resolve, so it is cleared here — its lateness is kept
        // in History — and the task window opens the planner for the new one.
        ...(reopening && existing.plannedStart && {
          plannedStart: null, plannedEnd: null, plannedMinutes: null, plannedSegments: Prisma.DbNull, overrunMinutes: null,
        }),
        ...((unfinished || cancelling) && { outcomeNote }),
      },
    });

    // A handover, not merely a PATCH that happened to carry the field: only a
    // change to somebody new is announced, so re-saving the form or clearing the
    // assignee notifies nobody.
    const handedTo = dto.assigneeUserId !== undefined
      && !!dto.assigneeUserId
      && dto.assigneeUserId !== existing.assigneeUserId
      ? dto.assigneeUserId
      : null;
    if (handedTo) {
      // A handover — e.g. the technical lead passing the task to a consultant —
      // is the Email Configuration's TASK_ASSIGNED event.
      await this.tickets.announceTask(clientId, ticketId, {
        taskTitle: task.title, taskCode: taskCode(task.taskNumber), description: task.description,
        assigneeUserId: handedTo, actorId, reassigned: !!existing.assigneeUserId, technicalAssistance: false,
      });
    }
    // Every change of hands goes into History: who gave the task to whom.
    if (handingOver) {
      await this.logAssignment(ticketId, actorId, task.title, dto.assigneeUserId || null, existing.assigneeUserId);
    }

    if (movingTo) {
      const label = (s: string) => TASK_STATUS_LABELS[s] ?? s;
      await this.activity.log({
        ticketId,
        actorUserId: actorId,
        type: ACTIVITY_TYPE[movingTo] ?? 'TASK_STATUS_CHANGED',
        summary: movingTo === COMPLETED_TASK_STATUS
          // Completion names what the task cost (client request).
          ? `"${task.title}" completed — ${hoursText(await this.taskHours(ticketId, taskId))} support hours spent`
          : `Task "${task.title}": ${label(existing.status)} → ${label(movingTo)}`
          + (reopening ? ` — reopened: ${reopenNote}` : '')
          // The planner's record (client request): the block it booked, and how late it finished.
          + (booksBlock ? ` — ${hoursText(logHours)} h booked from its planner block` : '')
          + (overrun ? ` — finished ${overrun} min after its planned end` : '')
          // Names who could not finish it, so the record reads on its own.
          + (unfinished ? ` — ${existing.assigneeName ?? 'unassigned'}: ${outcomeNote}` : '')
          + (cancelling ? ` — ${outcomeNote}` : ''),
        meta: { taskId, from: existing.status, to: movingTo, ...(reopening && { reopenNote }) },
      });
    }
    // The category stays ticked when its tasks complete (client request): the tick
    // marks that technical help was needed and never has to be cleared to resolve.
    if (reticks && entry) {
      await this.prisma.ticketTechAssistance.update({
        where: { id: entry.id }, data: { status: TECH_OPEN, completedAt: null, completedById: null },
      });
      const label = (await categoryLabels(this.prisma, clientId, true)).get(entry.category) ?? entry.category;
      await this.activity.log({
        ticketId, actorUserId: actorId, type: 'TECH_ASSISTANCE_REQUESTED',
        summary: `Technical assistance needed again: ${label} (its task "${task.title}" was reopened)`,
      });
    }

    // Resolved waits on the head's decision, and Unable to complete is news to them,
    // so tell them (the head acting themselves is filtered out below).
    if (movingTo === UNRESOLVED_TASK_STATUS || movingTo === NOT_COMPLETED_TASK_STATUS || movingTo === RESOLVED_TASK_STATUS) {
      const holders = ticket.technicians?.map((t) => t.user.id) ?? [];
      const heads = (lead ? [lead] : holders).filter((id) => id !== actorId);
      const resolved = movingTo === RESOLVED_TASK_STATUS;
      await this.notifications.notifyMany(heads, {
        clientId, ticketId,
        type: resolved ? 'TASK_RESOLVED' : 'TASK_UNRESOLVED',
        title: resolved ? 'Task resolved — mark it completed'
          : movingTo === NOT_COMPLETED_TASK_STATUS ? 'Task unable to complete' : 'Task not resolved',
        // Bells name a task by its description (client request: the description is the task's one text).
        body: resolved ? `"${taskBellText(task)}" — ${existing.assigneeName ?? 'the consultant'} has finished it` : `"${taskBellText(task)}" — ${outcomeNote}`,
        link: `/tickets/${ticketId}?tab=tasks`,
      });
    }
    return task;
  }

  /**
   * The ticket side acknowledges finished tasks, several at once (client request).
   * Only the ticket's functional authority — its agent or functional lead — or an
   * Admin, and only on a task that is Completed, Cancelled or Unable to complete:
   * a Resolved task still waits for its judge. Every task must be acknowledged
   * before the ticket resolves (`assertTasksComplete`); a later status move clears it.
   */
  async acknowledge(ticketId: string, clientId: string, taskIds: string[], actorId: string, viewer: TicketViewer) {
    const ticket = await this.tickets.findOne(ticketId, clientId, viewer);
    await this.tickets.assertTicketOpen(ticket, clientId, 'acknowledging its tasks');
    if (!viewer.roles.includes('Admin') && !(await this.ownsTicket(ticketId, viewer.id))) {
      throw new ForbiddenException("Only the ticket's agent, its functional lead or an Admin can acknowledge tasks");
    }
    const ids = [...new Set(taskIds)];
    const tasks = await this.prisma.ticketTask.findMany({
      where: { id: { in: ids }, ticketId },
      select: { id: true, taskNumber: true, title: true, status: true, acknowledgedAt: true },
      orderBy: { taskNumber: 'asc' },
    });
    if (tasks.length !== ids.length) throw new NotFoundException('Task not found');
    const unfinished = tasks.filter((t) => !(SETTLED_TASK_STATUSES as string[]).includes(t.status));
    if (unfinished.length) {
      const codes = unfinished.map((t) => taskCode(t.taskNumber)).join(', ');
      throw new BadRequestException(
        `${codes} ${unfinished.length === 1 ? 'is' : 'are'} not finished — only a Completed, Cancelled or Unable to complete task can be acknowledged`,
      );
    }
    const fresh = tasks.filter((t) => !t.acknowledgedAt);
    if (fresh.length) {
      await this.prisma.ticketTask.updateMany({
        where: { id: { in: fresh.map((t) => t.id) }, acknowledgedAt: null },
        data: { acknowledgedAt: new Date(), acknowledgedById: actorId },
      });
      await this.activity.log({
        ticketId, actorUserId: actorId, type: 'TASKS_ACKNOWLEDGED',
        summary: `Acknowledged ${fresh.length === 1 ? 'task' : `${fresh.length} tasks`}: `
          + fresh.map((t) => `${taskCode(t.taskNumber)} "${t.title}"`).join(', '),
        meta: { taskIds: fresh.map((t) => t.id) },
      });
    }
    return { acknowledged: fresh.length };
  }

  /**
   * Takes an acknowledgement back (client request): an acknowledged task stays
   * acknowledged through a ticket reopen, and this is how the ticket side says
   * it wants another look. Same people as `acknowledge`; the ticket must be open.
   */
  async unacknowledge(ticketId: string, clientId: string, taskIds: string[], actorId: string, viewer: TicketViewer) {
    const ticket = await this.tickets.findOne(ticketId, clientId, viewer);
    await this.tickets.assertTicketOpen(ticket, clientId, 'unacknowledging its tasks');
    if (!viewer.roles.includes('Admin') && !(await this.ownsTicket(ticketId, viewer.id))) {
      throw new ForbiddenException("Only the ticket's agent, its functional lead or an Admin can unacknowledge tasks");
    }
    const ids = [...new Set(taskIds)];
    const tasks = await this.prisma.ticketTask.findMany({
      where: { id: { in: ids }, ticketId },
      select: { id: true, taskNumber: true, title: true, acknowledgedAt: true },
      orderBy: { taskNumber: 'asc' },
    });
    if (tasks.length !== ids.length) throw new NotFoundException('Task not found');
    const acked = tasks.filter((t) => t.acknowledgedAt);
    if (acked.length) {
      await this.prisma.ticketTask.updateMany({
        where: { id: { in: acked.map((t) => t.id) } },
        data: { acknowledgedAt: null, acknowledgedById: null },
      });
      await this.activity.log({
        ticketId, actorUserId: actorId, type: 'TASKS_UNACKNOWLEDGED',
        summary: `Unacknowledged ${acked.length === 1 ? 'task' : `${acked.length} tasks`}: `
          + acked.map((t) => `${taskCode(t.taskNumber)} "${t.title}"`).join(', '),
        meta: { taskIds: acked.map((t) => t.id) },
      });
    }
    return { unacknowledged: acked.length };
  }

  /** A technical task is closed by its head once the assignee has completed it. */
  async close(ticketId: string, taskId: string, clientId: string, actorId: string, viewer: TicketViewer) {
    await this.tickets.findOne(ticketId, clientId, viewer);
    const task = await this.prisma.ticketTask.findFirst({ where: { id: taskId, ticketId } });
    if (!task) throw new NotFoundException('Task not found');
    const lead = await this.taskLead(task);
    if (!lead) throw new BadRequestException('Only a technical assistance task is closed after review');
    if (task.status !== COMPLETED_TASK_STATUS) throw new BadRequestException('Only a completed task can be closed');
    if (!viewer.roles.includes('Admin') && lead !== viewer.id) {
      throw new ForbiddenException('Only the technical lead or an Admin can close this task');
    }
    if (task.reviewedAt) return task;
    const updated = await this.prisma.ticketTask.update({
      where: { id: taskId },
      data: { reviewedAt: new Date(), reviewedByName: await this.assigneeName(actorId) },
    });
    await this.activity.log({
      ticketId, actorUserId: actorId, type: 'TASK_CLOSED', summary: `Task "${task.title}" reviewed and closed`,
      meta: { taskId },
    });
    return updated;
  }

  /**
   * How often a task has been reopened (pulled out of Completed / Unable to
   * complete) and when the latest reopen started the current time round.
   */
  private async reopenRound(taskId: string): Promise<{ count: number; since: Date | null }> {
    const events = await this.prisma.ticketTaskStatusEvent.findMany({
      where: {
        taskId,
        OR: [
          { fromStatus: { in: [COMPLETED_TASK_STATUS, NOT_COMPLETED_TASK_STATUS] }, toStatus: { not: NOT_COMPLETED_TASK_STATUS } },
          { fromStatus: RESOLVED_TASK_STATUS, toStatus: { in: RESOLVED_REOPEN_TARGETS } },
        ],
      },
      orderBy: { at: 'desc' },
      select: { at: true },
    });
    return { count: events.length, since: events[0]?.at ?? null };
  }

  /**
   * A task is only done once the work on it has been booked. `TicketWorklog` is
   * the billable record, written by the log-time prompt the edit screen raises on
   * a status change — so a task ticked done against an empty timesheet is one
   * nobody entered time for, and settling it would silently under-bill the
   * contract, the same hole `assertTimeLogged` closes at the ticket level.
   */
  private async assertTaskTimeLogged(
    ticketId: string,
    taskId: string,
    title: string,
    outcome: 'done' | 'unable to complete' | 'resolved' = 'done',
  ) {
    // A ticket charged by its estimated hours bills nothing from logged time, so
    // booking hours on its tasks is optional (client request).
    const ticket = await this.prisma.ticket.findUnique({ where: { id: ticketId }, select: { chargeByEstimate: true } });
    if (ticket?.chargeByEstimate) return;
    // A reopened task starts a fresh round (client request): its new finish needs
    // time booked since the reopen. The task's total stays the sum of every round.
    const { since } = await this.reopenRound(taskId);
    const totals = await this.prisma.ticketWorklog.aggregate({
      where: { ticketId, taskId, ...(since && { createdAt: { gte: since } }) },
      _sum: { hours: true },
    });
    if (!(Number(totals._sum.hours ?? 0) > 0)) {
      throw new BadRequestException(
        `Log the time spent on "${title}" before marking it ${outcome}`,
      );
    }
  }

  /**
   * Stamp one status change and re-derive the task's hours from the whole trail.
   *
   * The stamp is taken **here**, server-side, rather than sent by the client —
   * the record is of when the status actually moved, not of what a browser
   * claimed. Re-deriving from the full trail rather than adding to a counter
   * means a corrected event fixes itself, the same way ticket worklog hours are
   * an on-read aggregate rather than a stored total.
   */
  private async recordStatusChange(
    existing: { id: string; ticketId: string; status: string },
    toStatus: string,
    actorId: string,
    note: string | null = null,
    resolutionNotes: string | null = null,
  ): Promise<number> {
    await this.prisma.ticketTaskStatusEvent.create({
      data: {
        taskId: existing.id,
        ticketId: existing.ticketId,
        fromStatus: existing.status,
        toStatus,
        note,
        resolutionNotes,
        actorUserId: actorId,
        // Denormalised, like TicketMessage.authorName — the trail then renders
        // without a join, and keeps naming whoever acted even if they leave.
        actorName: await this.assigneeName(actorId),
        at: new Date(),
      },
    });
    const events = await this.prisma.ticketTaskStatusEvent.findMany({
      where: { taskId: existing.id },
      select: { toStatus: true, at: true },
      orderBy: { at: 'asc' },
    });
    return hoursFromEvents(events);
  }

  async remove(ticketId: string, taskId: string, clientId: string, viewer: TicketViewer) {
    const ticket = await this.tickets.findOne(ticketId, clientId, viewer);
    await this.tickets.assertTicketOpen(ticket, clientId, 'changing its tasks');
    const existing = await this.prisma.ticketTask.findFirst({ where: { id: taskId, ticketId } });
    if (!existing) throw new NotFoundException('Task not found');
    // The record of unfinished work is not the assignee's to erase.
    if (existing.status === NOT_COMPLETED_TASK_STATUS && !viewer.roles.includes('Admin')) {
      throw new ForbiddenException('Only an Admin can delete a task marked Unable to complete');
    }
    // A consultant handed a task does not get to erase it — and the support
    // hours that go with it (client request). Deleting is the ticket's owner's,
    // the category's technical head's or an Admin's call; the assignee uses the
    // task's status (e.g. Not resolved) instead.
    if (existing.assigneeUserId === viewer.id && !(await this.isHead(ticketId, existing, viewer))) {
      throw new ForbiddenException("A task assigned to you can be deleted only by the ticket's consultant, the category's technical consultant or an Admin");
    }
    // The hours logged against the task go with it, credited back to the
    // customer's support-hours pool. Must run *before* the delete: the worklog
    // link is `SetNull`, so once the task is gone there is nothing left to find
    // them by. The task's own `hoursSpent` is audit only and charges nothing, so
    // there is no second reversal to make — its status events and comments go by
    // cascade.
    // A TR on its way to production keeps its task (TR Review): cancel it first.
    await assertNoLiveTransports(this.prisma, 'TICKET_TASK', taskId, 'deleting the task');
    const removed = await this.tickets.dropWorklogsForTask(ticketId, taskId, clientId, viewer);
    await this.prisma.ticketTask.delete({ where: { id: taskId } });
    // Ticking a category is raising its task (client request), so deleting the
    // category's last task unticks it — the category is withdrawn with it.
    let categoryWithdrawn: string | null = null;
    if (existing.techAssistanceId) {
      const left = await this.prisma.ticketTask.count({ where: { techAssistanceId: existing.techAssistanceId } });
      const entry = left ? null : await this.prisma.ticketTechAssistance.findUnique({ where: { id: existing.techAssistanceId } });
      if (entry) {
        await this.prisma.ticketTechAssistance.delete({ where: { id: entry.id } });
        categoryWithdrawn = (await categoryLabels(this.prisma, clientId, true)).get(entry.category) ?? entry.category;
        await this.activity.log({
          ticketId, actorUserId: viewer.id, type: 'TECH_ASSISTANCE_WITHDRAWN',
          summary: `Technical assistance withdrawn: ${categoryWithdrawn} (its last task was deleted)`,
        });
      }
    }
    return { message: 'Task deleted', worklogsRemoved: removed.count, hoursRemoved: removed.hours, categoryWithdrawn };
  }
}

/**
 * A task's history, one entry per round (client request): a reopen ends a round
 * and starts the next. Each carries the hours booked in it (`TicketWorklog`, by
 * when they were booked — the same split `reopenRound` makes), the move that
 * settled it, its resolution notes (an ended round's from the reopen's snapshot,
 * the current one's from the task) and, when it was reopened, by whom and why.
 */
function taskRounds(
  task: {
    createdAt: Date; status: string; resolutionNotes: string | null;
    statusEvents: { fromStatus: string | null; toStatus: string; at: Date; actorUserId: string | null; actorName: string | null; note: string | null; resolutionNotes: string | null }[];
  },
  logs: { hours: unknown; createdAt: Date }[],
  names: Map<string, string>,
) {
  // Live full name; the stored name only for someone since deleted.
  const who = (e: { actorUserId: string | null; actorName: string | null }) =>
    (e.actorUserId && names.get(e.actorUserId)) || e.actorName;
  const isReopen = (e: { fromStatus: string | null; toStatus: string }) => isReopenMove(e.fromStatus, e.toStatus);
  const finishing = [RESOLVED_TASK_STATUS, COMPLETED_TASK_STATUS, NOT_COMPLETED_TASK_STATUS, 'CANCELLED'] as string[];
  const reopens = task.statusEvents.filter(isReopen);
  const starts = [task.createdAt, ...reopens.map((e) => e.at)];
  return starts.map((start, i) => {
    const ended = reopens[i] ?? null;
    const within = (d: Date) => d >= start && (!ended || d < ended.at);
    const hours = logs.filter((l) => within(l.createdAt)).reduce((sum, l) => sum + Number(l.hours), 0);
    const settled = [...task.statusEvents].reverse().find((e) => within(e.at) && finishing.includes(e.toStatus));
    const current = !ended && [RESOLVED_TASK_STATUS, COMPLETED_TASK_STATUS].includes(task.status);
    return {
      round: i + 1,
      hours: round4(hours),
      // Why it was cancelled / not completed, when that is how it was settled.
      settled: settled ? { status: settled.toStatus, at: settled.at, by: who(settled), reason: settled.note } : null,
      // An ended round: as it stood when reopened, else as it was settled with.
      resolutionNotes: ended
        ? ended.resolutionNotes ?? settled?.resolutionNotes ?? null
        : current ? task.resolutionNotes : null,
      reopened: ended ? { at: ended.at, by: who(ended), reason: ended.note } : null,
    };
  });
}

/** Resolved back to these is a reopen too (client request): the work was not done. */
const RESOLVED_REOPEN_TARGETS = ['OPEN', RUNNING_TASK_STATUS];

/**
 * A reopen: out of Completed / Unable to complete to anything but the latter, or
 * out of Resolved back to work. It needs the reopen right and a reason, and starts
 * a new round (time, history). One rule for the move, `reopenRound` and the history.
 */
function isReopenMove(from: string | null, to: string | null): boolean {
  if (!from || !to || from === to) return false;
  if (from === COMPLETED_TASK_STATUS || from === NOT_COMPLETED_TASK_STATUS) return to !== NOT_COMPLETED_TASK_STATUS;
  return from === RESOLVED_TASK_STATUS && RESOLVED_REOPEN_TARGETS.includes(to);
}
