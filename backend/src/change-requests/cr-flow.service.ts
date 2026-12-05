import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ChangeRequestsService } from './change-requests.service';
import { CrNotifyService } from './cr-notify.service';
import { logCrActivity } from './cr-activity';
import { crAgentCandidates } from './cr-product';
import { CAB_STAGE, type ApprovalKind } from './change-stage';
import type { CreateCrTaskDto, UpdateCrTaskDto } from './dto/change-request.dto';

type Actor = { id: string; username?: string; roles?: string[] };
type CustomerActor = { id: string; clientId: string; customerCompanyId: string };

const KIND_LABEL: Record<ApprovalKind, string> = {
  CHARGE: 'acceptance of the charge',
  FSD: 'functional specification',
  QUOTE: 'commercial amount',
};

/**
 * The commercial flow on a change request (client request):
 *   Submission — an Admin reviews it: Commercial or Free, and the functional
 *     agent. Commercial asks the customer to accept the charge.
 *   Planning — the functional agent sends the FSD for the customer's approval.
 *   CAB Evaluation — an Admin sends the commercial amount for approval.
 * Money is the Admins' and the customer's only: a non-Admin never reads the
 * charge or amount approvals, and money notices skip them (`money` on fire()).
 * Plus the CR's chat and its implementation tasks. Every notice goes through
 * the Email Configuration (`CrNotifyService`).
 */
/**
 * A parent task's status, read off its children (the Projects WBS rule, client
 * request). Cancelled children don't count; all of them cancelled → Cancelled;
 * all the rest Completed → Completed; none started → Open; else In progress.
 */
export const crTaskRollup = (children: string[]) => {
  const live = children.filter((s) => s !== 'CANCELLED');
  if (!live.length) return 'CANCELLED';
  if (live.every((s) => s === 'DONE')) return 'DONE';
  if (live.every((s) => s === 'OPEN')) return 'OPEN';
  return 'IN_PROGRESS';
};

@Injectable()
export class CrFlowService {
  constructor(
    private prisma: PrismaService,
    private crs: ChangeRequestsService,
    private notify: CrNotifyService,
  ) {}

  private async nameOf(userId: string) {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true, username: true } });
    return u?.name?.trim() || u?.username || null;
  }

  private isAgentOrAdmin(cr: { functionalAgentUserId: string | null }, actor: Actor) {
    return this.crs.isAdmin(actor) || (!!cr.functionalAgentUserId && cr.functionalAgentUserId === actor.id);
  }

  // ---- Review (Submission) -------------------------------------------------

  async review(id: string, dto: { billing: string; functionalAgentUserId?: string; comment?: string }, clientId: string, actor: Actor) {
    this.crs.assertAdmin(actor, 'review a change request');
    const cr = await this.crs.findOne(id, clientId);
    const atSubmission = (cr.stage ?? 'Submission') === 'Submission';
    const charge = await this.crs.latestApproval(id, 'CHARGE');

    const billingChanged = dto.billing !== cr.billing;
    if (billingChanged) {
      if (!atSubmission) {
        throw new BadRequestException('Commercial / Free can only be changed at the Submission stage');
      }
      if (dto.billing === 'COMMERCIAL' && cr.changeSource === 'INTERNAL') {
        throw new BadRequestException('An internal change has no customer to charge — it can only be Free');
      }
      if (charge?.status === 'APPROVED') {
        throw new BadRequestException('The customer has already accepted the charge — it stays Commercial');
      }
    }
    // Still commercial after the customer turned the charge down: ask again,
    // with the Admin's new comment — round after round until it is accepted.
    const reask = !billingChanged && dto.billing === 'COMMERCIAL' && atSubmission
      && (!charge || charge.status === 'REJECTED' || charge.status === 'WITHDRAWN');

    // The functional agent is picked only once it is settled who pays: on a
    // Free change straight away, on a commercial one after the customer has
    // accepted the charge (client request).
    let agent: { id: string; name: string | null; username: string } | null = null;
    if (dto.functionalAgentUserId) {
      const agentAllowed = dto.billing === 'FREE' || (!billingChanged && charge?.status === 'APPROVED');
      if (!agentAllowed) {
        throw new BadRequestException('The functional agent is picked once the customer has accepted the charge');
      }
      agent = await this.prisma.user.findFirst({
        where: { id: dto.functionalAgentUserId, clientId, customerCompanyId: null, isActive: true },
        select: { id: true, name: true, username: true },
      });
      if (!agent) throw new BadRequestException('Pick an active staff member as the functional agent');
      // A CR on a product takes its agent from the client's own Functional
      // consultants for it (client request); an older CR, any staff member.
      const candidates = await crAgentCandidates(this.prisma, clientId, cr);
      if (candidates && !candidates.some((c) => c.id === agent!.id) && agent.id !== cr.functionalAgentUserId) {
        throw new BadRequestException("Pick one of the client's functional consultants for this product");
      }
    }
    const agentChanged = !!agent && agent.id !== cr.functionalAgentUserId;
    // The review belongs to Submission: once the CR has moved on, the agent is fixed too.
    if (agentChanged && cr.reviewedAt && !atSubmission) {
      throw new BadRequestException('The functional agent can only be changed at the Submission stage');
    }
    // Back to Commercial: whoever was named under Free waits for the charge too.
    const clearAgent = billingChanged && dto.billing === 'COMMERCIAL' && !!cr.functionalAgentUserId;
    const firstReview = !cr.reviewedAt;
    if (!billingChanged && !agentChanged && !firstReview && !reask) return this.crs.findOne(id, clientId, actor);

    const comment = dto.comment?.trim() || null;
    await this.prisma.$transaction(async (tx) => {
      await tx.changeRequest.update({
        where: { id },
        data: {
          billing: dto.billing,
          ...(agent ? { functionalAgentUserId: agent.id, functionalAgentName: agent.name?.trim() || agent.username } : {}),
          ...(clearAgent ? { functionalAgentUserId: null, functionalAgentName: null } : {}),
          ...(firstReview ? { reviewedAt: new Date(), reviewedById: actor.id } : {}),
          updatedBy: actor.id,
        },
      });
      if (billingChanged) {
        // A pending acceptance asked under the old decision no longer applies.
        await tx.changeRequestApproval.updateMany({
          where: { changeRequestId: id, kind: 'CHARGE', status: 'PENDING' },
          data: { status: 'WITHDRAWN' },
        });
      }
      if ((billingChanged || reask) && dto.billing === 'COMMERCIAL') {
        await tx.changeRequestApproval.create({
          data: { clientId, changeRequestId: id, kind: 'CHARGE', requestedById: actor.id, requestComment: comment },
        });
      }
    });

    if (billingChanged || firstReview || reask) {
      const commercial = dto.billing === 'COMMERCIAL';
      const resent = reask && !firstReview;
      await logCrActivity(this.prisma, {
        clientId, changeRequestId: id, actorUserId: actor.id, type: 'REVIEWED',
        summary: resent ? 'Charge sent to the customer again to accept'
          : commercial ? 'Reviewed — commercial; sent to the customer to accept the charge' : 'Reviewed — free of charge',
      });
      if (cr.changeSource !== 'INTERNAL') {
        this.notify.fire(clientId, 'CR_REVIEWED', id, {
          actorId: actor.id,
          money: commercial,
          bellTitle: commercial ? 'Change request is chargeable — please accept' : 'Change request accepted free of charge',
          client: commercial
            ? {
                subject: `[Change Request - Commercial] - ${cr.crNumber}`,
                intro: 'We have reviewed your change request. It is chargeable: please open it and accept the charge so that we can prepare the functional specification. The amount will follow for your approval.',
                sections: [{ title: 'Comments', body: comment }],
              }
            : {
                subject: `[Change Request - Free] - ${cr.crNumber}`,
                intro: 'We have reviewed your change request. It will be done free of charge, and work will begin shortly.',
              },
          staff: {
            subject: `[Change Request Reviewed] - ${cr.crNumber}`,
            intro: resent ? 'The charge has been sent to the customer again to accept.' : `The change request has been reviewed as ${commercial ? 'commercial' : 'free'}.`,
          },
        });
      }
    }
    if (!agent || !agentChanged) return this.crs.findOne(id, clientId, actor);
    const agentName = agent.name?.trim() || agent.username;
    await logCrActivity(this.prisma, {
      clientId, changeRequestId: id, actorUserId: actor.id, type: 'AGENT_ASSIGNED',
      summary: `Functional agent: ${agentName}`,
    });
    this.notify.fire(clientId, 'CR_AGENT_ASSIGNED', id, {
      actorId: actor.id,
      bellTitle: 'Change request assigned to you',
      agent: {
        subject: `[Change Request Assigned] - ${cr.crNumber}`,
        intro: 'You have been assigned as the functional agent on this change request.',
      },
      staff: {
        subject: `[Change Request Assigned] - ${cr.crNumber}`,
        intro: `${agentName} is now the functional agent on this change request.`,
      },
    });
    return this.crs.findOne(id, clientId, actor);
  }

  // ---- Approvals asked of the customer -------------------------------------

  /**
   * The approvals asked of the customer. A non-Admin (the functional agent, a
   * task assignee) gets the FSD alone — the charge and the amount are money.
   */
  listApprovals(id: string, actor?: Actor) {
    const moneyHidden = !!actor && !this.crs.isAdmin(actor);
    return this.prisma.changeRequestApproval.findMany({
      where: { changeRequestId: id, ...(moneyHidden ? { kind: 'FSD' } : {}) },
      orderBy: { requestedAt: 'desc' },
    });
  }

  /**
   * The FSD audit grid (provider side; Admin + functional agent): every FSD
   * sent, oldest first, with its files, both comments and the decision.
   */
  async fsdHistory(id: string) {
    const rows = await this.prisma.changeRequestApproval.findMany({
      where: { changeRequestId: id, kind: 'FSD' },
      orderBy: { requestedAt: 'asc' },
      select: {
        id: true, status: true, files: true, requestComment: true, reason: true,
        requestedById: true, requestedAt: true, decidedByName: true, decidedAt: true,
      },
    });
    const ids = [...new Set(rows.map((r) => r.requestedById).filter((v): v is string => !!v))];
    const users = ids.length
      ? await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, username: true } })
      : [];
    const nameOf = new Map(users.map((u) => [u.id, u.name?.trim() || u.username]));
    return rows.map((r) => ({ ...r, sentByName: r.requestedById ? nameOf.get(r.requestedById) ?? null : null }));
  }

  private async assertCanAsk(id: string, kind: ApprovalKind) {
    const last = await this.crs.latestApproval(id, kind);
    if (last?.status === 'PENDING') throw new BadRequestException(`The ${KIND_LABEL[kind]} is already with the customer`);
    if (last?.status === 'APPROVED') throw new BadRequestException(`The customer has already approved the ${KIND_LABEL[kind]}`);
  }

  async sendFsd(id: string, dto: { comments?: string }, clientId: string, actor: Actor) {
    const cr = await this.crs.findOne(id, clientId);
    if (!this.isAgentOrAdmin(cr, actor)) throw new ForbiddenException('Only the functional agent or an Admin can send the FSD');
    if (cr.billing !== 'COMMERCIAL' || cr.stage !== 'Planning') {
      throw new BadRequestException('The FSD is sent for approval at the Planning stage of a commercial change');
    }
    await this.assertCanAsk(id, 'FSD');
    const comments = dto.comments?.trim() || null;
    // What is attached right now is the version being sent — kept on the row, so
    // a later re-upload never rewrites what an earlier decision was made on.
    // (Removing an attachment leaves its file on disk, so these links hold.)
    const files = (await this.prisma.changeRequestAttachment.findMany({
      where: { changeRequestId: id, entityType: 'fsd' },
      select: { fileName: true, filePath: true, url: true },
      orderBy: { uploadedAt: 'asc' },
    })).map((f) => ({ fileName: f.fileName, filePath: f.filePath, url: f.url }));
    await this.prisma.$transaction([
      this.prisma.changeRequest.update({ where: { id }, data: { fsdComments: comments, updatedBy: actor.id } }),
      this.prisma.changeRequestApproval.create({
        data: { clientId, changeRequestId: id, kind: 'FSD', requestedById: actor.id, requestComment: comments, files },
      }),
    ]);
    await logCrActivity(this.prisma, {
      clientId, changeRequestId: id, actorUserId: actor.id, type: 'FSD_SENT', summary: 'Functional specification sent for approval',
    });
    this.notify.fire(clientId, 'CR_FSD_SENT', id, {
      actorId: actor.id,
      bellTitle: 'Functional specification needs your approval',
      client: {
        subject: `[Functional Specification for Approval] - ${cr.crNumber}`,
        intro: 'The functional specification for your change request is ready. Please open the change request to review and approve it.',
        sections: [{ title: 'Comments', body: comments }],
      },
      staff: {
        subject: `[Functional Specification Sent] - ${cr.crNumber}`,
        intro: 'The functional specification has been sent to the customer for approval.',
      },
    });
    return this.listApprovals(id, actor);
  }

  async sendQuote(id: string, dto: { amount: number; comment?: string }, clientId: string, actor: Actor) {
    this.crs.assertAdmin(actor, 'enter the commercial amount');
    const cr = await this.crs.findOne(id, clientId);
    // The amount is asked at CAB Evaluation (client request), after the FSD.
    if (cr.billing !== 'COMMERCIAL' || cr.stage !== CAB_STAGE) {
      throw new BadRequestException('The commercial amount is sent at the CAB Evaluation stage of a commercial change');
    }
    if ((await this.crs.latestApproval(id, 'FSD'))?.status !== 'APPROVED') {
      throw new BadRequestException('The customer must approve the functional specification first');
    }
    await this.assertCanAsk(id, 'QUOTE');
    const amount = new Prisma.Decimal(dto.amount.toFixed(2));
    const comment = dto.comment?.trim() || null;
    await this.prisma.$transaction([
      this.prisma.changeRequest.update({ where: { id }, data: { commercialAmount: amount, updatedBy: actor.id } }),
      this.prisma.changeRequestApproval.create({ data: { clientId, changeRequestId: id, kind: 'QUOTE', amount, requestedById: actor.id, requestComment: comment } }),
    ]);
    await logCrActivity(this.prisma, {
      clientId, changeRequestId: id, actorUserId: actor.id, type: 'QUOTE_SENT', summary: 'Commercial amount sent for approval',
    });
    this.notify.fire(clientId, 'CR_QUOTE_SENT', id, {
      actorId: actor.id,
      money: true,
      bellTitle: 'Commercial amount needs your approval',
      client: {
        subject: `[Commercial Approval] - ${cr.crNumber}`,
        intro: 'The commercial amount for your change request is ready. Please open the change request to review and approve it.',
        sections: [{ title: 'Comments', body: comment }],
      },
      staff: {
        subject: `[Commercial Amount Sent] - ${cr.crNumber}`,
        intro: 'The commercial amount has been sent to the customer for approval.',
      },
    });
    return this.listApprovals(id);
  }

  /** The customer's decision on one approval asked of them. */
  async customerDecide(id: string, approvalId: string, dto: { decision: string; reason?: string }, actor: CustomerActor) {
    const cr = await this.prisma.changeRequest.findFirst({
      where: { id, clientId: actor.clientId, customerCompanyId: actor.customerCompanyId },
    });
    if (!cr) throw new NotFoundException('Change request not found');
    const approval = await this.prisma.changeRequestApproval.findFirst({ where: { id: approvalId, changeRequestId: id } });
    if (!approval) throw new NotFoundException('Approval not found');
    if (approval.status !== 'PENDING') throw new BadRequestException('This has already been decided');
    const approved = dto.decision === 'APPROVED';
    // The customer's comment is optional on either decision (client request).
    const reason = dto.reason?.trim() || null;
    const kind = approval.kind as ApprovalKind;
    const who = await this.nameOf(actor.id);
    await this.prisma.changeRequestApproval.update({
      where: { id: approvalId },
      data: { status: approved ? 'APPROVED' : 'REJECTED', reason, decidedById: actor.id, decidedByName: who, decidedAt: new Date() },
    });
    await logCrActivity(this.prisma, {
      clientId: actor.clientId, changeRequestId: id, actorUserId: actor.id,
      type: approved ? `${kind}_APPROVED` : `${kind}_REJECTED`,
      summary: `${approved ? 'Approved' : 'Rejected'} the ${KIND_LABEL[kind]}${reason ? ` — ${reason}` : ''}`,
    });

    if (!approved) {
      this.notify.fire(actor.clientId, 'CR_APPROVAL_REJECTED', id, {
        actorId: actor.id,
        money: kind !== 'FSD',
        bellTitle: `Customer rejected the ${KIND_LABEL[kind]}`,
        staff: {
          subject: `[Change Request - Rejected by Customer] - ${cr.crNumber}`,
          intro: `The customer has rejected the ${KIND_LABEL[kind]}.`,
          sections: [{ title: "Customer's comment", body: reason }],
        },
      });
    } else if (kind === 'CHARGE') {
      this.notify.fire(actor.clientId, 'CR_CHARGE_ACCEPTED', id, {
        actorId: actor.id,
        money: true,
        bellTitle: 'Customer accepted the charge',
        staff: {
          subject: `[Change Request - Charge Accepted] - ${cr.crNumber}`,
          intro: 'The customer has accepted that this change is chargeable. It can move to Planning for the functional specification.',
          sections: [{ title: "Customer's comment", body: reason }],
        },
      });
    } else if (kind === 'FSD') {
      this.notify.fire(actor.clientId, 'CR_FSD_APPROVED', id, {
        actorId: actor.id,
        bellTitle: 'Customer approved the functional specification',
        staff: {
          subject: `[Functional Specification Approved] - ${cr.crNumber}`,
          intro: 'The customer has approved the functional specification. The change can move on.',
          sections: [{ title: "Customer's comment", body: reason }],
        },
      });
    } else {
      this.notify.fire(actor.clientId, 'CR_QUOTE_APPROVED', id, {
        actorId: actor.id,
        money: true,
        bellTitle: 'Commercial amount approved',
        staff: {
          subject: `[Commercial Approved] - ${cr.crNumber}`,
          intro: 'The customer has approved the commercial amount. An Admin can now move the change to Implementation.',
          sections: [{ title: "Customer's comment", body: reason }],
        },
      });
    }
    return { ok: true };
  }

  // ---- Review (the customer's) and Close -----------------------------------

  /**
   * The customer writes the Review stage (client request) — while the change
   * sits at Review and until the provider acknowledges it; they may rewrite it
   * until then.
   */
  async customerReview(id: string, dto: { notes: string }, actor: CustomerActor) {
    const cr = await this.prisma.changeRequest.findFirst({
      where: { id, clientId: actor.clientId, customerCompanyId: actor.customerCompanyId },
      select: { stage: true, customerReview: true, reviewAcknowledgedAt: true },
    });
    if (!cr) throw new NotFoundException('Change request not found');
    if (cr.stage !== 'Review') throw new BadRequestException('The review is written at the Review stage');
    if (cr.reviewAcknowledgedAt) throw new BadRequestException('Your review has already been acknowledged');
    const notes = dto.notes?.trim();
    if (!notes) throw new BadRequestException('Write your review first');
    const who = await this.nameOf(actor.id);
    await this.prisma.changeRequest.update({
      where: { id },
      data: { customerReview: notes, customerReviewAt: new Date(), customerReviewByName: who },
    });
    await logCrActivity(this.prisma, {
      clientId: actor.clientId, changeRequestId: id, actorUserId: actor.id, type: 'CUSTOMER_REVIEWED',
      summary: cr.customerReview ? 'Review updated' : 'Review submitted',
    });
    return { ok: true };
  }

  /**
   * An Admin or the functional agent acknowledges the customer's review, which
   * closes the change (client request) — the only way out of Review.
   */
  async acknowledgeReview(id: string, clientId: string, actor: Actor) {
    const cr = await this.crs.findOne(id, clientId);
    if (cr.stage !== 'Review') throw new BadRequestException('Only a change at the Review stage can be acknowledged');
    if (!cr.customerReview?.trim()) throw new BadRequestException('The customer has not written their review yet');
    await this.prisma.changeRequest.update({
      where: { id },
      data: { stage: 'Close', reviewAcknowledgedAt: new Date(), reviewAcknowledgedById: actor.id, updatedBy: actor.id },
    });
    await logCrActivity(this.prisma, {
      clientId, changeRequestId: id, actorUserId: actor.id, type: 'STAGE_CHANGED',
      summary: 'Review acknowledged — change request closed', meta: { from: 'Review', to: 'Close' },
    });
    return this.crs.findOne(id, clientId, actor);
  }

  // ---- Chat ------------------------------------------------------------------

  listMessages(id: string) {
    return this.prisma.changeRequestMessage.findMany({ where: { changeRequestId: id }, orderBy: { createdAt: 'asc' } });
  }

  async postMessage(
    id: string, clientId: string, body: string, files: Express.Multer.File[] | undefined,
    actor: { id: string }, fromCustomer: boolean,
  ) {
    const text = body?.trim();
    if (!text) throw new BadRequestException('Write a message first');
    const cr = await this.prisma.changeRequest.findFirst({ where: { id, clientId }, select: { id: true, crNumber: true } });
    if (!cr) throw new NotFoundException('Change request not found');
    const msg = await this.prisma.changeRequestMessage.create({
      data: {
        clientId, changeRequestId: id, authorUserId: actor.id, authorName: await this.nameOf(actor.id), fromCustomer, body: text,
        attachments: files?.length
          ? files.map((f) => ({ fileName: f.originalname, filePath: `/uploads/change-requests/${f.filename}` }))
          : undefined,
      },
    });
    this.notify.fire(clientId, 'CR_MESSAGE_POSTED', id, {
      actorId: actor.id,
      bellTitle: `New message on ${cr.crNumber}`,
      client: { subject: `[Change Request Message] - ${cr.crNumber}`, intro: 'There is a new message on your change request.', sections: [{ title: 'Message', body: text }] },
      staff: { subject: `[Change Request Message] - ${cr.crNumber}`, intro: 'There is a new message on this change request.', sections: [{ title: 'Message', body: text }] },
    });
    return msg;
  }

  // ---- Implementation tasks --------------------------------------------------

  private async withNames<T extends { assigneeUserId: string | null }>(tasks: T[]) {
    const ids = [...new Set(tasks.map((t) => t.assigneeUserId).filter((x): x is string => !!x))];
    const users = ids.length ? await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, username: true } }) : [];
    const name = new Map(users.map((u) => [u.id, u.name?.trim() || u.username]));
    return tasks.map((t) => ({ ...t, assigneeName: t.assigneeUserId ? name.get(t.assigneeUserId) ?? null : null }));
  }

  async listTasks(id: string) {
    return this.withNames(await this.prisma.changeRequestTask.findMany({
      where: { changeRequestId: id }, orderBy: [{ sortOrder: 'asc' }, { taskNumber: 'asc' }],
    }));
  }

  private async assertAssignee(clientId: string, userId?: string | null) {
    if (!userId) return null;
    const u = await this.prisma.user.findFirst({ where: { id: userId, clientId, customerCompanyId: null, isActive: true }, select: { id: true } });
    if (!u) throw new BadRequestException('Pick an active staff member as the assignee');
    return u.id;
  }

  /**
   * Re-derive `parentId`'s status from its children, then walk up (the Projects
   * WBS rule, client request). Cancelled children are ignored; a parent whose
   * children are all cancelled is cancelled too. Stops at the first ancestor
   * that doesn't change. A task left with no children keeps its last status.
   */
  private async syncTaskAncestors(parentId: string | null) {
    let id = parentId;
    const seen = new Set<string>();
    while (id && !seen.has(id)) {
      seen.add(id);
      const [node, children] = await Promise.all([
        this.prisma.changeRequestTask.findUnique({ where: { id }, select: { status: true, parentTaskId: true } }),
        this.prisma.changeRequestTask.findMany({ where: { parentTaskId: id }, select: { status: true } }),
      ]);
      if (!node || !children.length) return;
      const status = crTaskRollup(children.map((c) => c.status));
      if (status === node.status) return;
      await this.prisma.changeRequestTask.update({ where: { id }, data: { status } });
      id = node.parentTaskId;
    }
  }

  /** Move a task up or down among its siblings — the Admin's or the functional agent's. */
  async moveTask(id: string, taskId: string, direction: 'up' | 'down', clientId: string, actor: Actor) {
    const cr = await this.crs.findOne(id, clientId);
    if (!this.isAgentOrAdmin(cr, actor)) throw new ForbiddenException('Only the functional agent or an Admin can reorder tasks');
    const task = await this.prisma.changeRequestTask.findFirst({ where: { id: taskId, changeRequestId: id }, select: { parentTaskId: true } });
    if (!task) throw new NotFoundException('Task not found');
    const siblings = await this.prisma.changeRequestTask.findMany({
      where: { changeRequestId: id, parentTaskId: task.parentTaskId },
      select: { id: true }, orderBy: [{ sortOrder: 'asc' }, { taskNumber: 'asc' }],
    });
    const order = siblings.map((x) => x.id);
    const idx = order.indexOf(taskId);
    const swap = direction === 'up' ? idx - 1 : idx + 1;
    if (idx < 0 || swap < 0 || swap >= order.length) return { ok: true };
    [order[idx], order[swap]] = [order[swap], order[idx]];
    // Renumber the whole sibling group, so ties left by older rows can't stick.
    await this.prisma.$transaction(order.map((tid, i) => this.prisma.changeRequestTask.update({ where: { id: tid }, data: { sortOrder: i + 1 } })));
    return { ok: true };
  }

  async createTask(id: string, dto: CreateCrTaskDto, clientId: string, actor: Actor) {
    const cr = await this.crs.findOne(id, clientId);
    if (!this.isAgentOrAdmin(cr, actor)) throw new ForbiddenException('Only the functional agent or an Admin can add tasks');
    const assignee = await this.assertAssignee(clientId, dto.assigneeUserId);
    // A sub-task hangs off a task of the same CR.
    const parentTaskId = dto.parentTaskId || null;
    if (parentTaskId && !(await this.prisma.changeRequestTask.findFirst({ where: { id: parentTaskId, changeRequestId: id }, select: { id: true } }))) {
      throw new BadRequestException('The parent task is not on this change request');
    }
    const task = await this.prisma.$transaction(async (tx) => {
      const last = await tx.changeRequestTask.aggregate({ where: { changeRequestId: id }, _max: { taskNumber: true } });
      const lastSibling = await tx.changeRequestTask.aggregate({ where: { changeRequestId: id, parentTaskId }, _max: { sortOrder: true } });
      return tx.changeRequestTask.create({
        data: {
          clientId, changeRequestId: id, taskNumber: (last._max.taskNumber ?? 0) + 1,
          parentTaskId, sortOrder: (lastSibling._max.sortOrder ?? 0) + 1,
          title: dto.title.trim(), description: dto.description?.trim() || null,
          assigneeUserId: assignee, dueDate: dto.dueDate ? new Date(dto.dueDate) : null, createdBy: actor.id,
        },
      });
    });
    // Its parent gains a child: the parent's status is now read off its children.
    await this.syncTaskAncestors(parentTaskId);
    // The email needs the assignee's address — resolve it once here.
    if (task.assigneeUserId) {
      const u = await this.prisma.user.findUnique({ where: { id: task.assigneeUserId }, select: { id: true, email: true, name: true, username: true } });
      if (u && u.id !== actor.id) {
        this.notify.fire(clientId, 'CR_TASK_ASSIGNED', id, {
          actorId: actor.id, people: { TASK_ASSIGNEE: [u] }, bellTitle: `Task assigned: ${task.title}`,
          agent: { subject: `[Change Request Task Assigned] - ${cr.crNumber}`, intro: `You have been assigned a task on this change request: ${task.title}.` },
        });
      }
    }
    return (await this.withNames([task]))[0];
  }

  async updateTask(id: string, taskId: string, dto: UpdateCrTaskDto, clientId: string, actor: Actor) {
    const cr = await this.crs.findOne(id, clientId);
    const task = await this.prisma.changeRequestTask.findFirst({ where: { id: taskId, changeRequestId: id } });
    if (!task) throw new NotFoundException('Task not found');
    const manager = this.isAgentOrAdmin(cr, actor);
    const assigneeOnly = !manager && task.assigneeUserId === actor.id;
    if (!manager && !assigneeOnly) throw new ForbiddenException('You cannot change this task');
    // The assignee moves their own task's status; everything else is the functional agent's or an Admin's.
    if (assigneeOnly && (dto.title !== undefined || dto.description !== undefined || dto.assigneeUserId !== undefined || dto.dueDate !== undefined)) {
      throw new ForbiddenException('You can only change the status of a task assigned to you');
    }
    if (assigneeOnly && dto.status === 'CANCELLED') {
      throw new ForbiddenException('Only the functional agent or an Admin can cancel a task');
    }
    // A task with sub-tasks takes its status from them (the WBS rule) — a re-pick
    // of the current value is a no-op, any real change is refused.
    const statusMoves = dto.status !== undefined && dto.status !== task.status;
    if (statusMoves && (await this.prisma.changeRequestTask.count({ where: { parentTaskId: taskId } })) > 0) {
      throw new BadRequestException('A task with sub-tasks takes its status from them — change the sub-tasks instead');
    }
    const data: Prisma.ChangeRequestTaskUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title.trim();
    if (dto.description !== undefined) data.description = dto.description?.trim() || null;
    if (statusMoves) data.status = dto.status;
    if (dto.dueDate !== undefined) data.dueDate = dto.dueDate ? new Date(dto.dueDate) : null;
    let newAssignee: string | null | undefined;
    if (dto.assigneeUserId !== undefined) {
      newAssignee = await this.assertAssignee(clientId, dto.assigneeUserId);
      data.assigneeUserId = newAssignee;
    }
    const updated = await this.prisma.changeRequestTask.update({ where: { id: taskId }, data });
    if (statusMoves) await this.syncTaskAncestors(task.parentTaskId);
    if (newAssignee && newAssignee !== task.assigneeUserId) {
      const u = await this.prisma.user.findUnique({ where: { id: newAssignee }, select: { id: true, email: true, name: true, username: true } });
      if (u && u.id !== actor.id) {
        this.notify.fire(clientId, 'CR_TASK_ASSIGNED', id, {
          actorId: actor.id, people: { TASK_ASSIGNEE: [u] }, bellTitle: `Task assigned: ${updated.title}`,
          agent: { subject: `[Change Request Task Assigned] - ${cr.crNumber}`, intro: `You have been assigned a task on this change request: ${updated.title}.` },
        });
      }
    }
    return (await this.withNames([updated]))[0];
  }

  async removeTask(id: string, taskId: string, clientId: string, actor: Actor) {
    const cr = await this.crs.findOne(id, clientId);
    if (!this.isAgentOrAdmin(cr, actor)) throw new ForbiddenException('Only the functional agent or an Admin can delete tasks');
    const task = await this.prisma.changeRequestTask.findFirst({ where: { id: taskId, changeRequestId: id }, select: { id: true, parentTaskId: true } });
    if (!task) throw new NotFoundException('Task not found');
    // Its sub-tasks move up a level, to where it stood (the WBS rule).
    await this.prisma.$transaction([
      this.prisma.changeRequestTask.updateMany({ where: { parentTaskId: taskId }, data: { parentTaskId: task.parentTaskId } }),
      this.prisma.changeRequestTask.delete({ where: { id: taskId } }),
    ]);
    await this.syncTaskAncestors(task.parentTaskId);
    return { ok: true };
  }
}
