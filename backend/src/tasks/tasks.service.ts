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
import {
  COMPLETED_TASK_STATUS,
  NOT_COMPLETED_TASK_STATUS,
  RESOLVED_TASK_STATUS,
  RUNNING_TASK_STATUS,
  SETTLED_TASK_STATUSES,
  TASK_STATUS_LABELS,
  UNRESOLVED_TASK_STATUS,
  DEFAULT_NOT_FINISHED_REASONS,
  NOT_FINISHED_REASON_LIST,
} from './task-status';
import {
  categoryLabels, categoryTeam, functionalPool, techAssistanceEnabled, technicalTaskTeam, TECH_COMPLETED, TECH_OPEN,
  isFunctionalOwner, leadsTicketCategory,
} from '../tickets/tech-assistance';
import { technicalLeadFor } from '../tickets/technical-lead';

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
const UNFINISHED = [UNRESOLVED_TASK_STATUS, NOT_COMPLETED_TASK_STATUS];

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
  ) {}

  private async assigneeName(userId?: string | null) {
    if (!userId) return null;
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { username: true } });
    return u?.username ?? null;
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
  private async taskLead(task: {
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
  private async taskScope(ticketId: string, viewer: TicketViewer) {
    if (viewer.roles.includes('Admin')) return {};
    // The functional side — the ticket's agent and its functional lead — sees the whole board.
    return (await this.ownsTicket(ticketId, viewer.id))
      ? {}
      // A technical lead also sees every task of their category and every task they raised.
      : { OR: [{ assigneeUserId: viewer.id }, { techAssistance: { consultantUserId: viewer.id } }, { createdBy: viewer.id }] };
  }

  async list(ticketId: string, clientId: string, viewer: TicketViewer) {
    await this.tickets.findOne(ticketId, clientId, viewer);
    const scope = await this.taskScope(ticketId, viewer);
    const [tasks, booked] = await Promise.all([
      this.prisma.ticketTask.findMany({
        where: { ticketId, ...scope },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        include: { _count: { select: { comments: true } } },
      }),
      this.bookedHours(ticketId),
    ]);
    return tasks.map(({ _count, ...t }) => ({
      ...t,
      hoursSpent: round4(booked.get(t.id) ?? 0),
      commentCount: _count.comments,
    }));
  }

  /** One task with its full status trail and comments — the task detail dialog. */
  async findOne(ticketId: string, taskId: string, clientId: string, viewer: TicketViewer) {
    await this.tickets.findOne(ticketId, clientId, viewer);
    // Scoped like the list: a task an agent is not shown must not open by id
    // either, or the filter is only a filter on the grid.
    const scope = await this.taskScope(ticketId, viewer);
    const task = await this.prisma.ticketTask.findFirst({
      where: { id: taskId, ticketId, ...scope },
      include: {
        statusEvents: { orderBy: { at: 'asc' } },
        comments: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!task) throw new NotFoundException('Task not found');
    const booked = await this.bookedHours(ticketId);
    return { ...task, hoursSpent: round4(booked.get(task.id) ?? 0) };
  }

  /**
   * Open tasks assigned to a user across all tickets in the tenant — including tasks
   * created by other agents on their own tickets. Non-admins only ever see their own;
   * admins may target another agent via `assigneeId`.
   */
  async myTasks(clientId: string, viewer: TicketViewer, assigneeId?: string) {
    const isAdmin = viewer.roles.includes('Admin');
    const assignee = assigneeId && isAdmin ? assigneeId : viewer.id;
    return this.prisma.ticketTask.findMany({
      where: {
        assigneeUserId: assignee,
        // A cancelled task is settled, so it leaves the queue the same way a
        // completed one does.
        status: { notIn: SETTLED_TASK_STATUSES },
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
      if (entry.status === TECH_COMPLETED) entry = await this.restartCategory(clientId, ticket, entry, actorId);
      assigneeUserId ??= entry.consultantUserId;
    } else if (enforced) {
      const owner = isAdmin || (await this.ownsTicket(ticketId, viewer.id));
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
    const last = await this.prisma.ticketTask.aggregate({
      where: { ticketId },
      _max: { sortOrder: true, taskNumber: true },
    });
    const task = await this.prisma.ticketTask.create({
      data: {
        ticketId,
        taskNumber: (last._max.taskNumber ?? 0) + 1,
        title: dto.title,
        description: dto.description,
        technicalAssistance: technical,
        techAssistanceId: entry?.id,
        followsTaskId: dto.followsTaskId,
        assigneeUserId,
        assigneeName: await this.assigneeName(assigneeUserId),
        dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
        estimatedHours: dto.estimatedHours ?? null,
        sortOrder: (last._max.sortOrder ?? -1) + 1,
        createdBy: actorId,
      },
    });
    await this.activity.log({
      ticketId, actorUserId: actorId, type: 'TASK_ADDED',
      summary: `${technical ? 'Technical assistance task' : 'Task'} added: ${dto.title}`,
    });
    // A task is often raised unassigned and picked up later; only an assignment
    // made here — or a call for technical assistance — is news to anyone. Who
    // hears of it is the Email Configuration's task events.
    if (assigneeUserId || technical) {
      await this.tickets.announceTask(clientId, ticketId, {
        taskTitle: task.title, taskCode: taskCode(task.taskNumber), description: task.description,
        assigneeUserId: assigneeUserId ?? null, actorId, reassigned: false,
        technicalAssistance: technical && !entry && !leadTask,
      });
    }
    return task;
  }

  async update(ticketId: string, taskId: string, clientId: string, dto: UpdateTaskDto, actorId: string, viewer: TicketViewer) {
    const ticket = await this.tickets.findOne(ticketId, clientId, viewer);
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
    const reopening = !!movingTo && movingTo !== NOT_COMPLETED_TASK_STATUS
      && (existing.status === COMPLETED_TASK_STATUS || existing.status === NOT_COMPLETED_TASK_STATUS);
    const reopenNote = dto.reopenNote?.trim() ?? '';
    const unfinished = !!movingTo && UNFINISHED.includes(movingTo);
    let outcomeNote = dto.outcomeNote?.trim() ?? '';
    const entry = existing.techAssistanceId
      ? await this.prisma.ticketTechAssistance.findUnique({ where: { id: existing.techAssistanceId } })
      : null;
    // A technical task's lead — the category's lead, or whoever raised a
    // Tech-labelled task from the Tasks tab — runs it with every status the
    // assignee has, and alone completes it (client request).
    const lead = await this.taskLead(existing);
    const isLead = !!lead && (viewer.roles.includes('Admin') || lead === viewer.id);
    if (movingTo === RESOLVED_TASK_STATUS && !lead) {
      throw new BadRequestException('Resolved is for technical assistance tasks — complete this task instead');
    }
    if (movingTo === COMPLETED_TASK_STATUS && lead && !isLead) {
      throw new ForbiddenException('Only the technical lead can complete a technical task');
    }
    // A completed technical task may be reopened (client request). Pulled back
    // into work under a category someone has since unticked, it ticks it again.
    const settled = (s: string) => (SETTLED_TASK_STATUSES as string[]).includes(s);
    const reticks = !!entry && entry.status === TECH_COMPLETED && !!movingTo && settled(existing.status) && !settled(movingTo);
    if (reopening) {
      await this.assertMayReopen(ticketId, viewer, lead);
      if (!reopenNote) {
        throw new BadRequestException('Say why this task is being reopened');
      }
    } else if (movingTo === NOT_COMPLETED_TASK_STATUS) {
      // The head's verdict, never the assignee's own.
      if (!(await this.isHead(ticketId, existing, viewer))) {
        throw new ForbiddenException(
          "Only the technical lead (for a technical task), the ticket's consultant (for a functional one) or an Admin can mark a task unable to complete",
        );
      }
    } else if (movingTo) {
      // A head may also send a "Not resolved" task back to work.
      const headResumes = existing.status === UNRESOLVED_TASK_STATUS && (await this.isHead(ticketId, existing, viewer));
      if (!headResumes && !isLead) this.assertMayTrack(existing, viewer);
    }
    if (unfinished) {
      if (!outcomeNote) throw new BadRequestException('Say why the work was not finished');
      outcomeNote = await this.notFinishedReason(clientId, outcomeNote);
      if (!existing.assigneeUserId) throw new BadRequestException('This task was never assigned to anyone');
    }
    const handingOver = dto.assigneeUserId !== undefined && (dto.assigneeUserId || null) !== existing.assigneeUserId;
    if (handingOver) {
      if (UNFINISHED.includes(movingTo ?? existing.status)) {
        throw new BadRequestException('This task stays against the consultant who could not finish it — add a follow-up task instead');
      }
      if (dto.assigneeUserId && (await techAssistanceEnabled(this.prisma, clientId))) {
        await this.assertMayHold(clientId, ticket, entry, dto.assigneeUserId, entry ? null : lead);
      }
    }
    // Editing the task itself, as opposed to moving its status.
    if (dto.title !== undefined || dto.description !== undefined || dto.assigneeUserId !== undefined || dto.dueDate !== undefined) {
      await this.assertMayEdit(ticketId, existing, viewer);
    }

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

    // The hours typed on the edit screen's completion prompt, booked as a worklog —
    // that entry, not the status trail, is what charges the customer's
    // support-hours pool. It runs *before* the DONE gate below, so the time just
    // entered is what satisfies it, and before the status is written, so an
    // exhausted pool refuses the whole move rather than settling the task with
    // nothing behind it.
    const logHours = Number(dto.logHours ?? 0);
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
    if (movingTo === 'DONE' || movingTo === RESOLVED_TASK_STATUS || unfinished) {
      await this.assertTaskTimeLogged(ticketId, taskId, existing.title, unfinished ? 'unable to complete' : movingTo === 'DONE' ? 'done' : 'resolved');
    }

    const hours = movingTo
      ? await this.recordStatusChange(existing, movingTo, actorId, reopening ? reopenNote : unfinished ? outcomeNote : null)
      : undefined;

    const task = await this.prisma.ticketTask.update({
      where: { id: taskId },
      data: {
        ...(dto.title !== undefined && { title: dto.title }),
        ...(dto.description !== undefined && { description: dto.description }),
        ...(dto.assigneeUserId !== undefined && {
          assigneeUserId: dto.assigneeUserId || null,
          assigneeName: await this.assigneeName(dto.assigneeUserId),
        }),
        ...(dto.dueDate !== undefined && { dueDate: dto.dueDate ? new Date(dto.dueDate) : null }),
        ...(dto.sortOrder !== undefined && { sortOrder: dto.sortOrder }),
        ...(movingTo && {
          status: movingTo,
          completedAt: movingTo === 'DONE' ? new Date() : null,
          hoursSpent: hours || null,
          // Any move unsigns an earlier close. A technical task is completed by
          // its lead only, so that completion is the review.
          ...(movingTo === COMPLETED_TASK_STATUS && lead
            ? { reviewedAt: new Date(), reviewedByName: await this.assigneeName(actorId) }
            : { reviewedAt: null, reviewedByName: null }),
        }),
        ...(unfinished && { outcomeNote }),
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

    if (movingTo) {
      const label = (s: string) => TASK_STATUS_LABELS[s] ?? s;
      await this.activity.log({
        ticketId,
        actorUserId: actorId,
        type: ACTIVITY_TYPE[movingTo] ?? 'TASK_STATUS_CHANGED',
        summary: `Task "${task.title}": ${label(existing.status)} → ${label(movingTo)}`
          + (reopening ? ` — reopened: ${reopenNote}` : '')
          // Names who could not finish it, so the record reads on its own.
          + (unfinished ? ` — ${existing.assigneeName ?? 'unassigned'}: ${outcomeNote}` : ''),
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

    // "Resolved" and "Not resolved" both wait on the head's decision, so tell them.
    if (movingTo === UNRESOLVED_TASK_STATUS || movingTo === RESOLVED_TASK_STATUS) {
      const holders = ticket.technicians?.map((t) => t.user.id) ?? [];
      const heads = (lead ? [lead] : holders).filter((id) => id !== actorId);
      const resolved = movingTo === RESOLVED_TASK_STATUS;
      await this.notifications.notifyMany(heads, {
        clientId, ticketId,
        type: resolved ? 'TASK_RESOLVED' : 'TASK_UNRESOLVED',
        title: resolved ? 'Task resolved — mark it completed' : 'Task not resolved',
        body: resolved ? `"${task.title}" — ${existing.assigneeName ?? 'the consultant'} has finished it` : `"${task.title}" — ${outcomeNote}`,
        link: `/tickets/${ticketId}?tab=tasks`,
      });
    }
    return task;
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
    const totals = await this.prisma.ticketWorklog.aggregate({
      where: { ticketId, taskId },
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
  ): Promise<number> {
    await this.prisma.ticketTaskStatusEvent.create({
      data: {
        taskId: existing.id,
        ticketId: existing.ticketId,
        fromStatus: existing.status,
        toStatus,
        note,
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
    await this.tickets.findOne(ticketId, clientId, viewer);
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
