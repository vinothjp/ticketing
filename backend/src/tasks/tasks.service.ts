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
  RUNNING_TASK_STATUS,
  SETTLED_TASK_STATUSES,
  TASK_STATUS_LABELS,
  UNRESOLVED_TASK_STATUS,
} from './task-status';
import {
  functionalPool, techAssistanceEnabled, technicalTaskTeam, TECH_COMPLETED,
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

  private async holdsTicket(ticketId: string, userId: string): Promise<boolean> {
    return !!(await this.prisma.ticketTechnician.findFirst({ where: { ticketId, userId }, select: { id: true } }));
  }

  /** The technical (secondary) consultant of the category a task sits under. */
  private async ownsCategory(techAssistanceId: string | null | undefined, userId: string): Promise<boolean> {
    if (!techAssistanceId) return false;
    const entry = await this.prisma.ticketTechAssistance.findUnique({
      where: { id: techAssistanceId }, select: { consultantUserId: true },
    });
    return entry?.consultantUserId === userId;
  }

  /**
   * A task's head: the ticket's functional owner, the technical consultant of
   * its category, or an Admin. They judge it — "Not completed", close, reopen.
   */
  private async isHead(ticketId: string, task: { techAssistanceId?: string | null }, viewer: TicketViewer) {
    return viewer.roles.includes('Admin')
      || (await this.holdsTicket(ticketId, viewer.id))
      || (await this.ownsCategory(task.techAssistanceId, viewer.id));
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
  ) {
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
  private async assertMayEdit(ticketId: string, task: { assigneeUserId: string | null; techAssistanceId?: string | null }, viewer: TicketViewer) {
    if (viewer.roles.includes('Admin')) return;
    if (task.assigneeUserId && task.assigneeUserId === viewer.id) return;
    if (await this.ownsCategory(task.techAssistanceId, viewer.id)) return;
    const holds = await this.prisma.ticketTechnician.findFirst({
      where: { ticketId, userId: viewer.id },
      select: { id: true },
    });
    if (holds) return;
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
  private async assertMayReopen(ticketId: string, viewer: TicketViewer, techAssistanceId?: string | null) {
    if (viewer.roles.includes('Admin')) return;
    if (await this.ownsCategory(techAssistanceId, viewer.id)) return;
    const holds = await this.prisma.ticketTechnician.findFirst({
      where: { ticketId, userId: viewer.id },
      select: { id: true },
    });
    if (holds) return;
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
    const ownsTicket = await this.prisma.ticketTechnician.findFirst({
      where: { ticketId, userId: viewer.id },
      select: { id: true },
    });
    return ownsTicket
      ? {}
      // A technical consultant also sees every task of their own category.
      : { OR: [{ assigneeUserId: viewer.id }, { techAssistance: { consultantUserId: viewer.id } }] };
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
    if (dto.techAssistanceId) {
      entry = await this.prisma.ticketTechAssistance.findFirst({ where: { id: dto.techAssistanceId, ticketId } });
      if (!entry) throw new NotFoundException('Technical assistance category not found on this ticket');
      if (entry.status === TECH_COMPLETED) {
        throw new BadRequestException('That technical assistance is completed — reopen it before adding tasks');
      }
      if (!isAdmin && entry.consultantUserId !== viewer.id) {
        throw new ForbiddenException("Only that category's technical consultant or an Admin can add its tasks");
      }
      assigneeUserId ??= entry.consultantUserId;
    } else if (enforced) {
      if (dto.technicalAssistance) {
        throw new BadRequestException('Mark technical assistance needed on the ticket, then add the task under its category');
      }
      if (!isAdmin && !(await this.holdsTicket(ticketId, viewer.id))) {
        throw new ForbiddenException("Only the ticket's consultant or an Admin can add a functional task");
      }
    }
    if (enforced && assigneeUserId) await this.assertMayHold(clientId, ticket, entry, assigneeUserId);
    if (dto.followsTaskId) {
      const previous = await this.prisma.ticketTask.findFirst({ where: { id: dto.followsTaskId, ticketId } });
      if (!previous || previous.status !== NOT_COMPLETED_TASK_STATUS) {
        throw new BadRequestException('A follow-up task takes over from a task marked Not completed');
      }
      if (assigneeUserId && assigneeUserId === previous.assigneeUserId) {
        throw new BadRequestException('Give the follow-up task to another consultant');
      }
    }
    const technical = !!entry || !!dto.technicalAssistance;
    if (technical && !entry) {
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
        technicalAssistance: technical && !entry,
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
    const outcomeNote = dto.outcomeNote?.trim() ?? '';
    const entry = existing.techAssistanceId
      ? await this.prisma.ticketTechAssistance.findUnique({ where: { id: existing.techAssistanceId } })
      : null;
    if (movingTo && entry?.status === TECH_COMPLETED) {
      throw new BadRequestException('That technical assistance is completed — reopen it before changing its tasks');
    }
    if (reopening) {
      await this.assertMayReopen(ticketId, viewer, existing.techAssistanceId);
      if (!reopenNote) {
        throw new BadRequestException('Say why this task is being reopened');
      }
    } else if (movingTo === NOT_COMPLETED_TASK_STATUS) {
      // The head's verdict, never the assignee's own.
      if (!(await this.isHead(ticketId, existing, viewer))) {
        throw new ForbiddenException(
          "Only the ticket's consultant, the category's technical consultant or an Admin can mark a task not completed",
        );
      }
    } else if (movingTo) {
      // A head may also send a "Not resolved" task back to work.
      const headResumes = existing.status === UNRESOLVED_TASK_STATUS && (await this.isHead(ticketId, existing, viewer));
      if (!headResumes) this.assertMayTrack(existing, viewer);
    }
    if (unfinished) {
      if (!outcomeNote) throw new BadRequestException('Say why the work was not finished');
      if (!existing.assigneeUserId) throw new BadRequestException('This task was never assigned to anyone');
    }
    const handingOver = dto.assigneeUserId !== undefined && (dto.assigneeUserId || null) !== existing.assigneeUserId;
    if (handingOver) {
      if (UNFINISHED.includes(movingTo ?? existing.status)) {
        throw new BadRequestException('This task stays against the consultant who could not finish it — add a follow-up task instead');
      }
      if (dto.assigneeUserId && (await techAssistanceEnabled(this.prisma, clientId))) {
        await this.assertMayHold(clientId, ticket, entry, dto.assigneeUserId);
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
    if (movingTo === 'DONE' || unfinished) {
      await this.assertTaskTimeLogged(ticketId, taskId, existing.title, movingTo === 'DONE' ? 'done' : 'not completed');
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
          // Any move unsigns an earlier close.
          reviewedAt: null,
          reviewedByName: null,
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
    // "Not resolved" waits on the head's decision, so tell them.
    if (movingTo === UNRESOLVED_TASK_STATUS) {
      const holders = ticket.technicians?.map((t) => t.user.id) ?? [];
      const heads = (entry ? [entry.consultantUserId] : holders).filter((id) => id !== actorId);
      await this.notifications.notifyMany(heads, {
        clientId, ticketId, type: 'TASK_UNRESOLVED', title: 'Task not resolved',
        body: `"${task.title}" — ${outcomeNote}`, link: `/tickets/${ticketId}?tab=tasks`,
      });
    }
    return task;
  }

  /** A technical task is closed by its head once the assignee has completed it. */
  async close(ticketId: string, taskId: string, clientId: string, actorId: string, viewer: TicketViewer) {
    await this.tickets.findOne(ticketId, clientId, viewer);
    const task = await this.prisma.ticketTask.findFirst({ where: { id: taskId, ticketId } });
    if (!task) throw new NotFoundException('Task not found');
    if (!task.techAssistanceId) throw new BadRequestException('Only a technical assistance task is closed after review');
    if (task.status !== COMPLETED_TASK_STATUS) throw new BadRequestException('Only a completed task can be closed');
    if (!viewer.roles.includes('Admin') && !(await this.ownsCategory(task.techAssistanceId, viewer.id))) {
      throw new ForbiddenException("Only the category's technical consultant or an Admin can close this task");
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
    outcome: 'done' | 'not completed' = 'done',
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
      throw new ForbiddenException('Only an Admin can delete a task marked Not completed');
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
    return { message: 'Task deleted', worklogsRemoved: removed.count, hoursRemoved: removed.hours };
  }
}
