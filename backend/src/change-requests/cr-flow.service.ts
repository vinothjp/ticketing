import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ChangeRequestsService } from './change-requests.service';
import { CrNotifyService } from './cr-notify.service';
import { logCrActivity, reopensBy, TASK_REOPENED } from './cr-activity';
import { assertCoversChildren, assertDueInWindow, assertWithinParent } from './cr-task-window';
import { crAgentCandidates, crTaskAssignees } from './cr-product';
import { CAB_STAGE, type ApprovalKind } from './change-stage';
import type { CreateCrTaskDto, UpdateCrTaskDto } from './dto/change-request.dto';
import {
  assertCrTaskTransportsReleased, assertNoLiveTransports, assertTrRequiredChange,
} from '../transports/transport-rules';

type Actor = { id: string; username?: string; roles?: string[] };
type CustomerActor = { id: string; clientId: string; customerCompanyId: string };

const KIND_LABEL: Record<ApprovalKind, string> = {
  CHARGE: 'acceptance of the charge',
  FSD: 'functional specification',
  QUOTE: 'commercial amount',
};

/**
 * The commercial flow on a change request (client request):
 *   Submission — an Admin reviews it: Commercial or Free, and the FSD
 *     approval agent. Commercial asks the customer to accept the charge.
 *   Planning — the FSD agent sends the FSD for the customer's approval. A Free
 *     change then waits here for an Admin to pick the functional agent.
 *   Commercial — an Admin sends the commercial amount for approval, then picks
 *     the functional agent, which moves the change to Implementation.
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

  async review(id: string, dto: { billing: string; fsdAgentUserId?: string; comment?: string }, clientId: string, actor: Actor) {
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

    // The FSD approval agent is picked only once it is settled who pays: on a
    // Free change straight away, on a commercial one after the customer has
    // accepted the charge (client request).
    let agent: { id: string; name: string | null; username: string } | null = null;
    if (dto.fsdAgentUserId) {
      const agentAllowed = dto.billing === 'FREE' || (!billingChanged && charge?.status === 'APPROVED');
      if (!agentAllowed) {
        throw new BadRequestException('The FSD approval agent is picked once the customer has accepted the charge');
      }
      agent = await this.pickFunctionalConsultant(clientId, cr, dto.fsdAgentUserId, cr.fsdAgentUserId, 'FSD approval agent');
    }
    const agentChanged = !!agent && agent.id !== cr.fsdAgentUserId;
    // The review belongs to Submission: once the CR has moved on, the agent is fixed too.
    if (agentChanged && cr.reviewedAt && !atSubmission) {
      throw new BadRequestException('The FSD approval agent can only be changed at the Submission stage');
    }
    // Back to Commercial: whoever was named under Free waits for the charge too.
    const clearAgent = billingChanged && dto.billing === 'COMMERCIAL' && !!cr.fsdAgentUserId;
    const firstReview = !cr.reviewedAt;
    if (!billingChanged && !agentChanged && !firstReview && !reask) {
      await this.leaveSubmission(id, clientId, actor);
      return this.crs.findOne(id, clientId, actor);
    }

    const comment = dto.comment?.trim() || null;
    await this.prisma.$transaction(async (tx) => {
      await tx.changeRequest.update({
        where: { id },
        data: {
          billing: dto.billing,
          ...(agent ? { fsdAgentUserId: agent.id, fsdAgentName: agent.name?.trim() || agent.username } : {}),
          ...(clearAgent ? { fsdAgentUserId: null, fsdAgentName: null } : {}),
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
        this.notify.fire(clientId, resent ? 'CR_CHARGE_RESENT' : commercial ? 'CR_CHARGE_SENT' : 'CR_REVIEWED_FREE', id, {
          actorId: actor.id,
          money: commercial,
          bellTitle: commercial ? 'Change request is chargeable — please accept' : 'Change request accepted free of charge',
          vars: { comment },
        });
      }
    }
    if (!agent || !agentChanged) {
      await this.leaveSubmission(id, clientId, actor);
      return this.crs.findOne(id, clientId, actor);
    }
    const agentName = agent.name?.trim() || agent.username;
    await logCrActivity(this.prisma, {
      clientId, changeRequestId: id, actorUserId: actor.id, type: 'FSD_AGENT_ASSIGNED',
      summary: `FSD approval agent: ${agentName}`,
    });
    this.notify.fire(clientId, 'CR_FSD_AGENT_ASSIGNED', id, {
      actorId: actor.id,
      bellTitle: 'Change request assigned to you for the FSD',
      vars: { agentName },
    });
    await this.leaveSubmission(id, clientId, actor);
    return this.crs.findOne(id, clientId, actor);
  }

  /**
   * One of the client's own Functional consultants for the CR's product (client
   * request) — what both agents are picked from; an older CR with no product,
   * any active staff member. `current` may stay even if no longer listed.
   */
  private async pickFunctionalConsultant(
    clientId: string,
    cr: { customerCompanyId: string | null; productId: string | null; moduleId: string | null },
    userId: string, current: string | null, what: string,
  ) {
    const agent = await this.prisma.user.findFirst({
      where: { id: userId, clientId, customerCompanyId: null, isActive: true },
      select: { id: true, name: true, username: true },
    });
    if (!agent) throw new BadRequestException(`Pick an active staff member as the ${what}`);
    const candidates = await crAgentCandidates(this.prisma, clientId, cr);
    if (candidates && !candidates.some((c) => c.id === agent.id) && agent.id !== current) {
      throw new BadRequestException("Pick one of the client's functional consultants for this product");
    }
    return agent;
  }

  /**
   * Submission ends with the review (client request — no Save to press): once
   * the FSD approval agent is named on a free change, or on a commercial one
   * whose charge the customer accepted, the change moves on to Planning.
   */
  private async leaveSubmission(id: string, clientId: string, actor: Actor) {
    const cr = await this.crs.findOne(id, clientId);
    if ((cr.stage ?? 'Submission') !== 'Submission' || !cr.billing || !cr.fsdAgentUserId) return;
    if (cr.billing === 'COMMERCIAL' && (await this.crs.latestApproval(id, 'CHARGE'))?.status !== 'APPROVED') return;
    await this.crs.advanceStage(id, 'Planning', clientId, actor);
  }

  /**
   * The functional agent (client request): picked by an Admin once the
   * customer has approved the commercial amount (at Commercial) — on a Free
   * change, the FSD (at Planning; an internal one needs no FSD). The pick saves
   * on its own; the stage's Save is what then moves the change on to
   * Implementation (client request). Same list as the FSD agent, and it may be
   * the same person.
   */
  async assignFunctionalAgent(id: string, userId: string, clientId: string, actor: Actor) {
    this.crs.assertAdmin(actor, 'pick the functional agent');
    const cr = await this.crs.findOne(id, clientId);
    this.crs.assertNotClosed(cr);
    const pickStage = cr.billing === 'FREE' ? 'Planning' : CAB_STAGE;
    if (!cr.billing || cr.stage !== pickStage) {
      throw new BadRequestException(`The functional agent is picked at the ${pickStage} stage`);
    }
    if (cr.billing === 'COMMERCIAL' && (await this.crs.latestApproval(id, 'QUOTE'))?.status !== 'APPROVED') {
      throw new BadRequestException('The functional agent is picked once the customer has approved the commercial amount');
    }
    if (cr.billing === 'FREE' && cr.changeSource !== 'INTERNAL' && (await this.crs.latestApproval(id, 'FSD'))?.status !== 'APPROVED') {
      throw new BadRequestException('The functional agent is picked once the customer has approved the FSD');
    }
    const agent = await this.pickFunctionalConsultant(clientId, cr, userId, cr.functionalAgentUserId, 'functional agent');
    const agentName = agent.name?.trim() || agent.username;
    if (agent.id !== cr.functionalAgentUserId) {
      await this.prisma.changeRequest.update({
        where: { id }, data: { functionalAgentUserId: agent.id, functionalAgentName: agentName, updatedBy: actor.id },
      });
      await logCrActivity(this.prisma, {
        clientId, changeRequestId: id, actorUserId: actor.id, type: 'AGENT_ASSIGNED', summary: `Functional agent: ${agentName}`,
      });
      this.notify.fire(clientId, 'CR_AGENT_ASSIGNED', id, {
        actorId: actor.id,
        bellTitle: 'Change request assigned to you',
        vars: { agentName },
      });
    }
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
   * An approval's audit grid (client request — one grid per kind, the same on
   * every stage): every time it was sent, oldest first, with what went with it
   * (the FSD's files, the amount), both comments and the customer's decision.
   * Who may read which kind is the routes' call.
   */
  async approvalHistory(id: string, kind: ApprovalKind) {
    const rows = await this.prisma.changeRequestApproval.findMany({
      where: { changeRequestId: id, kind, status: { not: 'WITHDRAWN' } },
      orderBy: { requestedAt: 'asc' },
      select: {
        id: true, status: true, files: true, amount: true, deliveryDate: true, requestComment: true, reason: true,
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

  async sendFsd(id: string, dto: { comments?: string }, file: Express.Multer.File | undefined, clientId: string, actor: Actor) {
    const cr = await this.crs.findOne(id, clientId);
    if (!this.crs.handles(cr, actor)) throw new ForbiddenException('Only the FSD approval agent or an Admin can send the FSD');
    if (!cr.billing || cr.stage !== 'Planning') {
      throw new BadRequestException('The FSD is sent for approval at the Planning stage');
    }
    if (cr.changeSource === 'INTERNAL') throw new BadRequestException('An internal change has no customer to approve an FSD');
    await this.assertCanAsk(id, 'FSD');
    if (!file) throw new BadRequestException('Choose the FSD document to upload');
    const comments = dto.comments?.trim() || null;
    // One send is one FSD (client request): the file uploaded with it lives on
    // the approval row alone, so a rejection leaves nothing behind for the next
    // send and a later upload can never rewrite what was decided on.
    const files = [{ fileName: file.originalname, filePath: `/uploads/change-requests/${file.filename}`, url: null }];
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
      vars: { comment: comments },
    });
    return this.listApprovals(id, actor);
  }

  async sendQuote(id: string, dto: { amount: number; deliveryDate: string; comment?: string }, clientId: string, actor: Actor) {
    this.crs.assertAdmin(actor, 'enter the commercial amount');
    const cr = await this.crs.findOne(id, clientId);
    // The amount is asked at Commercial (client request), after the FSD.
    if (cr.billing !== 'COMMERCIAL' || cr.stage !== CAB_STAGE) {
      throw new BadRequestException('The commercial amount is sent at the Commercial stage of a commercial change');
    }
    if ((await this.crs.latestApproval(id, 'FSD'))?.status !== 'APPROVED') {
      throw new BadRequestException('The customer must approve the functional specification first');
    }
    await this.assertCanAsk(id, 'QUOTE');
    const amount = new Prisma.Decimal(dto.amount.toFixed(2));
    const comment = dto.comment?.trim() || null;
    // The agreed delivery date goes with the amount (client request) — never in the past.
    const deliveryDate = new Date(dto.deliveryDate);
    if (Number.isNaN(deliveryDate.getTime())) throw new BadRequestException('Enter the agreed delivery date');
    if (dto.deliveryDate.slice(0, 10) < new Date().toISOString().slice(0, 10)) {
      throw new BadRequestException('The agreed delivery date cannot be in the past');
    }
    await this.prisma.$transaction([
      this.prisma.changeRequest.update({ where: { id }, data: { commercialAmount: amount, agreedDeliveryDate: deliveryDate, updatedBy: actor.id } }),
      this.prisma.changeRequestApproval.create({ data: { clientId, changeRequestId: id, kind: 'QUOTE', amount, deliveryDate, requestedById: actor.id, requestComment: comment } }),
    ]);
    await logCrActivity(this.prisma, {
      clientId, changeRequestId: id, actorUserId: actor.id, type: 'QUOTE_SENT', summary: 'Commercial amount sent for approval',
    });
    this.notify.fire(clientId, 'CR_QUOTE_SENT', id, {
      actorId: actor.id,
      money: true,
      bellTitle: 'Commercial amount needs your approval',
      vars: { comment },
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
      this.notify.fire(actor.clientId, kind === 'CHARGE' ? 'CR_CHARGE_REJECTED' : kind === 'FSD' ? 'CR_FSD_REJECTED' : 'CR_QUOTE_REJECTED', id, {
        actorId: actor.id,
        money: kind !== 'FSD',
        bellTitle: `Customer rejected the ${KIND_LABEL[kind]}`,
        vars: { reason },
      });
    } else if (kind === 'CHARGE') {
      this.notify.fire(actor.clientId, 'CR_CHARGE_ACCEPTED', id, {
        actorId: actor.id,
        money: true,
        bellTitle: 'Customer accepted the charge',
        vars: { reason },
      });
    } else if (kind === 'FSD') {
      // The FSD approved ends a commercial change's Planning: on to Commercial by
      // itself (client request). A Free change waits there for an Admin to pick
      // the functional agent.
      if (cr.billing === 'COMMERCIAL') {
        await this.crs.autoAdvance(id, actor.clientId, 'Planning', CAB_STAGE, actor.id, 'FSD approved by the customer');
      }
      this.notify.fire(actor.clientId, 'CR_FSD_APPROVED', id, {
        actorId: actor.id,
        bellTitle: 'Customer approved the functional specification',
        vars: { reason },
      });
    } else {
      // The amount approved: the change waits at Commercial for an Admin to
      // pick the functional agent, which moves it to Implementation (client request).
      this.notify.fire(actor.clientId, 'CR_QUOTE_APPROVED', id, {
        actorId: actor.id,
        money: true,
        bellTitle: 'Commercial amount approved',
        vars: { reason },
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
    this.notify.fire(actor.clientId, 'CR_REVIEW_SUBMITTED', id, {
      actorId: actor.id,
      bellTitle: cr.customerReview ? 'Customer updated their review' : 'Customer submitted their review',
      vars: { review: notes },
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
    this.notify.fire(clientId, 'CR_CLOSED', id, {
      actorId: actor.id,
      bellTitle: `${cr.crNumber} has been closed`,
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
      vars: { message: text },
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

  /**
   * The tasks with their hours (client request): a task's Time spent is the sum
   * of its entries; a parent's, the sum of everything beneath it (time goes on
   * the leaves, as status does).
   */
  async listTasks(id: string) {
    const rows = await this.prisma.changeRequestTask.findMany({
      where: { changeRequestId: id }, orderBy: [{ sortOrder: 'asc' }, { taskNumber: 'asc' }],
      include: { timeLogs: { orderBy: { createdAt: 'asc' } }, transports: { select: { status: true } } },
    });
    const own = new Map(rows.map((t) => [t.id, t.timeLogs.reduce((n, l) => n + Number(l.hours), 0)]));
    const kids = new Map<string, string[]>();
    for (const t of rows) if (t.parentTaskId) kids.set(t.parentTaskId, [...(kids.get(t.parentTaskId) ?? []), t.id]);
    const total = (tid: string, seen = new Set<string>()): number => {
      if (seen.has(tid)) return 0;
      seen.add(tid);
      return (own.get(tid) ?? 0) + (kids.get(tid) ?? []).reduce((n, k) => n + total(k, seen), 0);
    };
    const round = (n: number) => Math.round(n * 100) / 100;
    const reopens = await reopensBy(this.prisma, id, TASK_REOPENED, 'taskId');
    return this.withNames(rows.map(({ timeLogs, transports, ...t }) => ({
      ...t,
      // The TR column: each TR's status (the TR Review screen holds the rest).
      transportStatuses: transports.map((x) => x.status),
      timeSpent: round(total(t.id)),
      timeLogs: timeLogs.map((l) => ({ ...l, hours: Number(l.hours) })),
      reopens: reopens.get(t.id) ?? [],
    })));
  }

  /**
   * Hours on a task while it is worked (client request — like a UAT defect):
   * its assignee, the functional agent or an Admin, on a leaf task that is not
   * Completed (a Completed task's time went in with its completion; more work
   * means moving it back first).
   */
  async logTaskTime(id: string, taskId: string, dto: { hours: number; note?: string }, clientId: string, actor: Actor) {
    const cr = await this.crs.findOne(id, clientId);
    this.crs.assertNotClosed(cr);
    this.crs.assertStageOpen(cr, 'Implementation', 'Implementation is complete — its tasks can no longer be changed');
    const task = await this.prisma.changeRequestTask.findFirst({ where: { id: taskId, changeRequestId: id } });
    if (!task) throw new NotFoundException('Task not found');
    if (!this.isAgentOrAdmin(cr, actor) && task.assigneeUserId !== actor.id) {
      throw new ForbiddenException('Only the assignee, the functional agent or an Admin can log time');
    }
    if (await this.prisma.changeRequestTask.count({ where: { parentTaskId: taskId } })) {
      throw new BadRequestException('Log time on its sub-tasks — a task with sub-tasks adds theirs up');
    }
    if (task.status === 'DONE') throw new BadRequestException('This task is Completed — move it back to In progress to log more time');
    if (!(Number(dto.hours) > 0)) throw new BadRequestException('Hours must be greater than zero');
    await this.prisma.changeRequestTaskTime.create({ data: await this.timeEntry(taskId, dto.hours, dto.note, actor) });
    return this.listTasks(id);
  }

  private async timeEntry(taskId: string, hours: number, note: string | undefined, actor: Actor) {
    const u = await this.prisma.user.findUnique({ where: { id: actor.id }, select: { name: true, username: true } });
    return {
      taskId, hours: new Prisma.Decimal(Number(hours).toFixed(2)), note: note?.trim() || null,
      userId: actor.id, userName: u?.name?.trim() || u?.username || null,
    };
  }

  /** The task assignee list for a CR (client request) — see `crTaskAssignees`. */
  async taskAssignees(id: string, clientId: string) {
    const cr = await this.crs.findOne(id, clientId);
    const users = await crTaskAssignees(this.prisma, clientId, cr);
    return { scoped: users !== null, users: users ?? [] };
  }

  // An active staff member from the CR's assignee list; the task's current
  // assignee is always allowed to stay (they may predate the rule).
  private async assertAssignee(
    clientId: string, userId: string | null | undefined,
    cr: { customerCompanyId: string | null; productId: string | null; moduleId: string | null; functionalAgentUserId: string | null },
    current?: string | null,
  ) {
    if (!userId) return null;
    const u = await this.prisma.user.findFirst({ where: { id: userId, clientId, customerCompanyId: null, isActive: true }, select: { id: true } });
    if (!u) throw new BadRequestException('Pick an active staff member as the assignee');
    if (userId !== current) {
      const allowed = await crTaskAssignees(this.prisma, clientId, cr);
      if (allowed && !allowed.some((a) => a.id === userId)) {
        throw new BadRequestException("Pick one of the client's consultants for this product as the assignee");
      }
    }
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
    this.crs.assertNotClosed(cr);
    // The tasks are Implementation's: fixed once the change moves on (client request).
    this.crs.assertStageOpen(cr, 'Implementation', 'Implementation is complete — its tasks can no longer be changed');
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
    this.crs.assertNotClosed(cr);
    // The tasks are Implementation's: fixed once the change moves on (client request).
    this.crs.assertStageOpen(cr, 'Implementation', 'Implementation is complete — its tasks can no longer be changed');
    if (!this.isAgentOrAdmin(cr, actor)) throw new ForbiddenException('Only the functional agent or an Admin can add tasks');
    const assignee = await this.assertAssignee(clientId, dto.assigneeUserId, cr);
    assertDueInWindow(dto.dueDate ? new Date(dto.dueDate) : null, cr);
    // A sub-task hangs off a task of the same CR.
    const parentTaskId = dto.parentTaskId || null;
    const parent = parentTaskId
      ? await this.prisma.changeRequestTask.findFirst({ where: { id: parentTaskId, changeRequestId: id }, select: { id: true, dueDate: true } })
      : null;
    if (parentTaskId && !parent) throw new BadRequestException('The parent task is not on this change request');
    assertWithinParent(dto.dueDate ? new Date(dto.dueDate) : null, parent?.dueDate);
    // TRs go on leaf tasks, like time: a task with TRs can't gain sub-tasks, and a
    // parent marked TR required hands the tick down to its first sub-task.
    const parentTr = parent ? await this.prisma.changeRequestTask.findUnique({ where: { id: parent.id }, select: { trRequired: true } }) : null;
    if (parent && parentTr?.trRequired) await assertNoLiveTransports(this.prisma, 'CR_TASK', parent.id, 'adding sub-tasks to it');
    const trRequired = !!dto.trRequired || !!parentTr?.trRequired;
    if (trRequired) await assertTrRequiredChange(this.prisma, 'CR_TASK', { parentId: id, required: true });
    const task = await this.prisma.$transaction(async (tx) => {
      const last = await tx.changeRequestTask.aggregate({ where: { changeRequestId: id }, _max: { taskNumber: true } });
      const lastSibling = await tx.changeRequestTask.aggregate({ where: { changeRequestId: id, parentTaskId }, _max: { sortOrder: true } });
      return tx.changeRequestTask.create({
        data: {
          clientId, changeRequestId: id, taskNumber: (last._max.taskNumber ?? 0) + 1,
          parentTaskId, sortOrder: (lastSibling._max.sortOrder ?? 0) + 1,
          title: dto.title.trim(), description: dto.description?.trim() || null,
          assigneeUserId: assignee, dueDate: dto.dueDate ? new Date(dto.dueDate) : null, createdBy: actor.id,
          trRequired,
        },
      });
    });
    if (parent && parentTr?.trRequired) {
      await this.prisma.changeRequestTask.update({ where: { id: parent.id }, data: { trRequired: false } });
    }
    // Its parent gains a child: the parent's status is now read off its children.
    await this.syncTaskAncestors(parentTaskId);
    // The email needs the assignee's address — resolve it once here.
    if (task.assigneeUserId) {
      const u = await this.prisma.user.findUnique({ where: { id: task.assigneeUserId }, select: { id: true, email: true, name: true, username: true } });
      if (u && u.id !== actor.id) {
        this.notify.fire(clientId, 'CR_TASK_ASSIGNED', id, {
          actorId: actor.id, people: { TASK_ASSIGNEE: [u] }, bellTitle: `Task assigned: ${task.title}`,
          vars: { taskTitle: task.title },
        });
      }
    }
    return (await this.withNames([task]))[0];
  }

  async updateTask(id: string, taskId: string, dto: UpdateCrTaskDto, clientId: string, actor: Actor) {
    const cr = await this.crs.findOne(id, clientId);
    this.crs.assertNotClosed(cr);
    // The tasks are Implementation's: fixed once the change moves on (client request).
    this.crs.assertStageOpen(cr, 'Implementation', 'Implementation is complete — its tasks can no longer be changed');
    const task = await this.prisma.changeRequestTask.findFirst({ where: { id: taskId, changeRequestId: id } });
    if (!task) throw new NotFoundException('Task not found');
    const manager = this.isAgentOrAdmin(cr, actor);
    const assigneeOnly = !manager && task.assigneeUserId === actor.id;
    if (!manager && !assigneeOnly) throw new ForbiddenException('You cannot change this task');
    // The assignee moves their own task's status; everything else is the functional agent's or an Admin's.
    const trRequiredChanges = dto.trRequired !== undefined && dto.trRequired !== task.trRequired;
    if (assigneeOnly && (dto.title !== undefined || dto.description !== undefined || dto.assigneeUserId !== undefined || dto.dueDate !== undefined || trRequiredChanges)) {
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
    // Completed needs time on the task (client request — as a UAT defect's
    // Fixed): hours entered with the move are booked with it; with none, the
    // task must already carry logged time (a reopen's re-completion therefore
    // asks nothing). A Completed task keeps its assignee until moved back.
    const completing = statusMoves && dto.status === 'DONE';
    // Taking a Completed task back to work needs the reason (client request).
    const reopening = statusMoves && task.status === 'DONE' && (dto.status === 'OPEN' || dto.status === 'IN_PROGRESS');
    const reopenNote = dto.reopenNote?.trim();
    if (reopening && !reopenNote) throw new BadRequestException('Give the reason for reopening the task');
    const bookNow = completing && Number(dto.logHours) > 0;
    if (completing && !bookNow && !(await this.prisma.changeRequestTaskTime.count({ where: { taskId } }))) {
      throw new BadRequestException('Log the time the task took to mark it Completed');
    }
    // TR required (SAP S/4HANA): the tick, Completed waiting for its TRs to be
    // Released, and no cancelling while a TR is still on its way (TR Review).
    if (trRequiredChanges && dto.trRequired && ['DONE', 'CANCELLED'].includes(dto.status ?? task.status)) {
      throw new BadRequestException(`"${task.title}" is finished — move it back to In progress to mark it TR required`);
    }
    if (trRequiredChanges) {
      if (await this.prisma.changeRequestTask.count({ where: { parentTaskId: taskId } })) {
        throw new BadRequestException('A task with sub-tasks carries no TRs — mark its sub-tasks TR required');
      }
      await assertTrRequiredChange(this.prisma, 'CR_TASK', { parentId: id, taskId, required: !!dto.trRequired });
    }
    if (completing && (dto.trRequired ?? task.trRequired)) await assertCrTaskTransportsReleased(this.prisma, taskId, task.title);
    if (statusMoves && dto.status === 'CANCELLED') await assertNoLiveTransports(this.prisma, 'CR_TASK', taskId, 'cancelling the task');
    const staysDone = (dto.status ?? task.status) === 'DONE';
    if (dto.assigneeUserId !== undefined && (dto.assigneeUserId || null) !== task.assigneeUserId && staysDone) {
      throw new BadRequestException('This task is Completed — move it back to In progress to reassign it');
    }
    const data: Prisma.ChangeRequestTaskUpdateInput = {};
    if (dto.title !== undefined) data.title = dto.title.trim();
    if (dto.description !== undefined) data.description = dto.description?.trim() || null;
    if (trRequiredChanges) data.trRequired = !!dto.trRequired;
    if (statusMoves) data.status = dto.status;
    if (dto.dueDate !== undefined) {
      data.dueDate = dto.dueDate ? new Date(dto.dueDate) : null;
      const due = data.dueDate as Date | null;
      assertDueInWindow(due, cr);
      // Inside its main task's due date, and never before its own sub-tasks'.
      if (task.parentTaskId) {
        const parent = await this.prisma.changeRequestTask.findUnique({ where: { id: task.parentTaskId }, select: { dueDate: true } });
        assertWithinParent(due, parent?.dueDate);
      }
      const children = await this.prisma.changeRequestTask.findMany({ where: { parentTaskId: taskId }, select: { dueDate: true } });
      assertCoversChildren(due, children.map((c) => c.dueDate));
    }
    let newAssignee: string | null | undefined;
    if (dto.assigneeUserId !== undefined) {
      newAssignee = await this.assertAssignee(clientId, dto.assigneeUserId, cr, task.assigneeUserId);
      data.assigneeUserId = newAssignee;
    }
    const [updated] = await this.prisma.$transaction([
      this.prisma.changeRequestTask.update({ where: { id: taskId }, data }),
      ...(bookNow ? [this.prisma.changeRequestTaskTime.create({ data: await this.timeEntry(taskId, Number(dto.logHours), dto.logNote, actor) })] : []),
    ]);
    if (statusMoves) await this.syncTaskAncestors(task.parentTaskId);
    if (reopening) {
      await logCrActivity(this.prisma, {
        clientId, changeRequestId: id, actorUserId: actor.id, type: TASK_REOPENED,
        summary: `Reopened task "${updated.title}": ${reopenNote}`, meta: { taskId, reason: reopenNote },
      });
    }
    if (newAssignee && newAssignee !== task.assigneeUserId) {
      const u = await this.prisma.user.findUnique({ where: { id: newAssignee }, select: { id: true, email: true, name: true, username: true } });
      if (u && u.id !== actor.id) {
        this.notify.fire(clientId, 'CR_TASK_ASSIGNED', id, {
          actorId: actor.id, people: { TASK_ASSIGNEE: [u] }, bellTitle: `Task assigned: ${updated.title}`,
          vars: { taskTitle: updated.title },
        });
      }
    }
    return (await this.withNames([updated]))[0];
  }

  async removeTask(id: string, taskId: string, clientId: string, actor: Actor) {
    const cr = await this.crs.findOne(id, clientId);
    this.crs.assertNotClosed(cr);
    // The tasks are Implementation's: fixed once the change moves on (client request).
    this.crs.assertStageOpen(cr, 'Implementation', 'Implementation is complete — its tasks can no longer be changed');
    if (!this.isAgentOrAdmin(cr, actor)) throw new ForbiddenException('Only the functional agent or an Admin can delete tasks');
    const task = await this.prisma.changeRequestTask.findFirst({ where: { id: taskId, changeRequestId: id }, select: { id: true, parentTaskId: true } });
    if (!task) throw new NotFoundException('Task not found');
    // A TR on its way to production keeps its task (TR Review): cancel it first.
    await assertNoLiveTransports(this.prisma, 'CR_TASK', taskId, 'deleting the task');
    // Its sub-tasks move up a level, to where it stood (the WBS rule).
    await this.prisma.$transaction([
      this.prisma.changeRequestTask.updateMany({ where: { parentTaskId: taskId }, data: { parentTaskId: task.parentTaskId } }),
      this.prisma.changeRequestTask.delete({ where: { id: taskId } }),
    ]);
    await this.syncTaskAncestors(task.parentTaskId);
    return { ok: true };
  }
}
