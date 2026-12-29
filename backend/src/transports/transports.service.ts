import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TicketsService } from '../tickets/tickets.service';
import { ChangeRequestsService } from '../change-requests/change-requests.service';
import { categoryLabels, categoryTeam, isFunctionalOwner } from '../tickets/tech-assistance';
import { isS4Hana } from '../customer-companies/deployment-model';
import { TrTaskKind } from './transport-rules';
import {
  TR_AWAITING_CUSTOMER, TR_CUSTOMER_DECISION, TR_DEAD, TR_FINAL, TR_MOVER, TR_REMARKS_REQUIRED, TR_STATUS_LABELS, TrApproval, TrStatus, trLabel, trNext,
} from './transport-status';
import { AddTransportDto, DecideTransportsDto, MoveTransportDto } from './dto/transport.dto';
import { NotificationsService } from '../notifications/notifications.service';
import { MailerService } from '../mail/mailer.service';
import { EmailTemplatesService } from '../email-templates/email-templates.service';
import { portalLink } from '../lib/letter-email';
import { exportSheet } from '../lib/spreadsheet';
import { TR_SHEET_COLUMNS, TR_STAFF_SHEET_COLUMNS, type TrSheetRow, type TrStaffSheetRow } from './tr-sheet';

type Viewer = { id: string; clientId: string; roles: string[] };
/** A customer contact — the TR approvals are their Customer admin's. */
type CustomerViewer = Viewer & { customerCompanyId?: string | null };

/** What a TR hangs on: a ticket task, a CR task, or the ticket itself (client request). */
export type TrOwnerKind = TrTaskKind | 'TICKET';

/** One ticket task, CR task or ticket, with what the TR rules need to know about it. */
interface TaskCtx {
  kind: TrOwnerKind;
  id: string;
  code: string;
  title: string;
  status: string;
  trRequired: boolean;
  assigneeUserId: string | null;
  createdBy: string | null;
  source: { id: string; number: string; title: string };
  /** The ticket's coordinates — functional ownership and the Basis team read them. */
  ticket?: { id: string; customerCompanyId: string | null; productId: string | null; moduleId: string | null; ticketStatus: string };
  cr?: { id: string; functionalAgentUserId: string | null; stage: string | null };
  customerCompanyId: string | null;
  clientName: string | null;
  productId: string | null;
  productName: string | null;
}

const ticketTaskCode = (n: number | null | undefined) => `T-${String(n ?? 0).padStart(3, '0')}`;

const TICKET_TASK_SELECT = {
  id: true, taskNumber: true, title: true, status: true, trRequired: true, assigneeUserId: true, assigneeName: true, createdBy: true,
  ticket: {
    select: {
      id: true, ticketNumber: true, subject: true, customerCompanyId: true, productId: true, moduleId: true, ticketStatus: true,
      customerCompany: { select: { name: true } },
    },
  },
} as const;

/** A ticket as the owner of TRs raised on it (client request). */
const TICKET_SELECT = {
  id: true, ticketNumber: true, subject: true, customerCompanyId: true, productId: true, moduleId: true, ticketStatus: true,
  trRequired: true, createdBy: true, resolvedAt: true, closedDate: true,
  customerCompany: { select: { name: true } },
  technicians: { select: { userId: true }, take: 1 },
} as const;

const CR_TASK_SELECT = {
  id: true, taskNumber: true, title: true, status: true, trRequired: true, assigneeUserId: true, createdBy: true, parentTaskId: true,
  changeRequest: {
    select: {
      id: true, crNumber: true, title: true, customerCompanyId: true, customer: true, productId: true, productName: true,
      functionalAgentUserId: true, stage: true,
    },
  },
} as const;

/**
 * The TR Review screen (client request): Transport Requests recorded on ticket
 * tasks and Change Request implementation tasks of SAP S/4HANA products, and
 * their DEV → QA → PRD statuses. Who moves each status is in `TR_MOVER`; an
 * Admin may make every move.
 */
@Injectable()
export class TransportsService {
  constructor(
    private prisma: PrismaService,
    private tickets: TicketsService,
    private crs: ChangeRequestsService,
    private notifications: NotificationsService,
    private mailer: MailerService,
    private emailTemplates: EmailTemplatesService,
  ) {}

  private isAdmin(v: Viewer) {
    return v.roles.includes('Admin');
  }

  // ---- Context -------------------------------------------------------------

  /** The "basis" technical assistance category values — matched by value or label, ignoring case. */
  private async basisCategories(clientId: string): Promise<string[]> {
    const labels = await categoryLabels(this.prisma, clientId, true);
    return [...labels].filter(([v, l]) => v.trim().toLowerCase() === 'basis' || l.trim().toLowerCase() === 'basis').map(([v]) => v);
  }

  /** Whether the viewer sits on any Basis team in the tenant — they then see every TR. */
  private async onAnyBasisTeam(clientId: string, userId: string, basis: string[]) {
    if (!basis.length) return false;
    const [own, base] = await Promise.all([
      this.prisma.customerTechConsultant.count({ where: { clientId, userId, category: { in: basis } } }),
      this.prisma.productTechConsultant.count({ where: { userId, category: { in: basis }, product: { clientId } } }),
    ]);
    return own + base > 0;
  }

  /** WBS codes (1, 1.1, 1.2.1) for every task of the given CRs, as the Tasks grid numbers them. */
  private async crWbs(crIds: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!crIds.length) return out;
    const all = await this.prisma.changeRequestTask.findMany({
      where: { changeRequestId: { in: crIds } },
      select: { id: true, changeRequestId: true, parentTaskId: true, sortOrder: true, taskNumber: true },
      orderBy: [{ sortOrder: 'asc' }, { taskNumber: 'asc' }],
    });
    const ids = new Set(all.map((t) => t.id));
    const kids = new Map<string, typeof all>();
    for (const t of all) {
      // A parent on another CR (or gone) puts the task at the top, as the grid does.
      const key = t.parentTaskId && ids.has(t.parentTaskId) ? t.parentTaskId : `root:${t.changeRequestId}`;
      kids.set(key, [...(kids.get(key) ?? []), t]);
    }
    const walk = (key: string, prefix: string) => {
      (kids.get(key) ?? []).forEach((t, i) => {
        const code = prefix ? `${prefix}.${i + 1}` : String(i + 1);
        out.set(t.id, code);
        walk(t.id, code);
      });
    };
    for (const id of crIds) walk(`root:${id}`, '');
    return out;
  }

  private ticketCtx(t: {
    id: string; taskNumber: number | null; title: string; status: string; trRequired: boolean;
    assigneeUserId: string | null; createdBy: string | null;
    ticket: {
      id: string; ticketNumber: string | null; subject: string | null; customerCompanyId: string | null; productId: string | null;
      moduleId: string | null; ticketStatus: string; customerCompany: { name: string } | null;
    };
  }): TaskCtx {
    return {
      kind: 'TICKET_TASK', id: t.id, code: ticketTaskCode(t.taskNumber), title: t.title, status: t.status, trRequired: t.trRequired,
      assigneeUserId: t.assigneeUserId, createdBy: t.createdBy,
      source: { id: t.ticket.id, number: t.ticket.ticketNumber ?? '', title: t.ticket.subject ?? '' },
      ticket: {
        id: t.ticket.id, customerCompanyId: t.ticket.customerCompanyId, productId: t.ticket.productId,
        moduleId: t.ticket.moduleId, ticketStatus: t.ticket.ticketStatus,
      },
      customerCompanyId: t.ticket.customerCompanyId, clientName: t.ticket.customerCompany?.name ?? null,
      // A ticket holds a plain productId — the name is filled in by `withProductNames`.
      productId: t.ticket.productId, productName: null,
    };
  }

  /**
   * The ticket itself as a TR owner (client request). Its "consultant" is the
   * ticket's agent; it is open until resolved or closed.
   */
  private ticketLevelCtx(t: {
    id: string; ticketNumber: string | null; subject: string | null; customerCompanyId: string | null; productId: string | null;
    moduleId: string | null; ticketStatus: string; trRequired: boolean; createdBy: string | null; resolvedAt: Date | null;
    closedDate: Date | null; customerCompany: { name: string } | null; technicians: { userId: string }[];
  }): TaskCtx {
    return {
      kind: 'TICKET', id: t.id, code: 'Ticket', title: t.subject ?? '', status: t.resolvedAt || t.closedDate ? 'DONE' : 'OPEN',
      trRequired: t.trRequired, assigneeUserId: t.technicians[0]?.userId ?? null, createdBy: t.createdBy,
      source: { id: t.id, number: t.ticketNumber ?? '', title: t.subject ?? '' },
      ticket: { id: t.id, customerCompanyId: t.customerCompanyId, productId: t.productId, moduleId: t.moduleId, ticketStatus: t.ticketStatus },
      customerCompanyId: t.customerCompanyId, clientName: t.customerCompany?.name ?? null,
      productId: t.productId, productName: null,
    };
  }

  /** A TR's owner as a context: its ticket task, CR task or ticket. */
  private ctxOf(
    tr: { ticketTask?: Parameters<TransportsService['ticketCtx']>[0] | null; crTask?: Parameters<TransportsService['crCtx']>[0] | null; ticket?: Parameters<TransportsService['ticketLevelCtx']>[0] | null },
    wbs: Map<string, string>,
  ): TaskCtx | null {
    return tr.ticketTask ? this.ticketCtx(tr.ticketTask) : tr.crTask ? this.crCtx(tr.crTask, wbs) : tr.ticket ? this.ticketLevelCtx(tr.ticket) : null;
  }

  /** Fill in ticket tasks' product names (a ticket has no product relation). */
  private async withProductNames(ctxs: TaskCtx[]): Promise<void> {
    const ids = [...new Set(ctxs.filter((c) => !c.productName && c.productId).map((c) => c.productId!))];
    if (!ids.length) return;
    const products = await this.prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
    const name = new Map(products.map((p) => [p.id, p.name]));
    for (const c of ctxs) if (!c.productName && c.productId) c.productName = name.get(c.productId) ?? null;
  }

  private crCtx(t: {
    id: string; taskNumber: number; title: string; status: string; trRequired: boolean; assigneeUserId: string | null; createdBy: string | null;
    changeRequest: {
      id: string; crNumber: string; title: string | null; customerCompanyId: string | null; customer: string | null;
      productId: string | null; productName: string | null; functionalAgentUserId: string | null; stage: string | null;
    };
  }, wbs: Map<string, string>): TaskCtx {
    const cr = t.changeRequest;
    return {
      kind: 'CR_TASK', id: t.id, code: wbs.get(t.id) ?? String(t.taskNumber), title: t.title, status: t.status, trRequired: t.trRequired,
      assigneeUserId: t.assigneeUserId, createdBy: t.createdBy,
      source: { id: cr.id, number: cr.crNumber, title: cr.title ?? '' },
      cr: { id: cr.id, functionalAgentUserId: cr.functionalAgentUserId, stage: cr.stage },
      customerCompanyId: cr.customerCompanyId, clientName: cr.customer,
      productId: cr.productId, productName: cr.productName,
    };
  }

  /**
   * Per-request memo of the lookups each row needs: the Basis team of a client
   * product, the viewer's functional ownership of a ticket, and a client
   * product's deployment model.
   */
  private helpers(viewer: Viewer, basis: string[]) {
    const teams = new Map<string, Promise<string[]>>();
    const owners = new Map<string, Promise<boolean>>();
    const cpInfo = new Map<string, Promise<{ deploymentModel: string | null; approval: TrApproval }>>();
    const basisTeam = (c: TaskCtx) => {
      const key = `${c.customerCompanyId}|${c.productId}`;
      if (!teams.has(key)) {
        const scope = { customerCompanyId: c.customerCompanyId, productId: c.productId, moduleId: null };
        teams.set(key, Promise.all(basis.map((b) => categoryTeam(this.prisma, viewer.clientId, scope, b))).then((l) => [...new Set(l.flat())]));
      }
      return teams.get(key)!;
    };
    const functional = (c: TaskCtx) => {
      if (c.cr) return Promise.resolve(!!c.cr.functionalAgentUserId && c.cr.functionalAgentUserId === viewer.id);
      const t = c.ticket!;
      if (!owners.has(t.id)) owners.set(t.id, isFunctionalOwner(this.prisma, viewer.clientId, t, viewer.id));
      return owners.get(t.id)!;
    };
    // The client product's deployment model and its two "TRs need customer
    // approval" settings (before QA, before PRD). An internal ticket has no client to ask.
    const product = (c: TaskCtx): Promise<{ deploymentModel: string | null; approval: TrApproval }> => {
      if (!c.customerCompanyId || !c.productId) return Promise.resolve({ deploymentModel: null, approval: { qa: false, prd: false } });
      const key = `${c.customerCompanyId}|${c.productId}`;
      if (!cpInfo.has(key)) {
        cpInfo.set(key, this.prisma.customerCompanyProduct.findFirst({
          where: { customerCompanyId: c.customerCompanyId, productId: c.productId },
          select: { deploymentModel: true, trQaApproval: true, trPrdApproval: true },
        }).then((r) => ({ deploymentModel: r?.deploymentModel ?? null, approval: { qa: !!r?.trQaApproval, prd: !!r?.trPrdApproval } })));
      }
      return cpInfo.get(key)!;
    };
    const deploymentModel = (c: TaskCtx) => product(c).then((p) => p.deploymentModel);
    const approval = (c: TaskCtx) => product(c).then((p) => p.approval);
    // The TR's own Basis consultant (client request), else the team's starred lead.
    const assignedBasis = async (c: TaskCtx, basisUserId?: string | null) => basisUserId ?? (await basisTeam(c))[0] ?? null;
    const names = new Map<string, Promise<string | null>>();
    const name = (id: string) => {
      if (!names.has(id)) {
        names.set(id, this.prisma.user.findUnique({ where: { id }, select: { name: true, username: true } })
          .then((u) => (u ? u.name?.trim() || u.username : null)));
      }
      return names.get(id)!;
    };
    return { basisTeam, functional, deploymentModel, approval, assignedBasis, name };
  }

  /** What the viewer may do on one task's TRs. */
  private async rights(
    c: TaskCtx, viewer: Viewer, h: ReturnType<TransportsService['helpers']>,
    tr?: { createdById: string | null; basisUserId: string | null } | null,
  ) {
    const admin = this.isAdmin(viewer);
    const consultant = admin || c.assigneeUserId === viewer.id || c.createdBy === viewer.id || (!!tr?.createdById && tr.createdById === viewer.id);
    const functional = admin || (await h.functional(c));
    // The imports are the TR's own Basis consultant's (client request).
    const basis = admin || (!!tr && (await h.assignedBasis(c, tr.basisUserId)) === viewer.id);
    return { consultant, functional, basis };
  }

  /** Who may hand a TR to another Basis consultant: an Admin or the team's starred lead. */
  private async mayReassignBasis(c: TaskCtx, viewer: Viewer, h: ReturnType<TransportsService['helpers']>) {
    if (this.isAdmin(viewer)) return true;
    return (await h.basisTeam(c))[0] === viewer.id;
  }

  private movesFor(status: string, r: { consultant: boolean; functional: boolean; basis: boolean }, approval: TrApproval): TrStatus[] {
    return trNext(status, approval).filter((to) => {
      const mover = TR_MOVER[to as keyof typeof TR_MOVER];
      return mover === 'CONSULTANT' ? r.consultant : mover === 'BASIS' ? r.basis : r.functional;
    });
  }

  /** A TR can be added while the task is still being worked. */
  private taskStillOpen(c: TaskCtx) {
    return c.status !== 'DONE' && c.status !== 'CANCELLED' && c.status !== 'NOT_COMPLETED';
  }

  private taskOpenForTrs(c: TaskCtx) {
    return c.trRequired && this.taskStillOpen(c);
  }

  private async row(
    c: TaskCtx, viewer: Viewer, h: ReturnType<TransportsService['helpers']>,
    tr: {
      id: string; trNumber: string; trType: string; description: string | null; status: string; statusChangedAt: Date;
      createdById: string | null; createdByName: string | null; createdAt: Date; basisUserId: string | null;
      events: { id: string; fromStatus: string | null; toStatus: string; remarks: string | null; actorName: string | null; at: Date }[];
    } | null,
    names: Map<string, string>,
  ) {
    const r = await this.rights(c, viewer, h, tr);
    const approval = await h.approval(c);
    const team = await h.basisTeam(c);
    // A TR arrives with the starred Basis consultant (client request) — a
    // "TR pending" row shows who its TR will go to.
    const basisId = await h.assignedBasis(c, tr?.basisUserId ?? null);
    const settled = !tr || TR_FINAL.includes(tr.status as TrStatus);
    return {
      id: tr?.id ?? `pending:${c.id}`,
      pending: !tr,
      trNumber: tr?.trNumber ?? null,
      trType: tr?.trType ?? null,
      description: tr?.description ?? null,
      status: tr?.status ?? 'PENDING',
      statusChangedAt: tr?.statusChangedAt ?? null,
      createdByName: tr?.createdByName ?? null,
      createdAt: tr?.createdAt ?? null,
      events: tr?.events ?? [],
      task: {
        kind: c.kind, id: c.id, code: c.code, title: c.title, status: c.status,
        assigneeName: c.assigneeUserId ? names.get(c.assigneeUserId) ?? null : null,
      },
      source: c.source,
      clientName: c.clientName,
      productName: c.productName,
      deploymentModel: await h.deploymentModel(c),
      approvalRequired: approval.qa || approval.prd,
      // The TR's Basis consultant, and the team it may be handed to (starred lead first).
      basis: basisId ? { userId: basisId, name: await h.name(basisId) } : null,
      basisTeam: await Promise.all(team.map(async (id) => ({ id, name: await h.name(id) }))),
      canReassignBasis: !settled && team.length > 0 && (await this.mayReassignBasis(c, viewer, h)),
      moves: tr ? this.movesFor(tr.status, r, approval) : [],
      /** The customer's Approve / Reject — set on the customer's own list only. */
      canDecide: false,
      // Several TRs per task or ticket (client request): every open owner can take another.
      canAdd: (tr ? this.taskStillOpen(c) : this.taskOpenForTrs(c)) && (r.consultant || r.functional),
      visible: r.consultant || r.functional || r.basis,
    };
  }

  private async fullNames(ids: (string | null | undefined)[]) {
    const list = [...new Set(ids.filter((x): x is string => !!x))];
    if (!list.length) return new Map<string, string>();
    const users = await this.prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true, username: true } });
    return new Map(users.map((u) => [u.id, u.name?.trim() || u.username]));
  }

  // ---- Reads -----------------------------------------------------------------

  /**
   * The TR Review grid: every TR, plus a "TR pending" row for each task marked
   * TR required that has none yet. Admins and the Basis team see all of them;
   * anyone else the rows on tasks they work, raised or own functionally.
   */
  async list(viewer: Viewer) {
    const clientId = viewer.clientId;
    const basis = await this.basisCategories(clientId);
    const seesAll = this.isAdmin(viewer) || (await this.onAnyBasisTeam(clientId, viewer.id, basis));
    // A finished task takes no TRs, so it is never "TR pending".
    // No live TR = TR pending again (a rejected or cancelled one is replaced by a new TR).
    const noLive = { transports: { none: { status: { notIn: TR_DEAD } } } };
    const pendingWhere = { trRequired: true, status: { notIn: ['DONE', 'CANCELLED', 'NOT_COMPLETED'] }, ...noLive };
    const [trs, ticketPending, crPending, ticketLevelPending] = await Promise.all([
      this.prisma.transportRequest.findMany({
        where: { clientId },
        orderBy: { statusChangedAt: 'desc' },
        include: {
          events: { orderBy: { at: 'asc' } },
          ticketTask: { select: TICKET_TASK_SELECT },
          crTask: { select: CR_TASK_SELECT },
          ticket: { select: TICKET_SELECT },
        },
      }),
      this.prisma.ticketTask.findMany({ where: { ...pendingWhere, ticket: { clientId } }, select: TICKET_TASK_SELECT }),
      this.prisma.changeRequestTask.findMany({ where: { ...pendingWhere, clientId }, select: CR_TASK_SELECT }),
      // A ticket marked TR required with no live TR of its own, still being worked.
      this.prisma.ticket.findMany({ where: { clientId, trRequired: true, resolvedAt: null, closedDate: null, ...noLive }, select: TICKET_SELECT }),
    ]);
    const crIds = [...new Set([...trs.map((t) => t.crTask?.changeRequest.id), ...crPending.map((t) => t.changeRequest.id)].filter((x): x is string => !!x))];
    const wbs = await this.crWbs(crIds);
    const h = this.helpers(viewer, basis);
    const withTrs = trs.flatMap((tr) => {
      const c = this.ctxOf(tr, wbs);
      return c ? [{ c, tr }] : [];
    });
    const pending = [
      ...ticketLevelPending.map((t) => ({ c: this.ticketLevelCtx(t), tr: null })),
      ...ticketPending.map((t) => ({ c: this.ticketCtx(t), tr: null })),
      ...crPending.map((t) => ({ c: this.crCtx(t, wbs), tr: null })),
    ];
    await this.withProductNames([...withTrs, ...pending].map((x) => x.c));
    const items: { c: TaskCtx; tr: (typeof trs)[number] | null }[] = [
      ...withTrs,
      // A task whose product stopped being S/4HANA keeps its tick but is not listed as pending.
      ...pending.filter((x) => isS4Hana(x.c.productName)),
    ];
    const names = await this.fullNames(items.map((x) => x.c.assigneeUserId));
    const rows = await Promise.all(items.map(({ c, tr }) => this.row(c, viewer, h, tr, names)));
    return {
      rows: rows.filter((r) => seesAll || r.visible).map(({ visible: _v, ...r }) => r),
      basisConfigured: basis.length > 0,
      statuses: TR_STATUS_LABELS,
    };
  }

  /** Load one task as a TR context, checking the viewer may open its ticket / CR. */
  private async loadTask(kind: TrOwnerKind, taskId: string, viewer: Viewer): Promise<TaskCtx> {
    if (kind === 'TICKET') {
      const t = await this.prisma.ticket.findFirst({ where: { id: taskId, clientId: viewer.clientId }, select: TICKET_SELECT });
      if (!t) throw new NotFoundException('Ticket not found');
      await this.tickets.findOne(t.id, viewer.clientId, viewer);
      const c = this.ticketLevelCtx(t);
      await this.withProductNames([c]);
      return c;
    }
    if (kind === 'TICKET_TASK') {
      const t = await this.prisma.ticketTask.findFirst({ where: { id: taskId, ticket: { clientId: viewer.clientId } }, select: TICKET_TASK_SELECT });
      if (!t) throw new NotFoundException('Task not found');
      await this.tickets.findOne(t.ticket.id, viewer.clientId, viewer);
      const c = this.ticketCtx(t);
      await this.withProductNames([c]);
      return c;
    }
    const t = await this.prisma.changeRequestTask.findFirst({ where: { id: taskId, clientId: viewer.clientId }, select: CR_TASK_SELECT });
    if (!t) throw new NotFoundException('Task not found');
    await this.crs.assertVisible(t.changeRequest.id, viewer.clientId, viewer);
    return this.crCtx(t, await this.crWbs([t.changeRequest.id]));
  }

  /** One task's TRs — the task window's Transport Requests section. */
  async forTask(kind: TrOwnerKind, taskId: string, viewer: Viewer) {
    const c = await this.loadTask(kind, taskId, viewer);
    const applies = isS4Hana(c.productName);
    const trs = await this.prisma.transportRequest.findMany({
      where: kind === 'TICKET' ? { ticketId: taskId } : kind === 'TICKET_TASK' ? { ticketTaskId: taskId } : { crTaskId: taskId },
      orderBy: { createdAt: 'asc' },
      include: { events: { orderBy: { at: 'asc' } } },
    });
    const h = this.helpers(viewer, await this.basisCategories(viewer.clientId));
    const names = await this.fullNames([c.assigneeUserId]);
    const r = await this.rights(c, viewer, h, null);
    return {
      applies,
      trRequired: c.trRequired,
      // Ticking TR required in a task window shows the add row at once (client
      // request) — adding the first TR marks the task TR required.
      canAdd: applies && this.taskStillOpen(c) && (r.consultant || r.functional),
      rows: await Promise.all(trs.map((tr) => this.row(c, viewer, h, tr, names).then(({ visible: _v, ...x }) => x))),
    };
  }

  // ---- Writes ----------------------------------------------------------------

  private async actorName(id: string) {
    const u = await this.prisma.user.findUnique({ where: { id }, select: { name: true, username: true } });
    return u?.name?.trim() || u?.username || null;
  }

  /** Record a TR on a task (it starts as Created (DEV)). */
  async add(dto: AddTransportDto, viewer: Viewer) {
    const c = await this.loadTask(dto.taskKind, dto.taskId, viewer);
    if (!isS4Hana(c.productName)) throw new BadRequestException('Transport Requests apply only to SAP S/4HANA products');
    if (!this.taskStillOpen(c)) {
      throw new BadRequestException(c.kind === 'TICKET'
        ? 'This ticket is resolved — reopen it to add a Transport Request'
        : 'This task is finished — reopen it to add a Transport Request');
    }
    if (c.ticket) await this.tickets.assertTicketOpen(c.ticket, viewer.clientId, 'adding Transport Requests');
    if (c.cr) this.crs.assertNotClosed(c.cr);
    const h = this.helpers(viewer, await this.basisCategories(viewer.clientId));
    const r = await this.rights(c, viewer, h, null);
    if (!r.consultant && !r.functional) {
      throw new ForbiddenException(c.kind === 'TICKET'
        ? "Only the ticket's agent, its functional side or an Admin can add a Transport Request"
        : "Only the task's assignee, its functional side or an Admin can add a Transport Request");
    }
    const trNumber = dto.trNumber.trim().toUpperCase();
    if (!/^[A-Z0-9]{4,20}$/.test(trNumber)) {
      throw new BadRequestException('A TR number is 4–20 letters and digits, e.g. S4DK900123');
    }
    const clash = await this.prisma.transportRequest.findFirst({
      where: { clientId: viewer.clientId, trNumber },
      select: {
        ticketTask: { select: { taskNumber: true, ticket: { select: { ticketNumber: true } } } },
        crTask: { select: { changeRequest: { select: { crNumber: true } } } },
        ticket: { select: { ticketNumber: true } },
      },
    });
    if (clash) {
      const where = clash.ticketTask
        ? `${clash.ticketTask.ticket.ticketNumber} / ${ticketTaskCode(clash.ticketTask.taskNumber)}`
        : clash.ticket ? clash.ticket.ticketNumber : clash.crTask?.changeRequest.crNumber ?? 'another task';
      throw new ConflictException(`${trNumber} is already recorded on ${where}`);
    }
    // A TR on a task means the task needs TRs: ticked in the task window and the
    // TR added straight away, before the window's own Save (client request).
    if (!c.trRequired) {
      if (c.kind === 'TICKET') await this.prisma.ticket.update({ where: { id: c.id }, data: { trRequired: true } });
      else if (c.kind === 'TICKET_TASK') await this.prisma.ticketTask.update({ where: { id: c.id }, data: { trRequired: true } });
      else {
        if (await this.prisma.changeRequestTask.count({ where: { parentTaskId: c.id } })) {
          throw new BadRequestException('A task with sub-tasks carries no TRs — add them to its sub-tasks');
        }
        await this.prisma.changeRequestTask.update({ where: { id: c.id }, data: { trRequired: true } });
      }
    }
    const name = await this.actorName(viewer.id);
    return this.prisma.transportRequest.create({
      data: {
        clientId: viewer.clientId,
        ...(dto.taskKind === 'TICKET' ? { ticketId: c.id } : dto.taskKind === 'TICKET_TASK' ? { ticketTaskId: c.id } : { crTaskId: c.id }),
        trNumber, trType: dto.trType, description: dto.description?.trim() || null,
        status: 'DEV', createdById: viewer.id, createdByName: name,
        // Goes to the client product's starred Basis lead (client request).
        basisUserId: (await h.basisTeam(c))[0] ?? null,
        events: { create: { fromStatus: null, toStatus: 'DEV', actorUserId: viewer.id, actorName: name } },
      },
    });
  }

  /**
   * The ticket's TR required box (client request — the Details tab). Ticking it
   * lists the ticket as TR pending until a TR is added; it can be unticked only
   * while the ticket has no live TR.
   */
  async setTicketRequired(ticketId: string, required: boolean, viewer: Viewer) {
    const c = await this.loadTask('TICKET', ticketId, viewer);
    if (c.trRequired === required) return { trRequired: required };
    if (!isS4Hana(c.productName)) throw new BadRequestException('Transport Requests apply only to SAP S/4HANA products');
    if (!this.taskStillOpen(c)) throw new BadRequestException('This ticket is resolved — reopen it to change TR required');
    await this.tickets.assertTicketOpen(c.ticket!, viewer.clientId, 'changing TR required');
    const r = await this.rights(c, viewer, this.helpers(viewer, await this.basisCategories(viewer.clientId)), null);
    if (!r.consultant && !r.functional) throw new ForbiddenException("Only the ticket's agent, its functional side or an Admin can change TR required");
    if (!required) {
      const live = await this.prisma.transportRequest.count({ where: { ticketId, status: { notIn: TR_DEAD } } });
      if (live) throw new BadRequestException('This ticket has Transport Requests — cancel them on TR Review before marking it TR not required');
    }
    await this.prisma.ticket.update({ where: { id: ticketId }, data: { trRequired: required } });
    return { trRequired: required };
  }

  /** Move a TR one step on its path, by whoever that step belongs to. */
  async move(id: string, dto: MoveTransportDto, viewer: Viewer) {
    const tr = await this.prisma.transportRequest.findFirst({
      where: { id, clientId: viewer.clientId },
      include: { ticketTask: { select: TICKET_TASK_SELECT }, crTask: { select: CR_TASK_SELECT }, ticket: { select: TICKET_SELECT } },
    });
    if (!tr) throw new NotFoundException('Transport Request not found');
    const c = this.ctxOf(tr, new Map());
    if (!c) throw new NotFoundException('Transport Request not found');
    const to = dto.status as TrStatus;
    if (to === tr.status) return tr;
    const basis = await this.basisCategories(viewer.clientId);
    const h = this.helpers(viewer, basis);
    const approval = await h.approval(c);
    if (to === 'CUSTOMER_APPROVED' || to === 'CUSTOMER_REJECTED' || to === 'QA_APPROVED' || (to === 'REJECTED' && tr.status !== 'QA')) {
      throw new ForbiddenException("Only the client's Customer admin approves or rejects a TR");
    }
    if (!trNext(tr.status, approval).includes(to)) {
      const why = to === 'PRD' && approval.prd ? ' — this client approves TRs before production'
        : to === 'QA' && approval.qa ? ' — this client approves TRs before QA' : '';
      throw new BadRequestException(`A TR that is ${trLabel(tr.status)} can't move to ${trLabel(to)}${why}`);
    }
    const r = await this.rights(c, viewer, h, tr);
    const seesAll = this.isAdmin(viewer) || (await this.onAnyBasisTeam(viewer.clientId, viewer.id, basis));
    if (!seesAll && !r.consultant && !r.functional && !r.basis) throw new NotFoundException('Transport Request not found');
    if (!this.movesFor(tr.status, r, approval).includes(to)) {
      const who = TR_MOVER[to] === 'BASIS'
        ? "this TR's Basis consultant or an Admin"
        : TR_MOVER[to] === 'FUNCTIONAL'
          ? (c.cr ? "the CR's functional agent or an Admin" : "the ticket's functional consultant or an Admin")
          : c.kind === 'TICKET' ? "the ticket's agent, whoever recorded the TR, or an Admin" : "the task's consultant or an Admin";
      throw new ForbiddenException(`${trLabel(to)} is set by ${who}`);
    }
    const typed = dto.remarks?.trim() || null;
    if (TR_REMARKS_REQUIRED.includes(to) && !typed) {
      throw new BadRequestException(to === 'REJECTED' ? 'Say what failed in QA' : `Give the reason for ${trLabel(to)}`);
    }
    // QA failed ends the TR as Rejected (client request) — the history says why.
    const remarks = to === 'REJECTED' ? `QA failed: ${typed}` : typed;
    const name = await this.actorName(viewer.id);
    // Where the client approves TRs, Released and QA passed go straight on to them
    // (client request) — before QA and before PRD: both steps are kept in the Status history.
    const awaiting: TrStatus | null = approval.qa && (to === 'RELEASED' || to === 'QA_APPROVAL') ? 'QA_APPROVAL'
      : approval.prd && (to === 'QA_PASSED' || to === 'AWAITING_APPROVAL') ? 'AWAITING_APPROVAL' : null;
    const events = [{ fromStatus: tr.status, toStatus: to, remarks, actorUserId: viewer.id, actorName: name }];
    if (awaiting && awaiting !== to) {
      events.push({ fromStatus: to, toStatus: awaiting, remarks: 'Sent for customer approval', actorUserId: viewer.id, actorName: name });
    }
    const updated = await this.prisma.transportRequest.update({
      where: { id },
      data: {
        status: awaiting ?? to, statusChangedAt: new Date(),
        events: { create: events },
      },
    });
    if (awaiting) await this.askCustomer(viewer.clientId, c, updated, TR_CUSTOMER_DECISION[awaiting].stage);
    // Ready to import (to QA, or to PRD without approval): tell the TR's Basis consultant.
    if (updated.status === 'RELEASED' || updated.status === 'QA_PASSED') {
      await this.bellBasis(viewer.clientId, c, updated, viewer.id);
    }
    return updated;
  }

  /** Bell the TR's Basis consultant that it is waiting for them to import. */
  private async bellBasis(
    clientId: string, c: TaskCtx, tr: { trNumber: string; status: string; basisUserId: string | null }, actorId?: string,
  ) {
    const h = this.helpers({ id: actorId ?? '', clientId, roles: [] }, await this.basisCategories(clientId));
    const basisId = await h.assignedBasis(c, tr.basisUserId);
    if (!basisId || basisId === actorId) return;
    const where = tr.status === 'RELEASED' || tr.status === 'QA_APPROVED' ? 'QA' : 'PRD';
    await this.notifications.notify({
      clientId, userId: basisId, type: 'TR_READY_FOR_IMPORT',
      title: `TR ${tr.trNumber} — import to ${where}`, body: `${c.source.number} · ${c.title}`, link: '/transport-review',
    });
  }

  /**
   * Hand a TR to another of the client product's Basis consultants (client
   * request): an Admin or the team's starred lead — including to themselves.
   */
  async setBasis(id: string, userId: string, viewer: Viewer) {
    const tr = await this.prisma.transportRequest.findFirst({
      where: { id, clientId: viewer.clientId },
      include: { ticketTask: { select: TICKET_TASK_SELECT }, crTask: { select: CR_TASK_SELECT }, ticket: { select: TICKET_SELECT } },
    });
    const c = tr ? this.ctxOf(tr, new Map()) : null;
    if (!tr || !c) throw new NotFoundException('Transport Request not found');
    if (TR_FINAL.includes(tr.status as TrStatus)) throw new BadRequestException(`${tr.trNumber} is ${trLabel(tr.status)} — nothing left to import`);
    const h = this.helpers(viewer, await this.basisCategories(viewer.clientId));
    if (!(await this.mayReassignBasis(c, viewer, h))) {
      throw new ForbiddenException('Only an Admin or the starred Basis lead can reassign a TR');
    }
    if (!(await h.basisTeam(c)).includes(userId)) throw new BadRequestException("Pick one of this client product's Basis consultants");
    const updated = await this.prisma.transportRequest.update({ where: { id }, data: { basisUserId: userId } });
    if (['RELEASED', 'QA_APPROVED', 'CUSTOMER_APPROVED', 'QA_PASSED'].includes(updated.status)) {
      await this.bellBasis(viewer.clientId, c, updated, viewer.id);
    }
    return updated;
  }

  // ---- Customer approval -----------------------------------------------------

  /** Bell and email the client's Customer admin(s): a TR waits for their approval — before QA or before PRD. */
  private async askCustomer(clientId: string, c: TaskCtx, tr: { trNumber: string; description: string | null }, stage: 'QA' | 'PRD') {
    if (!c.customerCompanyId) return;
    const admins = await this.prisma.user.findMany({
      where: { clientId, customerCompanyId: c.customerCompanyId, isActive: true, userRoles: { some: { role: { name: 'CustomerAdmin' } } } },
      select: { id: true, email: true, name: true, username: true },
    });
    if (!admins.length) return;
    const link = '/my-transports';
    await this.notifications.notifyMany(admins.map((a) => a.id), {
      clientId, type: 'TR_APPROVAL_REQUESTED', title: `TR ${tr.trNumber} needs your approval`,
      body: `${c.source.number} · ${c.title} — ready to move to ${stage === 'QA' ? 'the QA system' : 'production'}`, link,
    });
    try {
      if (!(await this.mailer.isConfigured(clientId))) return;
      const org = await this.prisma.client.findUnique({ where: { id: clientId }, select: { name: true } });
      const seen = new Set<string>();
      for (const a of admins) {
        const email = a.email?.trim();
        if (!email || seen.has(email.toLowerCase())) continue;
        seen.add(email.toLowerCase());
        const event = stage === 'QA' ? 'TR_QA_APPROVAL_REQUESTED' : 'TR_APPROVAL_REQUESTED';
        const { subject, html, text } = await this.emailTemplates.render(clientId, event, 'CUSTOMER_ADMIN', {
          vars: { trNumber: tr.trNumber, source: c.source.number, taskTitle: c.title, description: tr.description ?? '' },
          greetName: a.name || a.username, linkUrl: portalLink(link), orgName: org?.name ?? null,
        });
        await this.mailer.sendMail({ to: email, subject, html, text }, clientId).catch(() => undefined);
      }
    } catch { /* best-effort: the bell has gone */ }
  }

  private assertCustomerAdmin(viewer: CustomerViewer): string {
    if (!viewer.roles.includes('CustomerAdmin') || !viewer.customerCompanyId) {
      throw new ForbiddenException("TR approvals are the Customer admin's");
    }
    return viewer.customerCompanyId;
  }

  /** Whether the customer's TR Review applies: they have an S/4HANA product that approves TRs. */
  async customerAccess(viewer: CustomerViewer) {
    if (!viewer.roles.includes('CustomerAdmin') || !viewer.customerCompanyId) return { allowed: false };
    const cps = await this.prisma.customerCompanyProduct.findMany({
      where: { customerCompanyId: viewer.customerCompanyId, OR: [{ trQaApproval: true }, { trPrdApproval: true }] },
      select: { product: { select: { name: true } } },
    });
    return { allowed: cps.some((cp) => isS4Hana(cp.product?.name)) };
  }

  /**
   * The customer's TR Review (client request — the provider's screen, their
   * company's TRs only): read-only except Approve / Reject on a TR awaiting them.
   */
  async listForCustomer(viewer: CustomerViewer) {
    const company = this.assertCustomerAdmin(viewer);
    const trs = await this.prisma.transportRequest.findMany({
      where: {
        clientId: viewer.clientId,
        OR: [
          { ticketTask: { ticket: { customerCompanyId: company } } }, { crTask: { changeRequest: { customerCompanyId: company } } },
          { ticket: { customerCompanyId: company } },
        ],
      },
      orderBy: { statusChangedAt: 'desc' },
      include: {
        events: { orderBy: { at: 'asc' } }, ticketTask: { select: TICKET_TASK_SELECT }, crTask: { select: CR_TASK_SELECT }, ticket: { select: TICKET_SELECT },
      },
    });
    const wbs = await this.crWbs([...new Set(trs.map((t) => t.crTask?.changeRequest.id).filter((x): x is string => !!x))]);
    const items = trs.flatMap((tr) => {
      const c = this.ctxOf(tr, wbs);
      return c ? [{ c, tr }] : [];
    });
    await this.withProductNames(items.map((x) => x.c));
    const h = this.helpers(viewer, []);
    const names = await this.fullNames(items.map((x) => x.c.assigneeUserId));
    // The agent the customer already sees on their ticket (client request) — the
    // ticket's assigned agent, not the task's consultant; a CR's functional agent.
    const ticketIds = [...new Set(items.map((x) => x.c.ticket?.id).filter((x): x is string => !!x))];
    const holders = ticketIds.length
      ? await this.prisma.ticketTechnician.findMany({ where: { ticketId: { in: ticketIds } }, select: { ticketId: true, userId: true } })
      : [];
    const agentOf = new Map(holders.map((t) => [t.ticketId, t.userId]));
    const agentIdOf = (c: TaskCtx) => (c.ticket ? agentOf.get(c.ticket.id) : c.cr?.functionalAgentUserId) ?? null;
    const agentNames = await this.fullNames(items.map((x) => agentIdOf(x.c)));
    const rows = await Promise.all(items.map(async ({ c, tr }) => {
      const { visible: _v, ...r } = await this.row(c, viewer, h, tr, names);
      const agentId = agentIdOf(c);
      // The provider's people (consultant, Basis) are not the customer's to see (client request).
      return {
        ...r, task: { ...r.task, assigneeName: null }, basis: null, basisTeam: [], canReassignBasis: false,
        agentName: agentId ? agentNames.get(agentId) ?? null : null,
        moves: [], canAdd: false, canDecide: (TR_AWAITING_CUSTOMER as string[]).includes(tr.status),
      };
    }));
    return { rows, statuses: TR_STATUS_LABELS };
  }

  /** The customer's TR Review as a spreadsheet — the rows on their screen (`ids`), else all of them. */
  /**
   * The provider's TR Review as a spreadsheet (client request): the rows of
   * `list` — so only what this viewer may see — narrowed to the ids on screen,
   * "TR pending" rows included.
   */
  async exportForStaff(viewer: Viewer, ids?: string[]) {
    const { rows } = await this.list(viewer);
    const wanted = ids?.length ? new Set(ids) : null;
    const org = await this.prisma.client.findUnique({ where: { id: viewer.clientId }, select: { dateFormat: true } });
    const sheetRows: TrStaffSheetRow[] = rows.filter((r) => !wanted || wanted.has(r.id)).map((r) => ({
      trNumber: r.trNumber, source: r.task.kind === 'CR_TASK' ? 'Change Request' : 'Ticket',
      sourceNumber: r.source.number, taskCode: r.task.kind === 'TICKET' ? '' : r.task.code, task: r.task.title,
      description: r.description, agent: null, client: r.clientName, product: r.productName,
      deployment: r.deploymentModel, consultant: r.task.assigneeName, basis: r.basis?.name ?? null, trType: r.trType,
      status: r.pending ? 'TR pending' : trLabel(r.status), statusChangedAt: r.statusChangedAt, createdAt: r.createdAt,
    }));
    return exportSheet('TR Review', TR_STAFF_SHEET_COLUMNS, sheetRows, org?.dateFormat);
  }

  async exportForCustomer(viewer: CustomerViewer, ids?: string[]) {
    const { rows } = await this.listForCustomer(viewer);
    const wanted = ids?.length ? new Set(ids) : null;
    const org = await this.prisma.client.findUnique({ where: { id: viewer.clientId }, select: { dateFormat: true } });
    const sheetRows: TrSheetRow[] = rows.filter((r) => !wanted || wanted.has(r.id)).map((r) => ({
      trNumber: r.trNumber, source: r.task.kind === 'CR_TASK' ? 'Change Request' : 'Ticket',
      sourceNumber: r.source.number, taskCode: r.task.code, task: r.task.title, description: r.description,
      agent: r.agentName, product: r.productName, deployment: r.deploymentModel, trType: r.trType,
      status: trLabel(r.status), statusChangedAt: r.statusChangedAt, createdAt: r.createdAt,
    }));
    return exportSheet('TR Review', TR_SHEET_COLUMNS, sheetRows, org?.dateFormat);
  }

  /** The Customer admin approves or rejects TRs awaiting them — several at once, one by one. */
  async decide(dto: DecideTransportsDto, viewer: CustomerViewer) {
    const company = this.assertCustomerAdmin(viewer);
    const approve = dto.decision === 'APPROVE';
    const reason = dto.reason?.trim() || null;
    if (!approve && !reason) throw new BadRequestException('Give the reason for rejecting');
    const name = await this.actorName(viewer.id);
    const done: string[] = [];
    // Serially: each decision bells its own people.
    for (const id of [...new Set(dto.ids)]) {
      const tr = await this.prisma.transportRequest.findFirst({
        where: { id, clientId: viewer.clientId },
        include: { ticketTask: { select: TICKET_TASK_SELECT }, crTask: { select: CR_TASK_SELECT }, ticket: { select: TICKET_SELECT } },
      });
      const c = tr ? this.ctxOf(tr, new Map()) : null;
      if (!tr || !c || c.customerCompanyId !== company) throw new NotFoundException('Transport Request not found');
      const gate = TR_CUSTOMER_DECISION[tr.status];
      if (!gate) {
        throw new BadRequestException(`${tr.trNumber} is ${trLabel(tr.status)} — only a TR awaiting your approval can be decided`);
      }
      // A rejection, before QA or before PRD, ends the TR as Rejected (client request) — the fix is a new TR.
      const to: TrStatus = approve ? gate.approved : gate.rejected;
      const remarks = approve ? reason : `Customer rejected (${gate.stage}): ${reason}`;
      await this.prisma.transportRequest.update({
        where: { id },
        data: {
          status: to, statusChangedAt: new Date(),
          events: { create: { fromStatus: tr.status, toStatus: to, remarks, actorUserId: viewer.id, actorName: name } },
        },
      });
      // Approved: the Basis team imports it next. Rejected: the consultant raises a new TR.
      // The TR's own Basis consultant imports it next (client request).
      const assigned = approve ? await this.helpers(viewer, await this.basisCategories(viewer.clientId)).assignedBasis(c, tr.basisUserId) : null;
      const basis = assigned ? [assigned] : [];
      await this.notifications.notifyMany(
        [...basis, c.assigneeUserId, tr.createdById].filter((x): x is string => !!x),
        {
          clientId: viewer.clientId,
          type: approve ? 'TR_CUSTOMER_APPROVED' : 'TR_CUSTOMER_REJECTED',
          title: approve
            ? `TR ${tr.trNumber} approved by the customer — import to ${gate.stage}`
            : `TR ${tr.trNumber} rejected by the customer — raise a new TR for the fix`,
          body: `${c.source.number} · ${c.title}${reason ? ` — ${reason}` : ''}`,
          link: '/transport-review',
        },
      );
      done.push(tr.trNumber);
    }
    return { decided: done.length, trNumbers: done };
  }
}
