import { Injectable, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CrOptionsService } from './cr-options.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CreateChangeRequestDto, CreateCustomerChangeRequestDto, UpdateChangeRequestDto } from './dto/change-request.dto';
import { exportSheet, importTemplate, readSheet, rowReader, asText, errorText, type ImportResult } from '../lib/spreadsheet';
import { CR_IMPORT_COLUMNS, CR_IMPORT_NOTES } from './cr-import-sheet';
import { clientMatcher, picklistMatcher } from '../lib/import-lookups';
import { CR_COLUMNS, type CrSheetRow } from './cr-sheet';
import { CAB_STAGE, CHANGE_STAGES, FSD_AGENT_STAGES, stageIndex, stagesFor } from './change-stage';
import { CrNotifyService } from './cr-notify.service';
import { assertCrWithinContract } from './cr-limits';
import { crAgentCandidates, crProductsFor, resolveCrProduct } from './cr-product';
import { changedCustomerFields, CUSTOMER_SELECT, logCrActivity } from './cr-activity';
import { dueOutsideWindow, windowText } from './cr-task-window';
import { assertCrTransportsInPrd } from '../transports/transport-rules';
import { assertClientActive } from '../customer-companies/client-open-work';

type Actor = { id: string; username?: string; roles?: string[] };
type CustomerActor = { id: string; clientId: string; customerCompanyId: string };

const toDate = (v?: string | null) => (v ? new Date(v) : null);
const trimOrNull = (v?: string | null) => (v && v.trim() ? v.trim() : null);
/**
 * The fields a stage owns — locked, with that stage's notes, once the change
 * has moved past the stage (client request). UAT locks in cr-uat.service.ts.
 */
const STAGE_FIELDS: Record<string, readonly (keyof UpdateChangeRequestDto)[]> = {
  Planning: ['impact', 'risk', 'benefitToCustomer', 'servicesAffected'],
  Implementation: ['crStartDate', 'crEndDate', 'estimatedHours'],
  Release: ['deploymentPlan', 'goLiveChecklist', 'rollbackPlan', 'transportList', 'deploymentDate', 'supportWindow'],
};

@Injectable()
export class ChangeRequestsService {
  constructor(
    private prisma: PrismaService,
    private options: CrOptionsService,
    private notifications: NotificationsService,
    private notify: CrNotifyService,
  ) {}

  isAdmin(actor: Actor) {
    return !!actor.roles?.includes('Admin');
  }

  /**
   * Who on the provider's side sees a CR (client request): Admins see every
   * one. Anyone else only once an Admin has reviewed it and named them its
   * FSD approval agent or functional agent — plus a CR they raised
   * themselves, and one where they hold an implementation task.
   */
  private staffScope(actor: Actor): Prisma.ChangeRequestWhereInput {
    if (this.isAdmin(actor)) return {};
    return {
      OR: [
        { functionalAgentUserId: actor.id, reviewedAt: { not: null } },
        { fsdAgentUserId: actor.id, reviewedAt: { not: null } },
        { createdBy: actor.id },
        { tasks: { some: { assigneeUserId: actor.id } } },
        { uatDefects: { some: { assigneeUserId: actor.id } } },
      ],
    };
  }

  /** The quote is money: only Admins (and the customer) read it. */
  private forViewer<T extends { commercialAmount?: unknown }>(cr: T, actor?: Actor): T {
    return actor && !this.isAdmin(actor) ? { ...cr, commercialAmount: null } : cr;
  }

  /** Refuses a CR this staff member may not see (404, as if it weren't there). */
  async assertVisible(id: string, clientId: string, actor: Actor) {
    const cr = await this.prisma.changeRequest.findFirst({ where: { id, clientId, ...this.staffScope(actor) }, select: { id: true } });
    if (!cr) throw new NotFoundException('Change request not found');
  }

  /**
   * Who handles a CR on the provider side: an Admin and its functional agent —
   * and its FSD approval agent while it is at Submission or Planning, the only
   * stages that are theirs (client request). Anyone else who can see it (a
   * task assignee, an FSD agent after Planning) only reads it and works their
   * own part through its own route.
   */
  async assertHandler(id: string, clientId: string, actor: Actor) {
    if (this.isAdmin(actor)) return;
    const cr = await this.prisma.changeRequest.findFirst({
      where: { id, clientId }, select: { functionalAgentUserId: true, fsdAgentUserId: true, stage: true },
    });
    if (!cr) throw new NotFoundException('Change request not found');
    if (!this.handles(cr, actor)) {
      throw new ForbiddenException('Only an Admin or the functional agent can do this on a change request');
    }
  }

  /** The handler rule itself — see `assertHandler`. */
  handles(cr: { functionalAgentUserId: string | null; fsdAgentUserId: string | null; stage: string | null }, actor: Actor) {
    if (this.isAdmin(actor)) return true;
    if (cr.functionalAgentUserId && cr.functionalAgentUserId === actor.id) return true;
    return !!cr.fsdAgentUserId && cr.fsdAgentUserId === actor.id && FSD_AGENT_STAGES.includes(cr.stage ?? 'Submission');
  }

  assertAdmin(actor: Actor, what: string) {
    if (!this.isAdmin(actor)) throw new ForbiddenException(`Only an Admin can ${what}`);
  }

  /** Who raised it, by full name — a username is often an employee id (client request). */
  private async actorName(actor: Actor) {
    const u = await this.prisma.user.findUnique({ where: { id: actor.id }, select: { username: true, name: true } });
    return u?.name?.trim() || u?.username || actor.username || null;
  }

  async list(clientId: string, opts: { search?: string; status?: string; priority?: string }, actor?: Actor) {
    await this.options.ensureDefaults(clientId);
    const where: Prisma.ChangeRequestWhereInput = { clientId, ...(actor ? this.staffScope(actor) : {}) };
    if (opts.status) where.status = opts.status;
    if (opts.priority) where.priority = opts.priority;
    if (opts.search) {
      const s = opts.search.trim();
      where.OR = [
        { crNumber: { contains: s, mode: 'insensitive' } },
        { title: { contains: s, mode: 'insensitive' } },
        { customer: { contains: s, mode: 'insensitive' } },
        { projectName: { contains: s, mode: 'insensitive' } },
      ];
    }
    const rows = await this.prisma.changeRequest.findMany({ where, orderBy: { createdAt: 'desc' } });
    return rows.map((r) => this.forViewer(r, actor));
  }

  /**
   * The list as a spreadsheet (client request). `ids` is what the list screen
   * is showing — its month, stage, tile and search already applied — and only
   * narrows what the viewer could open anyway (`staffScope`). Rows keep the
   * screen's order.
   */
  async exportSheet(clientId: string, actor: Actor, ids?: string[]) {
    const where: Prisma.ChangeRequestWhereInput = {
      clientId, ...this.staffScope(actor), ...(ids?.length ? { id: { in: ids } } : {}),
    };
    const rows = await this.prisma.changeRequest.findMany({ where, orderBy: { createdAt: 'desc' } });
    const admin = this.isAdmin(actor);
    const [statusOpts, crPriorities, priorities, org] = await Promise.all([
      this.prisma.changeRequestOption.findMany({ where: { clientId, listKey: 'status' }, select: { value: true, label: true } }),
      this.prisma.changeRequestOption.findMany({ where: { clientId, listKey: 'priority' }, select: { value: true, label: true } }),
      this.prisma.picklistOption.findMany({ where: { clientId, listKey: 'priority' }, select: { value: true, label: true } }),
      this.prisma.client.findUnique({ where: { id: clientId }, select: { dateFormat: true } }),
    ]);
    const labelOf = (opts: { value: string; label: string }[], v?: string | null) =>
      v ? opts.find((o) => o.value === v || o.label.toLowerCase() === v.toLowerCase())?.label ?? null : null;
    const order = new Map((ids ?? []).map((id, i) => [id, i]));
    if (order.size) rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const sheet: CrSheetRow[] = rows.map((r) => ({
      crNumber: r.crNumber,
      title: r.title,
      client: r.changeSource === 'INTERNAL' ? 'Internal change' : r.customer?.trim() || '',
      productName: r.productName,
      priority: labelOf(priorities, r.priority) ?? labelOf(crPriorities, r.priority) ?? r.priority ?? '',
      billing: r.billing === 'COMMERCIAL' ? 'Commercial' : r.billing === 'FREE' ? 'Free' : '',
      stage: !admin && r.stage === CAB_STAGE ? 'Planning' : r.stage ?? 'Submission',
      status: labelOf(statusOpts, r.status) ?? r.status ?? '',
      fsdAgentName: r.fsdAgentName,
      functionalAgentName: r.functionalAgentName,
      requiredByDate: r.requiredByDate,
      agreedDeliveryDate: r.agreedDeliveryDate,
      amount: admin && r.commercialAmount != null ? Number(r.commercialAmount) : null,
      createdByName: r.createdByName,
      createdAt: r.createdAt,
    }));
    return exportSheet('Change requests', CR_COLUMNS, sheet, org?.dateFormat);
  }

  async findOne(id: string, clientId: string, actor?: Actor) {
    const cr = await this.prisma.changeRequest.findFirst({ where: { id, clientId, ...(actor ? this.staffScope(actor) : {}) } });
    if (!cr) throw new NotFoundException('Change request not found');
    return this.forViewer(cr, actor);
  }

  // ---- The product a CR is on ---------------------------------------------

  /** The client's products a CR may be raised on (New CR forms). */
  crProducts(clientId: string, customerCompanyId: string) {
    return crProductsFor(this.prisma, clientId, customerCompanyId);
  }

  /**
   * Who may be named FSD approval agent (Submission) or functional agent
   * (Commercial / a Free change's Planning): the client's own
   * Functional consultants for the CR's product / module. `null` for an older
   * CR with no product — any active staff member, as before.
   */
  async agentCandidates(id: string, clientId: string) {
    const cr = await this.findOne(id, clientId);
    const users = await crAgentCandidates(this.prisma, clientId, cr);
    return { scoped: users !== null, users: users ?? [] };
  }

  // ---- Customer-admin approval workflow -----------------------------------

  /** Provider sends a CR to its linked company's admin for approval. */
  async sendForApproval(id: string, clientId: string, actor: Actor) {
    const cr = await this.findOne(id, clientId);
    if (cr.changeSource === 'INTERNAL') {
      throw new BadRequestException('An internal change has no customer to approve it');
    }
    if (!cr.customerCompanyId) {
      throw new BadRequestException('Link a customer name before sending this CR for approval');
    }
    if (cr.approvalStatus === 'PENDING') throw new BadRequestException('Already sent for approval');
    if (cr.approvalStatus === 'APPROVED') throw new BadRequestException('This CR has already been approved by the customer');
    // A customer can't review an empty CR — require the core business content first.
    const missing: string[] = [];
    if (!cr.description?.trim()) missing.push('Description');
    if (missing.length) {
      throw new BadRequestException(`Fill these in before sending for approval: ${missing.join(', ')}`);
    }
    // Re-sending one the customer rejected makes it count against the month again.
    await assertCrWithinContract(this.prisma, clientId, cr, { ...cr, approvalStatus: 'PENDING' }, { createdAt: cr.createdAt, excludeId: id });
    const updated = await this.prisma.changeRequest.update({
      where: { id },
      data: { approvalStatus: 'PENDING', approvalReason: null, decidedById: null, decidedAt: null, updatedBy: actor.id },
    });
    const admins = await this.prisma.user.findMany({
      where: {
        clientId, isActive: true, customerCompanyId: cr.customerCompanyId,
        userRoles: { some: { role: { name: 'CustomerAdmin' } } },
      },
      select: { id: true },
    });
    await this.notifications.notifyMany(admins.map((a) => a.id), {
      clientId, type: 'CR_APPROVAL', title: 'Change request needs your approval',
      body: `${cr.crNumber} — ${cr.title}`,
    });
    await logCrActivity(this.prisma, {
      clientId, changeRequestId: id, actorUserId: actor.id, type: 'SENT_FOR_APPROVAL',
      summary: cr.approvalStatus === 'REJECTED' ? 'Sent again for customer approval' : 'Sent for customer approval',
    });
    return updated;
  }

  /**
   * What a customer company sees: every CR sent to them for approval, plus
   * every CR one of their own people raised (from the moment it is raised —
   * it waits with the provider until it is sent back for approval).
   */
  private async customerScope(clientId: string, customerCompanyId: string): Promise<Prisma.ChangeRequestWhereInput> {
    const people = await this.prisma.user.findMany({ where: { clientId, customerCompanyId }, select: { id: true } });
    return {
      clientId, customerCompanyId,
      OR: [
        { approvalStatus: { not: 'NONE' } },
        { createdBy: { in: people.map((p) => p.id) } },
        { approvals: { some: {} } },
      ],
    };
  }

  async listForCustomer(clientId: string, customerCompanyId: string) {
    return this.prisma.changeRequest.findMany({
      where: await this.customerScope(clientId, customerCompanyId),
      select: CUSTOMER_SELECT,
      orderBy: { createdAt: 'desc' },
    });
  }

  private async findOwnedByCustomer(id: string, actor: CustomerActor) {
    const cr = await this.prisma.changeRequest.findFirst({
      where: { id, AND: [await this.customerScope(actor.clientId, actor.customerCompanyId)] },
    });
    if (!cr) throw new NotFoundException('Change request not found');
    return cr;
  }

  /**
   * The customer raises a change themselves (the only way in now that the
   * Change Request ticket template is retired). It is always for their own
   * company, goes through the same contract check as a staff-raised one, and
   * waits with the provider — who plans it and sends it back for approval.
   */
  async createForCustomer(dto: CreateCustomerChangeRequestDto, actor: CustomerActor) {
    const company = await this.prisma.customerCompany.findFirst({
      where: { id: actor.customerCompanyId, clientId: actor.clientId },
      select: { name: true },
    });
    if (!company) throw new NotFoundException('Company not found');
    await assertClientActive(this.prisma, actor.clientId, actor.customerCompanyId);
    // "Required by" is the customer's to say when they need it (client request):
    // shown on the Details, gating no stage. Not in the past.
    const { requiredByDate: requiredBy, ...fields } = dto;
    const requiredByDate = requiredBy ? new Date(requiredBy) : null;
    if (requiredBy && requiredBy.slice(0, 10) < new Date().toISOString().slice(0, 10)) {
      throw new BadRequestException('The required by date cannot be in the past');
    }
    const created = await this.create(
      { ...fields, changeSource: 'CUSTOMER', customerCompanyId: actor.customerCompanyId, customer: company.name },
      actor.clientId, actor, 'Raised by the customer',
    );
    if (requiredByDate) await this.prisma.changeRequest.update({ where: { id: created.id }, data: { requiredByDate } });
    // Who hears of it is the Email Configuration's CR_RAISED row (Admins by default).
    this.notify.fire(actor.clientId, 'CR_RAISED', created.id, {
      bellTitle: `New change request from ${company.name}`,
      vars: { customer: company.name },
    });
    return this.prisma.changeRequest.findUnique({ where: { id: created.id }, select: CUSTOMER_SELECT });
  }

  async findOneForCustomer(id: string, actor: CustomerActor) {
    await this.findOwnedByCustomer(id, actor);
    return this.prisma.changeRequest.findUnique({ where: { id }, select: CUSTOMER_SELECT });
  }

  /**
   * The CR's audit history on the provider side (client request), oldest first.
   * Money is the Admins' alone: anyone else gets no charge / amount entries and
   * no commercial review, and — Commercial being hidden from them — the
   * hand-over to CAB is left out and the move on from it reads from Planning.
   */
  async historyForStaff(id: string, clientId: string, actor: Actor) {
    const rows = await this.prisma.changeRequestActivity.findMany({
      where: { changeRequestId: id, clientId },
      select: { id: true, type: true, summary: true, actorName: true, createdAt: true, meta: true },
      orderBy: { createdAt: 'asc' },
    });
    const out = rows.map(({ meta, ...r }) => ({ ...r, meta: (meta ?? {}) as { from?: string; to?: string } }));
    if (this.isAdmin(actor)) return out.map(({ meta: _m, ...r }) => r);
    const MONEY = new Set(['CHARGE_APPROVED', 'CHARGE_REJECTED', 'QUOTE_SENT', 'QUOTE_APPROVED', 'QUOTE_REJECTED']);
    return out
      .filter((r) => !MONEY.has(r.type))
      .filter((r) => r.type !== 'REVIEWED' || r.summary === 'Reviewed — free of charge')
      .filter((r) => !(r.type === 'STAGE_CHANGED' && r.meta.to === CAB_STAGE))
      .map(({ meta, ...r }) => (r.type === 'STAGE_CHANGED' && meta.from === CAB_STAGE
        ? { ...r, summary: r.summary.replace(CAB_STAGE, 'Planning') } : r));
  }

  /** The CR's audit history, oldest first, for the customer it was sent to. */
  async historyForCustomer(id: string, actor: CustomerActor) {
    await this.findOwnedByCustomer(id, actor);
    return this.prisma.changeRequestActivity.findMany({
      // The tasks are the provider's own work — their reopens stay off the customer's history.
      where: { changeRequestId: id, type: { not: 'TASK_REOPENED' } },
      select: { id: true, type: true, summary: true, actorName: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  async customerApprove(id: string, actor: CustomerActor) {
    const cr = await this.findOwnedByCustomer(id, actor);
    if (cr.approvalStatus !== 'PENDING') throw new BadRequestException('This CR is not awaiting your approval');
    // Approval advances the workflow status too, so the CR reads as "Approved"
    // everywhere (list, stat cards) and the provider can move it on to delivery.
    const updated = await this.prisma.changeRequest.update({
      where: { id }, data: { approvalStatus: 'APPROVED', status: 'Approved', decidedById: actor.id, decidedAt: new Date() },
    });
    await this.notifyDecision(cr, 'approved');
    await logCrActivity(this.prisma, {
      clientId: actor.clientId, changeRequestId: id, actorUserId: actor.id, type: 'CUSTOMER_APPROVED', summary: 'Approved by the customer',
    });
    return updated;
  }

  async customerReject(id: string, dto: { reason?: string }, actor: CustomerActor) {
    const cr = await this.findOwnedByCustomer(id, actor);
    if (cr.approvalStatus !== 'PENDING') throw new BadRequestException('This CR is not awaiting your approval');
    const reason = dto.reason?.trim();
    if (!reason) throw new BadRequestException('A rejection reason is required');
    const updated = await this.prisma.changeRequest.update({
      where: { id }, data: { approvalStatus: 'REJECTED', approvalReason: reason, decidedById: actor.id, decidedAt: new Date() },
    });
    await this.notifyDecision(cr, 'rejected', reason);
    await logCrActivity(this.prisma, {
      clientId: actor.clientId, changeRequestId: id, actorUserId: actor.id, type: 'CUSTOMER_REJECTED',
      summary: `Rejected by the customer: ${reason}`,
    });
    return updated;
  }

  private async notifyDecision(
    cr: { crNumber: string; title: string; createdBy: string | null; clientId: string },
    verb: 'approved' | 'rejected',
    reason?: string,
  ) {
    if (!cr.createdBy) return;
    await this.notifications.notify({
      clientId: cr.clientId, userId: cr.createdBy, type: 'CR_DECISION',
      title: `Change request ${verb}`,
      body: `${cr.crNumber} — ${cr.title}${reason ? ` · ${reason}` : ''}`,
    });
  }

  // Target Release Date >= CR End Date; Expected Go Live >= Target Release Date.
  private validateDates(d: {
    crStartDate?: Date | null; crEndDate?: Date | null;
    targetReleaseDate?: Date | null; expectedGoLiveDate?: Date | null;
  }) {
    if (d.crStartDate && d.crEndDate && d.crEndDate < d.crStartDate) {
      throw new BadRequestException('CR End Date must be on or after CR Start Date');
    }
    if (d.targetReleaseDate && d.crEndDate && d.targetReleaseDate < d.crEndDate) {
      throw new BadRequestException('Target Release Date must be on or after CR End Date');
    }
    if (d.expectedGoLiveDate && d.targetReleaseDate && d.expectedGoLiveDate < d.targetReleaseDate) {
      throw new BadRequestException('Expected Go Live Date must be on or after Target Release Date');
    }
  }

  /**
   * An Admin creates a CR for a customer (the provider-side New Change Request).
   * The customer's people hear of it through Email Configuration's CR_CREATED.
   */
  /** The New Change Request form's fields as a blank sheet, with an Instructions tab. */
  importTemplate() {
    return importTemplate('Change requests', CR_IMPORT_COLUMNS, CR_IMPORT_NOTES);
  }

  /**
   * Adds change requests from a sheet, one per row, each through `createByStaff`
   * — exactly what the New Change Request form does, contract checks and the
   * "CR created" notice included. Rows run serially (the month's CR limit must
   * count what earlier rows added) and answer in the per-row account.
   */
  async importSheet(clientId: string, actor: Actor, file?: Express.Multer.File): Promise<ImportResult> {
    this.assertAdmin(actor, 'import change requests');
    const records = readSheet(file);
    const result: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [] };
    const col = (h: string) => CR_IMPORT_COLUMNS.find((c) => c.header === h)!;
    const findClient = await clientMatcher(this.prisma, clientId);
    const findPriority = await picklistMatcher(this.prisma, clientId, 'priority');

    for (const [i, record] of records.entries()) {
      const line = i + 2;
      try {
        if (!Object.values(record).some((v) => asText(v))) continue;
        const read = rowReader(record);
        const cell = (h: string) => asText(read(col(h)));
        const clientText = cell('Customer name');
        const productText = cell('Product');
        const title = cell('Title');
        const description = cell('Description');
        if (!clientText) throw new BadRequestException('Customer name is required');
        if (!productText) throw new BadRequestException('Product is required');
        if (!title) throw new BadRequestException('Title is required');
        if (!description) throw new BadRequestException('Description is required');

        const company = findClient(clientText, 'Customer name');
        const offered = await crProductsFor(this.prisma, clientId, company.id);
        const product = offered.find((p) => p.name.trim().toLowerCase() === productText.toLowerCase());
        if (!product) {
          throw new BadRequestException(
            `Product "${productText}" is not one of ${company.name}'s products with CR applicable${offered.length ? ` (${offered.map((p) => p.name).join(', ')})` : ''}`,
          );
        }
        const priorityText = cell('Priority');
        await this.createByStaff({
          title, description,
          changeSource: 'CUSTOMER',
          customerCompanyId: company.id,
          customer: company.name,
          productId: product.id,
          priority: priorityText ? findPriority(priorityText, 'Priority') : undefined,
        } as CreateChangeRequestDto, clientId, actor);
        result.created += 1;
      } catch (e) {
        result.skipped += 1;
        result.errors.push({ row: line, message: errorText(e) });
      }
    }
    return result;
  }

  async createByStaff(dto: CreateChangeRequestDto, clientId: string, actor: Actor) {
    const created = await this.create(dto, clientId, actor);
    if (created.customerCompanyId && created.changeSource !== 'INTERNAL') {
      this.notify.fire(clientId, 'CR_CREATED', created.id, {
        actorId: actor.id,
        bellTitle: `New change request ${created.crNumber}`,
      });
    }
    return created;
  }

  async create(dto: CreateChangeRequestDto, clientId: string, actor: Actor, summary = 'Change request created') {
    const dates = {
      crStartDate: toDate(dto.crStartDate),
      crEndDate: toDate(dto.crEndDate),
      targetReleaseDate: toDate(dto.targetReleaseDate),
      expectedGoLiveDate: toDate(dto.expectedGoLiveDate),
    };
    this.validateDates(dates);

    // An internal change belongs to nobody outside — drop any customer link the
    // form may still have been holding when the radio was flipped.
    const changeSource = dto.changeSource === 'INTERNAL' ? 'INTERNAL' : 'CUSTOMER';
    const internal = changeSource === 'INTERNAL';
    // A customer CR is on one of the client's products that has CRs applicable
    // (client request); the module is optional.
    const companyId = internal ? null : trimOrNull(dto.customerCompanyId);
    let product: Awaited<ReturnType<typeof resolveCrProduct>> | null = null;
    if (!internal) {
      if (!companyId) throw new BadRequestException('Pick the customer');
      const productId = trimOrNull(dto.productId);
      if (!productId) throw new BadRequestException('Pick the product');
      product = await resolveCrProduct(this.prisma, clientId, companyId, productId);
    }
    // The client's contract may not cover CRs, or this month's may be used up.
    await assertCrWithinContract(this.prisma, clientId, null, {
      changeSource,
      customerCompanyId: companyId,
      productId: product?.productId ?? null,
      status: trimOrNull(dto.status) ?? 'New',
      approvalStatus: 'NONE',
      cabApprovalStatus: 'NONE',
    }, { createdAt: new Date() });

    const createdByName = await this.actorName(actor);
    const created = await this.prisma.$transaction(async (tx) => {
      const client = await tx.client.update({
        where: { id: clientId },
        data: { crSequence: { increment: 1 } },
      });
      const crNumber = `CR-${String(client.crSequence).padStart(6, '0')}`;
      return tx.changeRequest.create({
        data: {
          clientId,
          crNumber,
          title: dto.title.trim(),
          description: trimOrNull(dto.description),
          featureName: trimOrNull(dto.featureName),
          changeSource,
          customerCompanyId: internal ? null : trimOrNull(dto.customerCompanyId),
          customer: internal ? null : trimOrNull(dto.customer),
          projectName: trimOrNull(dto.projectName),
          ...(product
            ? product
            : { moduleName: trimOrNull(dto.moduleName) }),
          crType: trimOrNull(dto.crType),
          priority: trimOrNull(dto.priority),
          crCategory: trimOrNull(dto.crCategory),
          status: trimOrNull(dto.status) ?? 'New',
          // Change Management (ITIL) — General section
          changeType: trimOrNull(dto.changeType),
          changeGroup: trimOrNull(dto.changeGroup),
          changeOwner: trimOrNull(dto.changeOwner),
          subCategory: trimOrNull(dto.subCategory),
          impact: trimOrNull(dto.impact),
          servicesAffected: trimOrNull(dto.servicesAffected),
          comments: trimOrNull(dto.comments),
          changeCoordinator: trimOrNull(dto.changeCoordinator),
          implementor: trimOrNull(dto.implementor),
          lineManager: trimOrNull(dto.lineManager),
          reviewer: trimOrNull(dto.reviewer),
          requestedBy: trimOrNull(dto.requestedBy),
          businessOwner: trimOrNull(dto.businessOwner),
          functionalConsultant: trimOrNull(dto.functionalConsultant),
          technicalConsultant: trimOrNull(dto.technicalConsultant),
          projectManager: trimOrNull(dto.projectManager),
          // Business Requirement fields — needed so a CR is complete enough to
          // send for customer approval straight from the create form.
          requirementDetails: trimOrNull(dto.requirementDetails),
          objective: trimOrNull(dto.objective),
          reasonForCr: trimOrNull(dto.reasonForCr),
          benefitToCustomer: trimOrNull(dto.benefitToCustomer),
          crDate: toDate(dto.crDate) ?? new Date(),
          crStartDate: dates.crStartDate,
          crEndDate: dates.crEndDate,
          targetReleaseDate: dates.targetReleaseDate,
          expectedGoLiveDate: dates.expectedGoLiveDate,
          createdBy: actor.id,
          createdByName,
          updatedBy: actor.id,
        },
      });
    });
    await logCrActivity(this.prisma, {
      clientId, changeRequestId: created.id, actorUserId: actor.id, type: 'CREATED', summary,
    });
    return created;
  }

  async update(id: string, dto: UpdateChangeRequestDto, clientId: string, actor: Actor) {
    const cr = await this.findOne(id, clientId);
    this.assertNotClosed(cr);
    const has = (k: keyof UpdateChangeRequestDto) => dto[k] !== undefined;
    // A stage the change has moved past is a record (client request): its own
    // fields and its notes no longer change. A value sent unchanged is let through.
    const norm = (v: unknown) => {
      if (v === undefined || v === null || v === '') return null;
      if (v instanceof Date) return v.getTime();
      if (typeof v === 'object' && 'toNumber' in (v as object)) return (v as { toNumber(): number }).toNumber();
      return v;
    };
    const differs = (k: keyof UpdateChangeRequestDto) => {
      if (!has(k)) return false;
      const cur = (cr as Record<string, unknown>)[k];
      const next = dto[k];
      if (cur instanceof Date || k.endsWith('Date')) return norm(toDate(next as string | null)) !== norm(cur);
      if (k === 'estimatedHours') return norm(next) !== norm(cur) && Number(norm(next)) !== Number(norm(cur));
      return norm(typeof next === 'string' ? trimOrNull(next) : next) !== norm(typeof cur === 'string' ? trimOrNull(cur) : cur);
    };
    const noteOf = (v: unknown, stage: string) => ((v ?? {}) as Record<string, string | undefined>)[stage]?.trim() || '';
    for (const stage of CHANGE_STAGES) {
      if (stageIndex(cr.stage) <= stageIndex(stage)) break;
      if ((STAGE_FIELDS[stage] ?? []).some(differs) || (has('stageNotes') && noteOf(dto.stageNotes, stage) !== noteOf(cr.stageNotes, stage))) {
        throw new BadRequestException(`${stage} is complete — it can no longer be changed`);
      }
    }

    // Merge incoming dates over current values, then validate the ordering.
    const merged = {
      crStartDate: has('crStartDate') ? toDate(dto.crStartDate) : cr.crStartDate,
      crEndDate: has('crEndDate') ? toDate(dto.crEndDate) : cr.crEndDate,
      targetReleaseDate: has('targetReleaseDate') ? toDate(dto.targetReleaseDate) : cr.targetReleaseDate,
      expectedGoLiveDate: has('expectedGoLiveDate') ? toDate(dto.expectedGoLiveDate) : cr.expectedGoLiveDate,
    };
    this.validateDates(merged);
    // A narrowed schedule may not strand a task's due date outside it (client request).
    if (has('crStartDate') || has('crEndDate')) {
      const tasks = await this.prisma.changeRequestTask.findMany({
        where: { changeRequestId: id, dueDate: { not: null } }, select: { title: true, dueDate: true },
      });
      const out = tasks.filter((t) => dueOutsideWindow(t.dueDate, merged.crStartDate, merged.crEndDate));
      if (out.length) {
        throw new BadRequestException(
          `${out.length === 1 ? `Task "${out[0].title}" is` : `${out.length} tasks are`} due outside that schedule — the dates must keep every task ${windowText(merged.crStartDate, merged.crEndDate)}. Move their due dates first.`,
        );
      }
    }

    // Development dates (Phase 6): completion must be on or after the start.
    const devStart = has('developmentStartDate') ? toDate(dto.developmentStartDate) : cr.developmentStartDate;
    const completion = has('completionDate') ? toDate(dto.completionDate) : cr.completionDate;
    if (devStart && completion && completion < devStart) {
      throw new BadRequestException('Completion Date must be on or after Development Start');
    }

    const data: Prisma.ChangeRequestUpdateInput = { updatedBy: actor.id };
    if (has('title')) data.title = dto.title!.trim();
    if (has('description')) data.description = trimOrNull(dto.description);
    if (has('featureName')) data.featureName = trimOrNull(dto.featureName);
    if (has('fsdComments')) data.fsdComments = trimOrNull(dto.fsdComments);
    // Flipping a change to INTERNAL clears its customer link (and any approval
    // already asked of them) — the two states can't both hold.
    const source = has('changeSource') ? dto.changeSource : cr.changeSource;
    if (has('changeSource')) data.changeSource = source!;
    if (source === 'INTERNAL') {
      if (has('changeSource') && cr.changeSource !== 'INTERNAL') {
        data.customerCompanyId = null;
        data.customer = null;
        data.approvalStatus = 'NONE';
        data.approvalReason = null;
        data.decidedById = null;
        data.decidedAt = null;
      }
    } else {
      // The product picked on the New CR form is that client's: the CR can't
      // move to another client under it.
      if (has('customerCompanyId') && cr.productId && trimOrNull(dto.customerCompanyId) !== cr.customerCompanyId) {
        throw new BadRequestException("This change is on one of its client's products — its customer can't be changed");
      }
      if (has('customerCompanyId')) data.customerCompanyId = trimOrNull(dto.customerCompanyId);
      if (has('customer')) data.customer = trimOrNull(dto.customer);
    }
    if (has('projectName')) data.projectName = trimOrNull(dto.projectName);
    if (has('moduleName')) data.moduleName = trimOrNull(dto.moduleName);
    if (has('crType')) data.crType = trimOrNull(dto.crType);
    if (has('priority')) data.priority = trimOrNull(dto.priority);
    if (has('crCategory')) data.crCategory = trimOrNull(dto.crCategory);
    if (has('status')) data.status = trimOrNull(dto.status) ?? 'New';
    // Change Management (ITIL) — General section
    if (has('changeType')) data.changeType = trimOrNull(dto.changeType);
    if (has('changeGroup')) data.changeGroup = trimOrNull(dto.changeGroup);
    if (has('changeOwner')) data.changeOwner = trimOrNull(dto.changeOwner);
    if (has('subCategory')) data.subCategory = trimOrNull(dto.subCategory);
    if (has('impact')) data.impact = trimOrNull(dto.impact);
    if (has('servicesAffected')) data.servicesAffected = trimOrNull(dto.servicesAffected);
    if (has('comments')) data.comments = trimOrNull(dto.comments);
    if (has('changeCoordinator')) data.changeCoordinator = trimOrNull(dto.changeCoordinator);
    if (has('implementor')) data.implementor = trimOrNull(dto.implementor);
    if (has('lineManager')) data.lineManager = trimOrNull(dto.lineManager);
    if (has('reviewer')) data.reviewer = trimOrNull(dto.reviewer);
    if (has('stageNotes')) data.stageNotes = (dto.stageNotes ?? {}) as Prisma.InputJsonValue;
    if (has('requestedBy')) data.requestedBy = trimOrNull(dto.requestedBy);
    if (has('businessOwner')) data.businessOwner = trimOrNull(dto.businessOwner);
    if (has('functionalConsultant')) data.functionalConsultant = trimOrNull(dto.functionalConsultant);
    if (has('technicalConsultant')) data.technicalConsultant = trimOrNull(dto.technicalConsultant);
    if (has('projectManager')) data.projectManager = trimOrNull(dto.projectManager);
    // A CR that starts counting here — moved to another client, switched from
    // internal, back from Rejected/Cancelled, or a CAB rejection reset by a new
    // change type — is checked against its client's contract.
    await assertCrWithinContract(this.prisma, clientId, cr, {
      changeSource: source ?? cr.changeSource,
      customerCompanyId: source === 'INTERNAL'
        ? null
        : has('customerCompanyId') ? trimOrNull(dto.customerCompanyId) : cr.customerCompanyId,
      productId: cr.productId,
      status: has('status') ? trimOrNull(dto.status) ?? 'New' : cr.status,
      approvalStatus: source === 'INTERNAL' ? 'NONE' : cr.approvalStatus,
      cabApprovalStatus: data.cabApprovalStatus === 'NONE' ? 'NONE' : cr.cabApprovalStatus,
    }, { createdAt: cr.createdAt, excludeId: id });
    if (has('crDate')) data.crDate = toDate(dto.crDate);
    if (has('crStartDate')) data.crStartDate = merged.crStartDate;
    if (has('crEndDate')) data.crEndDate = merged.crEndDate;
    if (has('targetReleaseDate')) data.targetReleaseDate = merged.targetReleaseDate;
    if (has('expectedGoLiveDate')) data.expectedGoLiveDate = merged.expectedGoLiveDate;
    // Business Requirement (Phase 2)
    if (has('requirementDetails')) data.requirementDetails = trimOrNull(dto.requirementDetails);
    if (has('objective')) data.objective = trimOrNull(dto.objective);
    if (has('reasonForCr')) data.reasonForCr = trimOrNull(dto.reasonForCr);
    if (has('benefitToCustomer')) data.benefitToCustomer = trimOrNull(dto.benefitToCustomer);
    // Blue Print (Phase 3)
    if (has('blueprintName')) data.blueprintName = trimOrNull(dto.blueprintName);
    if (has('blueprintVersionNumber')) data.blueprintVersionNumber = trimOrNull(dto.blueprintVersionNumber);
    if (has('blueprintPreparedBy')) data.blueprintPreparedBy = trimOrNull(dto.blueprintPreparedBy);
    if (has('blueprintReviewedBy')) data.blueprintReviewedBy = trimOrNull(dto.blueprintReviewedBy);
    if (has('blueprintApprovedBy')) data.blueprintApprovedBy = trimOrNull(dto.blueprintApprovedBy);
    if (has('blueprintApprovalDate')) data.blueprintApprovalDate = toDate(dto.blueprintApprovalDate);
    if (has('blueprintRemarks')) data.blueprintRemarks = trimOrNull(dto.blueprintRemarks);
    // Impact Analysis (Phase 5)
    if (has('affectedModule')) data.affectedModule = trimOrNull(dto.affectedModule);
    if (has('affectedTables')) data.affectedTables = trimOrNull(dto.affectedTables);
    if (has('impactReports')) data.impactReports = trimOrNull(dto.impactReports);
    if (has('impactInterfaces')) data.impactInterfaces = trimOrNull(dto.impactInterfaces);
    if (has('impactForms')) data.impactForms = trimOrNull(dto.impactForms);
    if (has('impactWorkflow')) data.impactWorkflow = trimOrNull(dto.impactWorkflow);
    if (has('masterData')) data.masterData = trimOrNull(dto.masterData);
    if (has('authorizations')) data.authorizations = trimOrNull(dto.authorizations);
    if (has('performance')) data.performance = trimOrNull(dto.performance);
    if (has('risk')) data.risk = trimOrNull(dto.risk);
    if (has('estimatedHours')) data.estimatedHours = dto.estimatedHours ?? null;
    if (has('complexity')) data.complexity = trimOrNull(dto.complexity);
    // Development Details (Phase 6)
    if (has('developer')) data.developer = trimOrNull(dto.developer);
    if (has('developmentStatus')) data.developmentStatus = trimOrNull(dto.developmentStatus);
    if (has('developmentStartDate')) data.developmentStartDate = devStart;
    if (has('completionDate')) data.completionDate = completion;
    if (has('transportNumber')) data.transportNumber = trimOrNull(dto.transportNumber);
    if (has('gitRepository')) data.gitRepository = trimOrNull(dto.gitRepository);
    if (has('buildNumber')) data.buildNumber = trimOrNull(dto.buildNumber);
    // Testing (Phase 7)
    if (has('testCase')) data.testCase = trimOrNull(dto.testCase);
    if (has('testingPerson')) data.testingPerson = trimOrNull(dto.testingPerson);
    if (has('testingStatus')) data.testingStatus = trimOrNull(dto.testingStatus);
    if (has('uatPerformedBy')) data.uatPerformedBy = trimOrNull(dto.uatPerformedBy);
    if (has('defectCount')) data.defectCount = dto.defectCount ?? null;
    if (has('retest')) data.retest = trimOrNull(dto.retest);
    if (has('testApproval')) data.testApproval = trimOrNull(dto.testApproval);
    // Deployment (Phase 8)
    if (has('deploymentPlan')) data.deploymentPlan = trimOrNull(dto.deploymentPlan);
    if (has('goLiveChecklist')) data.goLiveChecklist = trimOrNull(dto.goLiveChecklist);
    if (has('rollbackPlan')) data.rollbackPlan = trimOrNull(dto.rollbackPlan);
    if (has('transportList')) data.transportList = trimOrNull(dto.transportList);
    if (has('deploymentDate')) data.deploymentDate = toDate(dto.deploymentDate);
    if (has('supportWindow')) data.supportWindow = trimOrNull(dto.supportWindow);

    const updated = await this.prisma.changeRequest.update({ where: { id }, data });
    // History: a status move, and edits to the fields the customer sees.
    if (updated.status !== cr.status) {
      await logCrActivity(this.prisma, {
        clientId, changeRequestId: id, actorUserId: actor.id, type: 'STATUS_CHANGED',
        summary: `Status changed from ${cr.status} to ${updated.status}`, meta: { from: cr.status, to: updated.status },
      });
    }
    const edited = changedCustomerFields(cr, updated);
    if (edited.length) {
      await logCrActivity(this.prisma, {
        clientId, changeRequestId: id, actorUserId: actor.id, type: 'UPDATED',
        summary: `Updated ${edited.join(', ')}`, meta: { fields: edited },
      });
    }
    return updated;
  }

  /**
   * A stage that ends on a customer's approval moves on by itself (client
   * request): a commercial change's Planning when they approve the FSD. Moves only from `from` — a CR already elsewhere is left alone.
   */
  async autoAdvance(id: string, clientId: string, from: string, to: string, actorId: string, why: string) {
    const moved = await this.prisma.changeRequest.updateMany({ where: { id, clientId, stage: from }, data: { stage: to } });
    if (!moved.count) return;
    await logCrActivity(this.prisma, {
      clientId, changeRequestId: id, actorUserId: actorId, type: 'STAGE_CHANGED',
      summary: `Moved from ${from} to ${to} — ${why}`, meta: { from, to, auto: true },
    });
  }

  /** A stage the change has moved past is a record (client request). */
  assertStageOpen(cr: { stage: string | null }, stage: string, message: string) {
    if (stageIndex(cr.stage) > stageIndex(stage)) throw new BadRequestException(message);
  }

  /** A closed CR is a record (client request): no stage, detail or task is edited. */
  assertNotClosed(cr: { stage: string | null }) {
    if (cr.stage === 'Close') throw new BadRequestException('This change request is closed — it can no longer be edited');
  }

  // ---- Stage pipeline (sequential, no jumping) ----------------------------

  /**
   * A stage gate on one customer approval, saying exactly where it stands —
   * Save shows this as what is still needed to move on (client request).
   */
  private assertApproved(a: { status: string } | null, what: string, notSent: string) {
    if (a?.status === 'APPROVED') return;
    if (a?.status === 'PENDING') throw new BadRequestException(`Waiting for the customer to approve the ${what}`);
    if (a?.status === 'REJECTED') throw new BadRequestException(`The customer rejected the ${what} — send a new one`);
    throw new BadRequestException(notSent);
  }

  /** The newest request of one kind — its current state. */
  latestApproval(changeRequestId: string, kind: string) {
    return this.prisma.changeRequestApproval.findFirst({ where: { changeRequestId, kind }, orderBy: { requestedAt: 'desc' } });
  }

  /**
   * Move a CR to the next stage. `targetStage` must be exactly the stage after
   * the current one — no skipping and no jumping backwards. Leaving Commercial
   * requires an APPROVED CAB decision when the change type demands it (Emergency exempt).
   */
  async advanceStage(id: string, targetStage: string, clientId: string, actor: Actor) {
    const cr = await this.findOne(id, clientId);
    const pipeline = stagesFor(cr.billing);
    const current = pipeline.indexOf((cr.stage ?? 'Submission') as (typeof pipeline)[number]);
    const target = pipeline.indexOf(targetStage as (typeof pipeline)[number]);
    if (target === -1) throw new BadRequestException('Unknown stage');
    if (target !== current + 1) {
      throw new BadRequestException('Stages must be completed in order — you cannot skip or jump a stage');
    }
    // UAT is the customer's: Release waits for them to close it (client request).
    if (cr.stage === 'UAT' && !cr.uatClosedAt) {
      throw new BadRequestException('The customer has not closed UAT yet');
    }
    // Review is the customer's: it ends only when their review is acknowledged.
    if (cr.stage === 'Review') {
      throw new BadRequestException("Acknowledge the customer's review to close the change request");
    }
    // Leaving Submission needs the Admin's review (Commercial / Free and the
    // FSD approval agent); a commercial change also needs the customer to have
    // accepted the charge. Planning is left only with the FSD approved (both
    // kinds — an internal change has no customer to approve one), and the
    // stage before Implementation — Commercial, or a Free change's Planning —
    // only once an Admin has picked the functional agent (client request).
    if (current === 0) {
      if (!cr.reviewedAt || !cr.billing) {
        throw new BadRequestException('Review the change first: choose Commercial or Free');
      }
      if (cr.billing === 'COMMERCIAL') this.assertApproved(await this.latestApproval(id, 'CHARGE'), 'charge', 'Send the charge to the customer to accept');
      if (!cr.fsdAgentUserId) {
        throw new BadRequestException('Pick the FSD approval agent first');
      }
    }
    if (cr.billing && cr.stage === 'Planning' && cr.changeSource !== 'INTERNAL') {
      this.assertApproved(await this.latestApproval(id, 'FSD'), 'FSD', 'Upload the FSD for the customer to approve');
    }
    if (cr.billing === 'FREE' && cr.stage === 'Planning' && !cr.functionalAgentUserId) {
      throw new BadRequestException('Choose the functional agent first');
    }
    // Commercial is where the money is settled, and it is the Admins' alone
    // (client request — hidden from every other member of staff).
    if (cr.stage === CAB_STAGE) {
      this.assertAdmin(actor, 'move a change on from this stage');
      if (cr.billing === 'COMMERCIAL') this.assertApproved(await this.latestApproval(id, 'QUOTE'), 'commercial amount', 'Send the commercial amount to the customer to approve');
      if (cr.billing && !cr.functionalAgentUserId) {
        throw new BadRequestException('Choose the functional agent first');
      }
    }
    // The work is the tasks: Implementation is done only once every task is
    // completed or cancelled.
    if (cr.stage === 'Implementation') {
      const open = await this.prisma.changeRequestTask.count({
        where: { changeRequestId: id, status: { in: ['OPEN', 'IN_PROGRESS'] } },
      });
      if (open > 0) {
        throw new BadRequestException(`${open} task${open === 1 ? ' is' : 's are'} still open — complete or cancel ${open === 1 ? 'it' : 'them'} before leaving Implementation`);
      }
    }
    // A stage moves on when it is saved complete (client request — there is no
    // Move button), so a stage whose work hasn't started must not pass: the
    // Implementation needs its tasks, the Release its deployment date.
    if (cr.stage === 'Implementation' && !(await this.prisma.changeRequestTask.count({ where: { changeRequestId: id } }))) {
      throw new BadRequestException('Add the implementation tasks first');
    }
    // UAT runs on the scenarios the provider writes at Implementation (client request).
    if (cr.stage === 'Implementation' && !(await this.prisma.changeRequestUatScenario.count({ where: { changeRequestId: id } }))) {
      throw new BadRequestException('Add at least one UAT scenario first');
    }
    if (cr.stage === 'Release' && !cr.deploymentDate) {
      throw new BadRequestException('Enter the deployment date to complete the Release');
    }
    // SAP S/4HANA: the change is released once its Transport Requests are live (TR Review).
    if (cr.stage === 'Release') await assertCrTransportsInPrd(this.prisma, id);
    const updated = await this.prisma.changeRequest.update({
      where: { id }, data: { stage: targetStage, updatedBy: actor.id },
    });
    await logCrActivity(this.prisma, {
      clientId, changeRequestId: id, actorUserId: actor.id, type: 'STAGE_CHANGED',
      summary: `Moved from ${cr.stage} to ${targetStage}`, meta: { from: cr.stage, to: targetStage },
    });
    return updated;
  }
}
